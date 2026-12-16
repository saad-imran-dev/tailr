import { countriesIn } from "./jobs/geo"
import type { MailClass } from "./mail/classify"
import { isReply } from "./mail/status"

// What the owner can learn from the applications, as pure counting. The rules
// (R-C8): only a packet marked applied counts; a reply is a packet with a
// reply by the alias (firstReplyAt); days to the first reply are measured from
// the earliest alias-matched reply that came AFTER the applied date (a reply
// before "Mark applied" would be 0 days: it is replied, but not measured);
// interviews, offers and rejections count what HAPPENED, from the status history:
// what a mail changed, what the owner accepted, and what the owner set by hand
// (never a pending or dismissed suggestion, never a change the owner moved the
// packet back from); a group of fewer than 20 applications is "not enough data". Counts come
// with what they are counted over: nothing here is a bare percentage.

export const INSIGHT_DIMENSIONS = [
  "cvVariant",
  "searchProfile",
  "source",
  "ats",
  "tier",
  "country",
  "jobType",
] as const
export type InsightDimension = (typeof INSIGHT_DIMENSIONS)[number]

export const MIN_APPLICATIONS = 20
// An application this young has had little time to get a reply (said on the page).
export const RECENT_APPLICATION_DAYS = 14
const NONE = "(none)"
const DAY_MS = 86_400_000
// The statuses that mean "reached a screen, an interview or an assessment".
const INTERVIEW_STATUSES = new Set<string>([
  "screen",
  "assessment",
  "interview",
])

export type InsightEvent = {
  receivedAt: Date
  matchedBy: string
  class: string
  effect: string
  resolution: string
}

// One row of the status history: a status the packet reached, who put it there
// (owner or mail), and whether the owner later moved the packet back below it.
export type InsightChange = {
  status: string
  source: string
  reverted: boolean
}

export type InsightApp = {
  cvVariant: string | null
  searchProfile: string | null
  source: string | null
  ats: string | null
  // The fit score, for the tier.
  score: number | null
  country: string | null
  jobType: string | null
  status: string
  appliedAt: Date | null
  firstReplyAt: Date | null
  events: InsightEvent[]
  changes: InsightChange[]
}

export type InsightRow = {
  key: string
  // The denominator of every count below.
  applied: number
  // Packets with a reply by the alias (firstReplyAt).
  replied: number
  // Packets that reached a screen, an interview invitation or an assessment.
  interviews: number
  offers: number
  rejections: number
  // Marked no response (still part of applied).
  noResponse: number
  // How many packets the median is over (replied, with a measurable reply).
  daysSample: number
  medianDaysToFirstReply: number | null
  lowSample: boolean
}

const tierOf = (score: number | null): string => {
  if (score === null || !Number.isFinite(score)) return NONE
  if (score >= 4) return ">=4"
  if (score >= 3) return "3-4"
  return "<3"
}

const groupKeyOf = (a: InsightApp, dim: InsightDimension): string => {
  if (dim === "tier") return tierOf(a.score)
  const v = a[dim]
  return typeof v === "string" && v.trim() !== "" ? v : NONE
}

const median = (xs: number[]): number | null => {
  if (xs.length === 0) return null
  const s = [...xs].sort((a, b) => a - b)
  const mid = Math.floor(s.length / 2)
  return s.length % 2 === 1 ? s[mid] : (s[mid - 1] + s[mid]) / 2
}

// ONE test for "is this event a reply": by the alias, of a class that is a reply
// (not an acknowledgement, not "other"), and not one the owner moved the packet
// back from.
const isReplyEvent = (e: InsightEvent): boolean =>
  e.matchedBy === "alias" &&
  isReply(e.class as MailClass) &&
  e.effect !== "reverted"

// The days from applied to the earliest reply by the alias that came after it.
function daysToFirstReply(a: InsightApp): number | null {
  if (a.appliedAt === null) return null
  const applied = a.appliedAt.getTime()
  const times = a.events
    .filter((e) => isReplyEvent(e) && e.receivedAt.getTime() > applied)
    .map((e) => e.receivedAt.getTime())
  if (times.length === 0) return null
  return (Math.min(...times) - applied) / DAY_MS
}

