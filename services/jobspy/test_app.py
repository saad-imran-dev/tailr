"""Sidecar tests. python-jobspy is mocked: nothing here reaches a job site."""
import datetime
import logging

import pytest
from fastapi.testclient import TestClient

import app as sidecar

ROW_KEYS = {
    "site", "id", "job_url", "job_url_direct", "title", "company", "location",
    "is_remote", "description", "date_posted", "min_amount", "max_amount", "currency",
}

BODY = {
    "search_term": "backend engineer",
    "location": "Italy",
    "country": "italy",
    "remote": False,
    "sites": ["indeed"],
    "results_wanted": 3,
    "hours_old": 168,
}


def raw(site="indeed", id="abc", **over):
    row = {
        "id": id,
        "site": site,
        "job_url": f"https://example.com/{id}",
        "job_url_direct": "https://careers.example.com/1",
        "title": "Backend Engineer",
        "company": "Acme",
        "location": "Milan, IT",
        "date_posted": datetime.date(2026, 12, 1),
        "is_remote": False,
        "description": "Build services",
        "min_amount": 40000.0,
        "max_amount": 55000.0,
        "currency": "EUR",
        "emails": "a@b.c",  # extra column jobspy returns: must not leak through
    }
    row.update(over)
    return row


@pytest.fixture
def client(monkeypatch):
    sleeps = []
    monkeypatch.setattr(sidecar, "_sleep", sleeps.append)
    c = TestClient(sidecar.app)
    c.sleeps = sleeps
    return c


def fake_scrape(monkeypatch, impl):
    calls = []

    def scrape(**kwargs):
        calls.append(kwargs)
        return impl(kwargs, len(calls))

    monkeypatch.setattr(sidecar, "_scrape", scrape)
    return calls


def test_health(client):
    assert client.get("/health").json() == {"ok": True}


def test_maps_rows_to_the_documented_shape(client, monkeypatch):
    fake_scrape(monkeypatch, lambda kw, n: [raw()])
    res = client.post("/search", json=BODY)
    assert res.status_code == 200
    data = res.json()
    assert data["errors"] == []
    assert len(data["rows"]) == 1
    row = data["rows"][0]
    assert set(row) == ROW_KEYS
    assert row["site"] == "indeed" and row["id"] == "abc"
    assert row["job_url"] == "https://example.com/abc"
    assert row["job_url_direct"] == "https://careers.example.com/1"
    assert row["date_posted"] == "2026-12-01"
    assert row["min_amount"] == 40000.0 and row["currency"] == "EUR"


def test_nan_and_missing_values_become_null(client, monkeypatch):
    nan = float("nan")
    fake_scrape(
        monkeypatch,
        lambda kw, n: [
            raw(job_url_direct=nan, min_amount=nan, max_amount=None, currency=nan,
                date_posted=None, is_remote=None, description=nan, location=None)
        ],
    )
    res = client.post("/search", json=BODY)
    assert res.status_code == 200
    row = res.json()["rows"][0]
    for key in ("job_url_direct", "min_amount", "max_amount", "currency", "date_posted",
                "is_remote", "description", "location"):
        assert row[key] is None, key


def test_handles_a_real_dataframe_with_nan_and_timestamps(client, monkeypatch):
    pd = pytest.importorskip("pandas")
    df = pd.DataFrame([
        raw(id="1", job_url_direct=None, min_amount=float("nan")),
        raw(id="2", date_posted=pd.Timestamp("2026-11-30")),
    ])
    fake_scrape(monkeypatch, lambda kw, n: df)
    res = client.post("/search", json=BODY)
    assert res.status_code == 200
    rows = res.json()["rows"]
    assert rows[0]["job_url_direct"] is None and rows[0]["min_amount"] is None
    assert rows[1]["date_posted"].startswith("2026-11-30")


def test_none_and_empty_results_are_fine(client, monkeypatch):
    fake_scrape(monkeypatch, lambda kw, n: None)
    assert client.post("/search", json=BODY).json() == {"rows": [], "errors": []}
    fake_scrape(monkeypatch, lambda kw, n: [])
    assert client.post("/search", json=BODY).json() == {"rows": [], "errors": []}


