import type { RawJob, SourceResult } from "./types"

export const USER_AGENT = "tailr-dev"

const NAMED_ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  ndash: "–",
  mdash: "—",
  hellip: "…",
  lsquo: "‘",
  rsquo: "’",
  ldquo: "“",
  rdquo: "”",
  bull: "•",
  middot: "·",
  copy: "©",
  reg: "®",
}

// One pass, so "&amp;lt;" becomes "&lt;" and not "<".
function decodeEntities(text: string): string {
  return text.replace(
    /&(?:#(\d+)|#x([0-9a-f]+)|([a-z]+));/gi,
    (m, dec, hex, name) => {
      if (dec || hex) {
        const code = dec ? Number(dec) : Number.parseInt(hex, 16)
        return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : m
      }
      return NAMED_ENTITIES[String(name).toLowerCase()] ?? m
    },
  )
}

export function htmlToText(html: string): string {
  const stripped = html
    .replace(/<(script|style)\b[\s\S]*?<\/\1\s*>/gi, " ")
    .replace(/<[^>]*>/g, " ")
  return decodeEntities(stripped).replace(/\s+/g, " ").trim()
}

type Fetched = { ok: true; data: unknown } | { ok: false; error: string }

// Errors name the source and status only, never the response body.
export async function getJson(
  f: typeof fetch,
  url: string,
  label: string,
): Promise<Fetched> {
  let res: Response
  try {
    res = await f(url, {
      headers: { "User-Agent": USER_AGENT, Accept: "application/json" },
    })
  } catch (err) {
    return {
      ok: false,
      error: `${label}: ${err instanceof Error ? err.message : "request failed"}`,
    }
  }
  if (res.status === 404)
    return { ok: false, error: `${label}: not found (404)` }
  if (!res.ok) return { ok: false, error: `${label}: HTTP ${res.status}` }
  try {
    return { ok: true, data: await res.json() }
  } catch {
    return { ok: false, error: `${label}: response was not valid JSON` }
  }
}

export function toDate(value: unknown): Date | null {
  if (typeof value !== "string" && typeof value !== "number") return null
  const d = new Date(value)
  return Number.isNaN(d.getTime()) ? null : d
}

type Portal = {
  ats: "greenhouse" | "lever" | "ashby"
  slug: string
  company: string
}

const SLUG_RE = /^[A-Za-z0-9._-]+$/

const str = (v: unknown): string | null =>
  typeof v === "string" && v ? v : null

type Obj = Record<string, unknown>
const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null

function mapGreenhouse(data: unknown, company: string): RawJob[] | null {
  if (!isObj(data) || !Array.isArray(data.jobs)) return null
  return data.jobs.filter(isObj).map((j) => {
    const location = isObj(j.location) ? str(j.location.name) : null
    return {
      source: "greenhouse",
      externalId: `greenhouse:${j.id}`,
      url: str(j.absolute_url) ?? "",
      applyUrl: str(j.absolute_url),
      company,
      title: str(j.title) ?? "",
      location,
      remote: location && /remote/i.test(location) ? true : null,
      // The API returns the HTML entity-escaped, so decode before stripping tags.
      description: htmlToText(decodeEntities(str(j.content) ?? "")),
      postedAt: toDate(j.first_published) ?? toDate(j.updated_at),
      salary: null,
    }
  })
}

function mapLever(data: unknown, company: string): RawJob[] | null {
  if (!Array.isArray(data)) return null
  return data.filter(isObj).map((j) => {
    const lists = Array.isArray(j.lists) ? j.lists.filter(isObj) : []
    const description = [
      str(j.descriptionPlain) ?? htmlToText(str(j.description) ?? ""),
      ...lists.map((l) =>
        `${str(l.text) ?? ""} ${htmlToText(str(l.content) ?? "")}`.trim(),
      ),
      str(j.additionalPlain) ?? htmlToText(str(j.additional) ?? ""),
    ]
      .filter(Boolean)
      .join("\n\n")
    const range = isObj(j.salaryRange) ? j.salaryRange : null
    const yearly = range && range.interval === "per-year-salary"
    const workplace = str(j.workplaceType)
    return {
      source: "lever",
      externalId: `lever:${j.id}`,
      url: str(j.hostedUrl) ?? "",
      applyUrl: str(j.applyUrl),
      company,
      title: str(j.text) ?? "",
      location: isObj(j.categories) ? str(j.categories.location) : null,
      remote: workplace ? workplace === "remote" : null,
      description,
      postedAt: toDate(j.createdAt),
      salary:
        range && yearly
          ? {
              min: typeof range.min === "number" ? range.min : null,
              max: typeof range.max === "number" ? range.max : null,
              currency: str(range.currency),
            }
          : null,
    }
  })
}

function mapAshby(data: unknown, company: string): RawJob[] | null {
  if (!isObj(data) || !Array.isArray(data.jobs)) return null
  return data.jobs.filter(isObj).map((j) => {
    const components =
      isObj(j.compensation) && Array.isArray(j.compensation.summaryComponents)
        ? j.compensation.summaryComponents.filter(isObj)
        : []
    const salary = components.find(
      (c) => c.compensationType === "Salary" && c.interval === "1 YEAR",
    )
    const workplace = str(j.workplaceType)
    return {
      source: "ashby",
      externalId: `ashby:${j.id}`,
      url: str(j.jobUrl) ?? "",
      applyUrl: str(j.applyUrl),
      company,
      title: str(j.title) ?? "",
      location: str(j.location),
      // Ashby marks hybrid roles isRemote: true, so prefer workplaceType.
      remote: workplace
        ? workplace.toLowerCase() === "remote"
        : typeof j.isRemote === "boolean"
          ? j.isRemote
          : null,
      description:
        str(j.descriptionPlain) ?? htmlToText(str(j.descriptionHtml) ?? ""),
      postedAt: toDate(j.publishedAt),
      salary: salary
        ? {
            min: typeof salary.minValue === "number" ? salary.minValue : null,
            max: typeof salary.maxValue === "number" ? salary.maxValue : null,
            currency: str(salary.currencyCode),
          }
        : null,
    }
  })
}

export async function fetchBoard(
  portal: Portal,
  f: typeof fetch = fetch,
): Promise<SourceResult> {
  const label = `${portal.ats}:${portal.slug}`
  if (!SLUG_RE.test(portal.slug)) {
    return { jobs: [], errors: [`${label}: invalid slug`] }
  }

  const url = {
    greenhouse: `https://boards-api.greenhouse.io/v1/boards/${portal.slug}/jobs?content=true`,
    lever: `https://api.lever.co/v0/postings/${portal.slug}?mode=json`,
    ashby: `https://api.ashbyhq.com/posting-api/job-board/${portal.slug}?includeCompensation=true`,
  }[portal.ats]

  const res = await getJson(f, url, label)
  if (!res.ok) return { jobs: [], errors: [res.error] }

  const mapper = {
    greenhouse: mapGreenhouse,
    lever: mapLever,
    ashby: mapAshby,
  }[portal.ats]
  const jobs = mapper(res.data, portal.company)
  if (!jobs)
    return { jobs: [], errors: [`${label}: unexpected response shape`] }
  return { jobs, errors: [] }
}