function rowFor(key: string, apps: InsightApp[]): InsightRow {
  // A packet counts once per outcome, whoever put it there, unless the owner
  // moved it back from that change.
  const happened = (a: InsightApp, test: (status: string) => boolean) =>
    a.changes.some((c) => !c.reverted && test(c.status))
  const days = apps
    .filter((a) => a.firstReplyAt !== null)
    .map(daysToFirstReply)
    .filter((d): d is number => d !== null)
  return {
    key,
    applied: apps.length,
    replied: apps.filter((a) => a.firstReplyAt !== null).length,
    interviews: apps.filter((a) =>
      happened(a, (c) => INTERVIEW_STATUSES.has(c)),
    ).length,
    offers: apps.filter((a) => happened(a, (c) => c === "offer")).length,
    rejections: apps.filter((a) => happened(a, (c) => c === "rejected")).length,
    noResponse: apps.filter((a) => a.status === "no_response").length,
    daysSample: days.length,
    medianDaysToFirstReply: median(days),
    lowSample: apps.length < MIN_APPLICATIONS,
  }
}

// The rows of one dimension: only applied packets, grouped, the biggest group
// first (then by key).
export function computeInsights(
  apps: InsightApp[],
  dimension: InsightDimension,
): InsightRow[] {
  const groups = new Map<string, InsightApp[]>()
  for (const a of apps) {
    if (a.appliedAt === null) continue
    const key = groupKeyOf(a, dimension)
    const list = groups.get(key)
    if (list) list.push(a)
    else groups.set(key, [a])
  }
  return [...groups.entries()]
    .map(([key, list]) => rowFor(key, list))
    .sort((a, b) => b.applied - a.applied || a.key.localeCompare(b.key))
}

export function overallInsights(apps: InsightApp[]): InsightRow {
  return rowFor(
    "All applications",
    apps.filter((a) => a.appliedAt !== null),
  )
}

// "5 of 25 (20%)": the count and what it is over, always; the percentage only
// next to them and only when there is enough data (a small group would look like
// a signal).
export function ratioText(
  count: number,
  of: number,
  lowSample: boolean,
): string {
  const n = Number.isFinite(count) && count > 0 ? Math.floor(count) : 0
  const d = Number.isFinite(of) && of > 0 ? Math.floor(of) : 0
  const base = `${n} of ${d}`
  return d > 0 && !lowSample ? `${base} (${Math.round((n / d) * 100)}%)` : base
}

// ------------------------------------------------------------------ rows in

type StoredApp = {
  status: string
  score: number | null
  appliedAt: Date | null
  firstReplyAt: Date | null
  cvVariantId: string | null
  searchProfileId: string | null
  job: { source: string; ats: string; location: string | null }
  events: Record<string, unknown>[]
  statusChanges?: Record<string, unknown>[]
}

export type InsightNames = {
  variants: Map<string, string>
  profiles: Map<string, { name: string; jobTypes: string[] }>
}

const text = (v: unknown) => (typeof v === "string" ? v : null)

// One stored application (with its job and its events) as what the counting
// reads. A name that is not known, a location that names no country and an
// event that is not well formed are left out, never guessed.
export function toInsightApp(row: StoredApp, names: InsightNames): InsightApp {
  const profile = row.searchProfileId
    ? names.profiles.get(row.searchProfileId)
    : undefined
  const countries = row.job.location
    ? [...countriesIn(row.job.location)].sort()
    : []
  const events: InsightEvent[] = []
  for (const e of row.events) {
    const at = e.receivedAt
    const matchedBy = text(e.matchedBy)
    const cls = text(e.class)
    const effect = text(e.effect)
    const resolution = text(e.resolution)
    if (
      !(at instanceof Date) ||
      Number.isNaN(at.getTime()) ||
      matchedBy === null ||
      cls === null ||
      effect === null ||
      resolution === null
    ) {
      continue
    }
    events.push({ receivedAt: at, matchedBy, class: cls, effect, resolution })
  }
  const changes: InsightChange[] = []
  for (const c of row.statusChanges ?? []) {
    if (
      c !== null &&
      typeof c === "object" &&
      typeof c.status === "string" &&
      typeof c.source === "string" &&
      typeof c.reverted === "boolean"
    ) {
      changes.push({ status: c.status, source: c.source, reverted: c.reverted })
    }
  }
  return {
    cvVariant: row.cvVariantId
      ? (names.variants.get(row.cvVariantId) ?? null)
      : null,
    searchProfile: profile?.name ?? null,
    source: row.job.source,
    ats: row.job.ats,
    score: row.score,
    country: countries.length > 0 ? countries.join("+") : null,
    jobType:
      profile && profile.jobTypes.length > 0
        ? [...profile.jobTypes].sort().join(", ")
        : null,
    status: row.status,
    appliedAt: row.appliedAt,
    firstReplyAt: row.firstReplyAt,
    events,
    changes,
  }
}