def test_a_failing_site_becomes_an_error_entry_not_an_http_error(client, monkeypatch):
    def impl(kw, n):
        if kw["site_name"] == ["linkedin"]:
            raise RuntimeError("SECRET-EXCEPTION-TEXT blocked")
        return [raw(site=kw["site_name"][0], id=kw["site_name"][0])]

    fake_scrape(monkeypatch, impl)
    res = client.post("/search", json={**BODY, "sites": ["indeed", "linkedin", "glassdoor"]})
    assert res.status_code == 200
    data = res.json()
    assert [r["site"] for r in data["rows"]] == ["indeed", "glassdoor"]
    assert len(data["errors"]) == 1
    assert data["errors"][0].startswith("linkedin:")
    assert "SECRET-EXCEPTION-TEXT" not in data["errors"][0]
    assert "RuntimeError" in data["errors"][0]


def test_every_site_failing_is_still_http_200(client, monkeypatch):
    def impl(kw, n):
        raise ValueError("nope")

    fake_scrape(monkeypatch, impl)
    res = client.post("/search", json={**BODY, "sites": ["indeed", "glassdoor"]})
    assert res.status_code == 200
    assert res.json()["rows"] == []
    assert len(res.json()["errors"]) == 2


def test_each_site_is_scraped_on_its_own_with_only_polite_arguments(client, monkeypatch):
    calls = fake_scrape(monkeypatch, lambda kw, n: [])
    client.post("/search", json={**BODY, "sites": ["indeed", "glassdoor"], "remote": True})
    assert [c["site_name"] for c in calls] == [["indeed"], ["glassdoor"]]
    for call in calls:
        # No logins, proxies, user agents or other stealth settings are ever passed.
        assert set(call) == {
            "site_name", "search_term", "location", "country_indeed",
            "is_remote", "results_wanted", "hours_old", "verbose",
        }
        assert call["search_term"] == "backend engineer"
        assert call["location"] == "Italy"
        assert call["country_indeed"] == "italy"
        assert call["is_remote"] is True
        assert call["hours_old"] == 168


def test_pauses_between_sites_but_not_before_the_first(client, monkeypatch):
    fake_scrape(monkeypatch, lambda kw, n: [])
    client.post("/search", json={**BODY, "sites": ["indeed", "linkedin", "glassdoor"]})
    assert client.sleeps == [sidecar.SITE_PAUSE_S, sidecar.SITE_PAUSE_S]


def test_results_wanted_is_capped_at_30(client, monkeypatch):
    calls = fake_scrape(monkeypatch, lambda kw, n: [])
    assert client.post("/search", json={**BODY, "results_wanted": 500}).status_code == 200
    assert calls[0]["results_wanted"] == 30
    client.post("/search", json={**BODY, "results_wanted": 30})
    assert calls[1]["results_wanted"] == 30
    client.post("/search", json={**BODY, "results_wanted": 7})
    assert calls[2]["results_wanted"] == 7


def test_never_returns_more_than_the_cap_per_site(client, monkeypatch):
    fake_scrape(monkeypatch, lambda kw, n: [raw(id=str(i)) for i in range(50)])
    res = client.post("/search", json={**BODY, "results_wanted": 30})
    assert len(res.json()["rows"]) == 30


@pytest.mark.parametrize(
    "patch",
    [
        {"sites": []},
        {"sites": ["monster"]},
        {"sites": ["indeed", "indeed"]},
        {"sites": ["indeed", "linkedin", "glassdoor", "indeed"]},
        {"hours_old": 0},
        {"hours_old": -5},
        {"hours_old": 100000},
        {"results_wanted": 0},
        {"results_wanted": -1},
        {"search_term": ""},
        {"search_term": "   "},
        {"search_term": "x" * 500},
        {"location": ""},
        {"country": "Italy; DROP"},
        {"country": ""},
        {"remote": "maybe"},
    ],
)
def test_rejects_invalid_requests_without_scraping(client, monkeypatch, patch):
    calls = fake_scrape(monkeypatch, lambda kw, n: [])
    res = client.post("/search", json={**BODY, **patch})
    assert res.status_code == 422
    assert calls == []


