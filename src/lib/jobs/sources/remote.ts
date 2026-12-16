import { getJson, hasId, htmlToText, skippedMessage, toDate } from "./ats"
import type { RawJob, SourceResult } from "./types"

type Obj = Record<string, unknown>
const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null
const str = (v: unknown): string | null =>
  typeof v === "string" && v ? v : null

export async function fetchRemotive(
  query: string,
  f: typeof fetch = fetch,
): Promise<SourceResult> {
  const res = await getJson(
    f,
    `https://remotive.com/api/remote-jobs?search=${encodeURIComponent(query)}`,
    "remotive",
  )
  if (!res.ok) return { jobs: [], errors: [res.error] }
  if (!isObj(res.data) || !Array.isArray(res.data.jobs)) {
    return { jobs: [], errors: ["remotive: unexpected response shape"] }
  }

  const objs = res.data.jobs.filter(isObj)
  const withId = objs.filter((j) => hasId(j.id))
  const skipped = objs.length - withId.length
  const jobs: RawJob[] = withId.map((j) => {
    // publication_date has no timezone; Remotive publishes in UTC.
    const published = str(j.publication_date)
    return {
      source: "remotive",
      externalId: `remotive:${j.id}`,
      url: str(j.url) ?? "",
      applyUrl: null,
      company: (str(j.company_name) ?? "").trim(),
      title: str(j.title) ?? "",
      location: str(j.candidate_required_location),
      remote: true,
      description: htmlToText(str(j.description) ?? ""),
      postedAt: published
        ? toDate(
            /(?:Z|[+-]\d\d:?\d\d)$/.test(published)
              ? published
              : `${published}Z`,
          )
        : null,
      salary: null,
    }
  })
  return {
    jobs,
    errors: skipped > 0 ? [skippedMessage("remotive", skipped)] : [],
  }
}

export async function fetchRemoteOk(
  f: typeof fetch = fetch,
): Promise<SourceResult> {
  const res = await getJson(f, "https://remoteok.com/api", "remoteok")
  if (!res.ok) return { jobs: [], errors: [res.error] }
  if (!Array.isArray(res.data)) {
    return { jobs: [], errors: ["remoteok: unexpected response shape"] }
  }

  // The first item is a legal notice. A posting has a position; one that has a
  // position but no usable id is counted as skipped, not mapped.
  const postings = res.data.filter(isObj).filter((j) => str(j.position))
  const withId = postings.filter((j) => hasId(j.id))
  const skipped = postings.length - withId.length
  const jobs: RawJob[] = withId.map((j) => {
    const min = typeof j.salary_min === "number" ? j.salary_min : 0
    const max = typeof j.salary_max === "number" ? j.salary_max : 0
    return {
      source: "remoteok",
      externalId: `remoteok:${j.id}`,
      url: str(j.url) ?? "",
      applyUrl: str(j.apply_url),
      company: str(j.company) ?? "",
      title: str(j.position) ?? "",
      location: str(j.location),
      remote: true,
      description: htmlToText(str(j.description) ?? ""),
      postedAt: toDate(j.date),
      salary:
        min > 0 || max > 0
          ? {
              min: min > 0 ? min : null,
              max: max > 0 ? max : null,
              currency: "USD",
            }
          : null,
    }
  })
  return {
    jobs,
    errors: skipped > 0 ? [skippedMessage("remoteok", skipped)] : [],
  }
}
