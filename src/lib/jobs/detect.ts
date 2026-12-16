import { franc } from "franc-min"

export type Sponsorship = "offered" | "not_offered" | "unknown"

const OFFERED = [
  /\bvisa sponsorship/i,
  /\bwe sponsor/i,
  /\bsponsorship available/i,
  /\brelocation (support|package|assistance)/i,
  /\bwork permit support/i,
]

const NOT_OFFERED = [
  /\bno (visa )?sponsorship/i,
  /\bunable to sponsor/i,
  /\bcannot sponsor/i,
  /\bdo not (offer|provide) (visa )?sponsorship/i,
  /\bwithout (the need for )?sponsorship/i,
  /\bmust (already )?(have|hold) the (legal )?right to work/i,
  /\bmust be (legally )?authori[sz]ed to work/i,
  // Negation placed after "sponsorship" ("Visa sponsorship is not available").
  /\bsponsorship(?:\s*[:-]\s*|\s+)(?:(?:is|are)\s*)?(?:not|n't)\s+(?:available|offered|provided)/i,
  /\bsponsorship\s+(?:(?:is|are)\s+)?unavailable/i,
  /\b(?:do|does|will)\s+not\s+sponsor/i,
  /\b(?:don't|doesn't|won't)\s+sponsor/i,
  /\bwe\s+(?:do\s+not|don't)\s+(?:offer|provide)\s[^.\n]*sponsorship/i,
]

export function detectSponsorship(text: string): Sponsorship {
  const normalised = text.replace(/[\u2018\u2019]/g, "'")
  if (NOT_OFFERED.some((re) => re.test(normalised))) return "not_offered"
  if (OFFERED.some((re) => re.test(normalised))) return "offered"
  return "unknown"
}

const HOURS_RE =
  /(\d{1,2})(?:\s*(?:-|–|to)\s*(\d{1,2}))?\s*(?:hours?|hrs?|h)\s*(?:per|a|\/|each)\s*(?:week|wk)/i
const PART_TIME_RE = /part[\s-]?time|teilzeit/i

export function detectHours(text: string): {
  hoursPerWeek: number | null
  partTime: boolean
} {
  const match = HOURS_RE.exec(text)
  const hoursPerWeek = match ? Number(match[2] ?? match[1]) : null
  return { hoursPerWeek, partTime: PART_TIME_RE.test(text) }
}

export function detectLanguage(text: string): "en" | "other" | "unknown" {
  if (text.length < 80) return "unknown"
  const code = franc(text)
  if (code === "und") return "unknown"
  return code === "eng" ? "en" : "other"
}

export type AtsName =
  | "greenhouse"
  | "lever"
  | "ashby"
  | "workday"
  | "smartrecruiters"
  | "personio"
  | "teamtailor"
  | "workable"
  | "recruitee"
  | "join"
  | "bamboohr"
  | "linkedin"
  | "indeed"
  | "glassdoor"
  | "other"
  | "unknown"

const ATS_HOSTS: [string, AtsName][] = [
  ["greenhouse.io", "greenhouse"],
  ["lever.co", "lever"],
  ["ashbyhq.com", "ashby"],
  ["myworkdayjobs.com", "workday"],
  ["smartrecruiters.com", "smartrecruiters"],
  ["personio.de", "personio"],
  ["personio.com", "personio"],
  ["teamtailor.com", "teamtailor"],
  ["workable.com", "workable"],
  ["recruitee.com", "recruitee"],
  ["join.com", "join"],
  ["bamboohr.com", "bamboohr"],
  ["linkedin.com", "linkedin"],
  ["indeed.com", "indeed"],
  ["glassdoor.com", "glassdoor"],
]

export function detectAts(url: string | null): AtsName {
  if (!url) return "unknown"
  let host: string
  try {
    const absolute = /^[a-z][a-z0-9+.-]*:\/\//i.test(url)
      ? url
      : `https://${url}`
    host = new URL(absolute).hostname.toLowerCase()
  } catch {
    return "unknown"
  }
  for (const [suffix, name] of ATS_HOSTS) {
    if (host === suffix || host.endsWith(`.${suffix}`)) return name
  }
  return "other"
}

const clean = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s+#]/gu, "")
    .replace(/\s+/g, " ")
    .trim()

export function dedupeKey(company: string, title: string): string {
  const bareTitle = title.replace(/\s*\((m\/f\/d|f\/m\/x|remote)\)\s*$/i, "")
  return `${clean(company)}|${clean(bareTitle)}`
}
