import { franc } from "franc-min"

export type Sponsorship = "offered" | "not_offered" | "unknown"

const OFFERED = [
  /visa sponsorship/i,
  /we sponsor/i,
  /sponsorship available/i,
  /relocation (support|package|assistance)/i,
  /work permit support/i,
]

const NOT_OFFERED = [
  /no (visa )?sponsorship/i,
  /unable to sponsor/i,
  /cannot sponsor/i,
  /do not (offer|provide) (visa )?sponsorship/i,
  /without (the need for )?sponsorship/i,
  /must (already )?(have|hold) the (legal )?right to work/i,
  /must be (legally )?authori[sz]ed to work/i,
]

export function detectSponsorship(text: string): Sponsorship {
  if (NOT_OFFERED.some((re) => re.test(text))) return "not_offered"
  if (OFFERED.some((re) => re.test(text))) return "offered"
  return "unknown"
}

const HOURS_RE =
  /(\d{1,2})(?:\s*(?:-|–|to)\s*(\d{1,2}))?\s*(?:hours?|hrs?|h)\s*(?:per|a|\/|each)\s*week/i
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
    host = new URL(url).hostname.toLowerCase()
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
    .replace(/[^\p{L}\p{N}\s]/gu, "")
    .replace(/\s+/g, " ")
    .trim()

export function dedupeKey(company: string, title: string): string {
  const bareTitle = title.replace(/\s*\((m\/f\/d|f\/m\/x|remote)\)\s*$/i, "")
  return `${clean(company)}|${clean(bareTitle)}`
}