def test_rejects_a_missing_field(client, monkeypatch):
    calls = fake_scrape(monkeypatch, lambda kw, n: [])
    body = dict(BODY)
    del body["hours_old"]
    assert client.post("/search", json=body).status_code == 422
    assert calls == []


def test_ignores_extra_request_fields_such_as_proxies(client, monkeypatch):
    calls = fake_scrape(monkeypatch, lambda kw, n: [])
    res = client.post("/search", json={**BODY, "proxies": ["http://x"], "user_agent": "bot"})
    assert res.status_code in (200, 422)
    for call in calls:
        assert "proxies" not in call and "user_agent" not in call


def test_retries_once_after_60_seconds_on_a_429_exception(client, monkeypatch):
    def impl(kw, n):
        if n == 1:
            raise RuntimeError("429 Too Many Requests")
        return [raw()]

    calls = fake_scrape(monkeypatch, impl)
    res = client.post("/search", json=BODY)
    assert res.status_code == 200
    assert len(calls) == 2
    assert client.sleeps == [60]
    assert res.json()["errors"] == []
    assert len(res.json()["rows"]) == 1


def test_retries_when_the_429_is_only_logged_by_jobspy(client, monkeypatch):
    def impl(kw, n):
        if n == 1:
            logging.getLogger("JobSpy:Indeed").error(
                "429 Response - Blocked by Indeed for too many requests"
            )
            return []
        return [raw()]

    calls = fake_scrape(monkeypatch, impl)
    res = client.post("/search", json=BODY)
    assert len(calls) == 2
    assert client.sleeps == [60]
    assert len(res.json()["rows"]) == 1
    assert res.json()["errors"] == []


def test_gives_up_after_one_retry_and_records_the_failure(client, monkeypatch):
    def impl(kw, n):
        raise RuntimeError("429 Too Many Requests")

    calls = fake_scrape(monkeypatch, impl)
    res = client.post("/search", json=BODY)
    assert res.status_code == 200
    assert len(calls) == 2  # one retry, not more
    assert client.sleeps == [60]
    assert res.json()["rows"] == []
    assert len(res.json()["errors"]) == 1
    assert "429" in res.json()["errors"][0] and res.json()["errors"][0].startswith("indeed:")


def test_a_rate_limited_site_does_not_stop_the_others(client, monkeypatch):
    def impl(kw, n):
        if kw["site_name"] == ["indeed"]:
            raise RuntimeError("429")
        return [raw(site="glassdoor", id="g1")]

    fake_scrape(monkeypatch, impl)
    res = client.post("/search", json={**BODY, "sites": ["indeed", "glassdoor"]})
    assert [r["site"] for r in res.json()["rows"]] == ["glassdoor"]
    assert len(res.json()["errors"]) == 1


def test_a_429_log_after_results_is_not_a_failure(client, monkeypatch):
    def impl(kw, n):
        logging.getLogger("JobSpy:Indeed").error("429 Response - Blocked")
        return [raw()]

    calls = fake_scrape(monkeypatch, impl)
    res = client.post("/search", json=BODY)
    assert len(calls) == 1
    assert client.sleeps == []
    assert len(res.json()["rows"]) == 1


def test_other_errors_are_not_retried(client, monkeypatch):
    def impl(kw, n):
        raise RuntimeError("connection reset")

    calls = fake_scrape(monkeypatch, impl)
    client.post("/search", json=BODY)
    assert len(calls) == 1
    assert client.sleeps == []


def test_no_job_text_is_logged_by_the_sidecar(client, monkeypatch, caplog):
    fake_scrape(monkeypatch, lambda kw, n: [raw(title="SECRET-TITLE", description="SECRET-DESC")])
    with caplog.at_level(logging.DEBUG):
        client.post("/search", json=BODY)
    assert "SECRET-TITLE" not in caplog.text and "SECRET-DESC" not in caplog.text
