"""Tailr JobSpy sidecar: POST /search runs python-jobspy and returns plain rows.

Politeness limits, enforced here and not left to the caller:
  - no logins, no proxies, no user-agent or other stealth settings are ever passed;
  - at most MAX_RESULTS_PER_SITE results per site, sites validated, hours_old bounded;
  - one search at a time, one site at a time, with a pause between sites;
  - a 429 waits RATE_LIMIT_WAIT_S seconds and is retried once, then recorded in `errors`;
  - a site failure never becomes an HTTP error: it is listed in `errors` (class name
    only, never the exception text or any job text).
"""
import datetime
import logging
import math
import threading
import time
from typing import Annotated, Literal, Optional

from fastapi import FastAPI
from pydantic import BaseModel, ConfigDict, Field, StrictBool, StringConstraints, field_validator

MAX_RESULTS_PER_SITE = 30
MAX_HOURS_OLD = 720
RATE_LIMIT_WAIT_S = 60
SITE_PAUSE_S = 2

log = logging.getLogger("tailr.jobspy")

# Both are replaced in tests: nothing in the test run touches a job site or waits.
_sleep = time.sleep


def _scrape(**kwargs):
    from jobspy import scrape_jobs  # imported late so the module loads without it

    return scrape_jobs(**kwargs)


Site = Literal["linkedin", "indeed", "glassdoor"]
Text = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=200)]


class SearchRequest(BaseModel):
    # Unknown fields (proxies, user_agent, ...) are dropped, never forwarded.
    model_config = ConfigDict(extra="ignore")

    search_term: Text
    location: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=100)]
    country: Annotated[str, StringConstraints(pattern=r"^[a-z][a-z /]{1,29}$")]
    remote: StrictBool
    sites: list[Site] = Field(min_length=1, max_length=3)
    results_wanted: int = Field(ge=1)
    hours_old: int = Field(ge=1, le=MAX_HOURS_OLD)

    @field_validator("sites")
    @classmethod
    def _unique_sites(cls, sites):
        if len(set(sites)) != len(sites):
            raise ValueError("sites must not repeat")
        return sites


class Row(BaseModel):
    site: Optional[str] = None
    id: Optional[str] = None
    job_url: Optional[str] = None
    job_url_direct: Optional[str] = None
    title: Optional[str] = None
    company: Optional[str] = None
    location: Optional[str] = None
    is_remote: Optional[bool] = None
    description: Optional[str] = None
    date_posted: Optional[str] = None
    min_amount: Optional[float] = None
    max_amount: Optional[float] = None
    currency: Optional[str] = None


class SearchResponse(BaseModel):
    rows: list[Row]
    errors: list[str]


def _clean(value):
    """JSON-safe version of a DataFrame cell: NaN, NaT and NA become None."""
    if value is None:
        return None
    if type(value).__name__ in ("NAType", "NaTType"):
        return None
    if type(value).__module__ == "numpy" and hasattr(value, "item"):
        value = value.item()
    try:
        if value != value:  # NaN, and NaT
            return None
    except Exception:
        return None
    if isinstance(value, float):
        return None if math.isinf(value) else value
    if isinstance(value, (datetime.datetime, datetime.date)):
        return value.isoformat()
    if isinstance(value, (bool, int, str)):
        return value
    return str(value)


def _text(value):
    value = _clean(value)
    return None if value is None else str(value)


def _number(value):
    value = _clean(value)
    return float(value) if isinstance(value, (int, float)) and not isinstance(value, bool) else None


def _records(result):
    if result is None:
        return []
    if hasattr(result, "to_dict"):
        return result.to_dict("records")
    return list(result)


def _row(rec: dict, site: str) -> dict:
    remote = _clean(rec.get("is_remote"))
    return {
        "site": _text(rec.get("site")) or site,
        "id": _text(rec.get("id")),
        "job_url": _text(rec.get("job_url")),
        "job_url_direct": _text(rec.get("job_url_direct")),
        "title": _text(rec.get("title")),
        "company": _text(rec.get("company")),
        "location": _text(rec.get("location")),
        "is_remote": remote if isinstance(remote, bool) else None,
        "description": _text(rec.get("description")),
        "date_posted": _text(rec.get("date_posted")),
        "min_amount": _number(rec.get("min_amount")),
        "max_amount": _number(rec.get("max_amount")),
        "currency": _text(rec.get("currency")),
    }


class _Capture(logging.Handler):
    """JobSpy logs a 429 and returns nothing instead of raising, so watch for it."""

    def __init__(self):
        super().__init__()
        self.rate_limited = False

    def emit(self, record):
        if record.name.startswith("JobSpy") and "429" in record.getMessage():
            self.rate_limited = True


def _scrape_site(site: str, req: SearchRequest):
    params = dict(
        search_term=req.search_term,
        location=req.location,
        country_indeed=req.country,
        is_remote=req.remote,
        results_wanted=min(req.results_wanted, MAX_RESULTS_PER_SITE),
        hours_old=req.hours_old,
        verbose=0,
    )
    for attempt in (1, 2):
        capture = _Capture()
        root = logging.getLogger()
        root.addHandler(capture)
        records, failure = [], None
        try:
            records = _records(_scrape(site_name=[site], **params))
        except Exception as exc:  # a site failure must never become an HTTP error
            failure = exc
        finally:
            root.removeHandler(capture)

        limited = capture.rate_limited or (failure is not None and "429" in str(failure))
        if limited and not records:
            if attempt == 1:
                _sleep(RATE_LIMIT_WAIT_S)
                continue
            return [], f"{site}: rate limited (429), gave up after one retry"
        if failure is not None:
            return [], f"{site}: failed ({type(failure).__name__})"
        return [_row(r, site) for r in records[:MAX_RESULTS_PER_SITE]], None
    return [], f"{site}: failed"  # not reached


app = FastAPI(title="tailr-jobspy")
_search_lock = threading.Lock()  # one search at a time keeps the request rate low


@app.get("/health")
def health():
    return {"ok": True}


@app.post("/search", response_model=SearchResponse)
def search(req: SearchRequest):
    rows: list[dict] = []
    errors: list[str] = []
    with _search_lock:
        for index, site in enumerate(req.sites):
            if index > 0:
                _sleep(SITE_PAUSE_S)
            site_rows, error = _scrape_site(site, req)
            rows.extend(site_rows)
            if error:
                errors.append(error)
            log.info("site=%s rows=%d failed=%s", site, len(site_rows), bool(error))
    return {"rows": rows, "errors": errors}
