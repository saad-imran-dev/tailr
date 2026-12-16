"""Tailr JobSpy sidecar: POST /search runs python-jobspy and returns plain rows.

Politeness limits, enforced here and not left to the caller:
  - no logins, no proxies, no user-agent or other stealth settings are ever passed;
  - at most MAX_RESULTS_PER_SITE results per site, sites validated, hours_old bounded;
  - one search at a time, one site at a time, with a pause between sites, and at
    least LINKEDIN_SPACING_S seconds between two LinkedIn scrapes (across requests too);
  - each scrape has a deadline (SITE_DEADLINE_S): a stuck site is reported in `errors`
    and the search moves on, so one hung scrape cannot hold the lock forever;
  - a 429 waits RATE_LIMIT_WAIT_S seconds and is retried once, then recorded in `errors`;
  - a site failure never becomes an HTTP error: it is listed in `errors` (class name
    only, never the exception text or any job text).
"""
import datetime
import logging
import math
import re
import threading
import time
from typing import Annotated, Literal, Optional

from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse
from pydantic import BaseModel, ConfigDict, Field, StrictBool, StringConstraints, field_validator

MAX_RESULTS_PER_SITE = 30
MAX_HOURS_OLD = 720
RATE_LIMIT_WAIT_S = 60
SITE_PAUSE_S = 2
LINKEDIN_SPACING_S = 20
SITE_DEADLINE_S = 90
# A scrape that outlives its deadline cannot be killed; it is abandoned and left to
# finish. Past this many still running, new scrapes are refused instead of piling up.
MAX_ABANDONED_SCRAPES = 3

log = logging.getLogger("tailr.jobspy")

# Replaced in tests: nothing in the test run touches a job site or waits.
_sleep = time.sleep
_clock = time.monotonic
_last_linkedin_end = None  # monotonic time the previous LinkedIn scrape ended
_abandoned: list = []  # (site, "done" event) of scrapes that outlived their deadline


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


# Yearly equivalents of a scraped pay interval. 2080 = 40 hours x 52 weeks and
# 260 = 5 days x 52 weeks; a month is 1/12 of a year. An unknown or missing interval
# is not guessed: the amounts are dropped, and so are zero and negative amounts.
YEARLY_MULTIPLIER = {
    "hourly": 2080, "hour": 2080,
    "daily": 260, "day": 260,
    "weekly": 52, "week": 52,
    "monthly": 12, "month": 12,
    "yearly": 1, "year": 1, "annual": 1, "annually": 1,
}


def _yearly(amount, interval):
    multiplier = YEARLY_MULTIPLIER.get((_text(interval) or "").strip().lower())
    value = _number(amount)
    # Zero and negative amounts are placeholders, not salaries.
    if multiplier is None or value is None or value <= 0:
        return None
    return round(value * multiplier, 2)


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
        "min_amount": _yearly(rec.get("min_amount"), rec.get("interval")),
        "max_amount": _yearly(rec.get("max_amount"), rec.get("interval")),
        "currency": _text(rec.get("currency")),
    }


class _Capture(logging.Handler):
    """JobSpy logs a 429 and returns nothing instead of raising, so watch for it.

    JobSpy scrapes in its own worker threads, so records cannot be matched to the
    calling thread. The cost: an abandoned scrape that is still logging could, in
    the window of the next scrape, make it look rate limited and cost one retry."""

    def __init__(self):
        super().__init__()
        self.rate_limited = False

    def emit(self, record):
        if record.name.startswith("JobSpy") and "429" in record.getMessage():
            self.rate_limited = True


class _SiteTimeout(Exception):
    pass


def _alive_abandoned():
    _abandoned[:] = [(site, done) for site, done in _abandoned if not done.is_set()]
    return _abandoned


def _run_with_deadline(fn, deadline, site):
    """Run fn in a daemon thread; give up (but do not kill it) after `deadline` s."""
    box = {}
    done = threading.Event()

    def target():
        try:
            box["value"] = fn()
        except BaseException as exc:  # handed back to the caller below
            box["error"] = exc
        finally:
            done.set()

    threading.Thread(target=target, daemon=True).start()
    if not done.wait(deadline):
        _abandoned.append((site, done))
        raise _SiteTimeout()
    if "error" in box:
        raise box["error"]
    return box["value"]


def _wait_for_linkedin_gap():
    """LinkedIn scrapes are at least LINKEDIN_SPACING_S apart, whoever asks."""
    if _last_linkedin_end is None:
        return
    gap = LINKEDIN_SPACING_S - (_clock() - _last_linkedin_end)
    if gap > 0:
        _sleep(gap)


def _scrape_site(site: str, req: SearchRequest):
    global _last_linkedin_end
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
        # Both refusals come before the LinkedIn gap wait: a scrape that will not
        # run has no reason to sleep first.
        alive = _alive_abandoned()
        if site == "linkedin" and any(s == "linkedin" for s, _ in alive):
            # An abandoned scrape cannot be killed. If it is slow rather than hung it
            # is still talking to LinkedIn, so a second one must not start beside it.
            return [], "linkedin: skipped, a previous LinkedIn scrape is still running"
        if len(alive) >= MAX_ABANDONED_SCRAPES:
            return [], f"{site}: skipped, earlier scrapes are still running"
        if site == "linkedin":
            _wait_for_linkedin_gap()

        capture = _Capture()
        root = logging.getLogger()
        root.addHandler(capture)
        records, failure, timed_out = [], None, False
        try:
            result = _run_with_deadline(
                lambda: _scrape(site_name=[site], **params), SITE_DEADLINE_S, site
            )
            records = _records(result)
        except _SiteTimeout:
            timed_out = True
        except Exception as exc:  # a site failure must never become an HTTP error
            failure = exc
        finally:
            root.removeHandler(capture)
            if site == "linkedin":
                # Every attempt counts, including the retry after a 429 and a failure.
                _last_linkedin_end = _clock()

        if timed_out:
            return [], f"{site}: timed out after {SITE_DEADLINE_S:g}s"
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


# Only a request that names this machine (or the compose service, "jobspy") is
# answered. The port is published on 127.0.0.1 only, which keeps other devices
# out; this keeps out a web page in the owner's browser that reaches it through a
# name made to point at 127.0.0.1 (DNS rebinding) and would make this IP scrape.
# One plain host with an optional port: a duplicated header (joined by a comma),
# credentials or a path do not match.
ALLOWED_HOST = re.compile(r"^(localhost|127\.0\.0\.1|jobspy)(:\d{1,5})?$", re.IGNORECASE)


@app.middleware("http")
async def only_local_hosts(request: Request, call_next):
    if not ALLOWED_HOST.match(request.headers.get("host", "")):
        return JSONResponse({"error": "forbidden_host"}, status_code=403)
    return await call_next(request)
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
