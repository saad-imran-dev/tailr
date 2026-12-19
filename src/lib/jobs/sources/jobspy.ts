import { hasId, skippedMessage, toDate } from "./ats"
import type { RawJob, SourceResult } from "./types"

export type JobspyQuery = {
  searchTerm: string
  location: string
  country: string
  remote: boolean
  sites: ("linkedin" | "indeed" | "glassdoor")[]
  resultsWanted: number
  hoursOld: number
}

const DEFAULT_BASE_URL = "http://localhost:8099"
// A search runs site by site: up to 3 sites x the sidecar's 90 s deadline, plus the
// spacing and pauses between them. Past this the client gives up with a fixed
// message (the sidecar's own deadlines still end its work).
const TIMEOUT_MS = 330_000

type Obj = Record<string, unknown>
const isObj = (v: unknown): v is Obj =>
  typeof v === "object" && v !== null && !Array.isArray(v)
const str = (v: unknown): string | null =>
  typeof v === "string" && v ? v : null
const num = (v: unknown): number | null =>
  typeof v === "number" && Number.isFinite(v) ? v : null

function postedAt(value: unknown): Date | null {
  const s = str(value)
  if (!s) return null
  // The sidecar sends ISO strings with no timezone; treat them as UTC.
  return toDate(
    /(?:Z|[+-]\d\d:?\d\d)$/.test(s)
      ? s
      : `${s.length === 10 ? `${s}T00:00:00` : s}Z`,
  )
}

function toRawJob(row: Obj, site: string): RawJob {
  const min = num(row.min_amount)
  const max = num(row.max_amount)
  return {
    source: `jobspy_${site}`,
    externalId: `${site}:${row.id}`,
    url: str(row.job_url) ?? "",
    applyUrl: str(row.job_url_direct),
    company: str(row.company) ?? "",
    title: str(row.title) ?? "",
    location: str(row.location),
    remote: typeof row.is_remote === "boolean" ? row.is_remote : null,
    description: str(row.description) ?? "",
    postedAt: postedAt(row.date_posted),
    salary:
      min === null && max === null
        ? null
        : { min, max, currency: str(row.currency) },
  }
}

// Never throws and never includes a response body in an error: a down sidecar,
// a bad status, invalid JSON or a timeout each become one error entry.
export async function searchJobspy(
  q: JobspyQuery,
  f: typeof fetch = fetch,
  baseUrl: string = process.env.JOBSPY_URL ?? DEFAULT_BASE_URL,
): Promise<SourceResult> {
  const fail = (message: string): SourceResult => ({
    jobs: [],
    errors: [`jobspy: ${message}`],
  })

  let res: Response
  try {
    res = await f(`${baseUrl.replace(/\/+$/, "")}/search`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        search_term: q.searchTerm,
        location: q.location,
        country: q.country,
        remote: q.remote,
        sites: q.sites,
        results_wanted: q.resultsWanted,
        hours_old: q.hoursOld,
      }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    })
  } catch (err) {
    if (
      err instanceof Error &&
      (err.name === "TimeoutError" || err.name === "AbortError")
    ) {
      return fail(`timed out after ${TIMEOUT_MS / 1000}s`)
    }
    return fail(err instanceof Error ? err.message : "request failed")
  }
  if (res.status !== 200) return fail(`sidecar returned HTTP ${res.status}`)

  let body: unknown
  try {
    body = JSON.parse(await res.text())
  } catch {
    return fail("response was not valid JSON")
  }
  if (
    !isObj(body) ||
    !Array.isArray(body.rows) ||
    !Array.isArray(body.errors)
  ) {
    return fail("unexpected response shape from the sidecar")
  }

  const errors: string[] = body.errors.filter(
    (e): e is string => typeof e === "string" && e !== "",
  )
  const jobs: RawJob[] = []
  let noId = 0
  let noSiteOrUrl = 0
  for (const row of body.rows) {
    if (!isObj(row) || !hasId(row.id)) {
      noId++
    } else if (!str(row.site) || !str(row.job_url)) {
      noSiteOrUrl++
    } else {
      jobs.push(toRawJob(row, String(row.site)))
    }
  }
  if (noId > 0) errors.push(skippedMessage("jobspy", noId))
  if (noSiteOrUrl > 0) {
    errors.push(
      `jobspy: ${noSiteOrUrl} ${noSiteOrUrl === 1 ? "job" : "jobs"} skipped (missing site or url)`,
    )
  }
  return { jobs, errors }
}
