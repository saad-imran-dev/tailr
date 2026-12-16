import {
  INSIGHT_DIMENSIONS,
  type InsightRow,
  RECENT_APPLICATION_DAYS,
  ratioText,
} from "./insights"

// The words of the insights page, as plain data, so what is on the page is
// tested without a browser. Everything is text.

const TITLES: Record<string, string> = {
  cvVariant: "By CV variant",
  searchProfile: "By search profile",
  source: "By source",
  ats: "By ATS",
  tier: "By score tier",
  country: "By country",
  jobType: "By job type",
}

export const dimensionTitle = (dimension: string): string =>
  (INSIGHT_DIMENSIONS as readonly string[]).includes(dimension)
    ? TITLES[dimension]
    : "By group"

export const NOT_ENOUGH_DATA = "Not enough data (fewer than 20 applications)"

export type RowView = {
  key: string
  applied: string
  replied: string
  interviews: string
  offers: string
  rejections: string
  noResponse: string
  days: string
  badge: string
}

// A name the owner typed: no control characters, cut.
const clean = (key: string): string =>
  [...key]
    .filter((c) => c.charCodeAt(0) >= 32 && c.charCodeAt(0) !== 127)
    .join("")
    .slice(0, 80)

const daysText = (row: InsightRow): string => {
  if (row.medianDaysToFirstReply === null || row.daysSample <= 0) {
    return "not measured"
  }
  const d = Math.round(row.medianDaysToFirstReply * 10) / 10
  // Some replies cannot be measured (one that came before "Mark applied", one you
  // placed yourself): say how many of the replies the median is over.
  const partial = row.daysSample < row.replied
  const over = partial
    ? `${row.daysSample} of ${row.replied}`
    : String(row.daysSample)
  const count = partial ? row.replied : row.daysSample
  return `${d} ${d === 1 ? "day" : "days"} (over ${over} ${count === 1 ? "reply" : "replies"})`
}

export function rowView(row: InsightRow): RowView {
  const of = row.applied
  const low = row.lowSample
  return {
    key: clean(row.key),
    applied: String(Math.max(0, Math.floor(row.applied) || 0)),
    replied: ratioText(row.replied, of, low),
    interviews: ratioText(row.interviews, of, low),
    offers: ratioText(row.offers, of, low),
    rejections: ratioText(row.rejections, of, low),
    noResponse: ratioText(row.noResponse, of, low),
    days: daysText(row),
    badge: low ? NOT_ENOUGH_DATA : "",
  }
}

const isRow = (r: unknown): r is InsightRow => {
  if (typeof r !== "object" || r === null) return false
  const o = r as Record<string, unknown>
  return (
    typeof o.key === "string" &&
    typeof o.lowSample === "boolean" &&
    [
      "applied",
      "replied",
      "interviews",
      "offers",
      "rejections",
      "noResponse",
      "daysSample",
    ].every((k) => typeof o[k] === "number") &&
    (o.medianDaysToFirstReply === null ||
      typeof o.medianDaysToFirstReply === "number")
  )
}

export type InsightsAnswer = {
  overall: InsightRow
  dimensions: Record<string, InsightRow[]>
}

// What the page accepts as an answer of the route.
export function isInsights(body: unknown): body is InsightsAnswer {
  if (typeof body !== "object" || body === null) return false
  const o = body as { overall?: unknown; dimensions?: unknown }
  if (!isRow(o.overall)) return false
  if (typeof o.dimensions !== "object" || o.dimensions === null) return false
  return Object.values(o.dimensions).every(
    (rows) => Array.isArray(rows) && rows.every(isRow),
  )
}

// The fixed note under the heading: what the numbers do not say.
export const insightsNote = (): string =>
  `Applications from the last ${RECENT_APPLICATION_DAYS} days have had little time to get a reply. Interviews counts invitations and assessments and the interviews you recorded yourself, not interviews held. Job type comes from the search profile.`
