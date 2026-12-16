import { describe, expect, it } from "vitest"

import type { InsightRow } from "../insights"
import {
  dimensionTitle,
  insightsNote,
  isInsights,
  rowView,
} from "../insights-view"

const row = (over: Partial<InsightRow> = {}): InsightRow => ({
  key: "Backend",
  applied: 25,
  replied: 5,
  interviews: 2,
  offers: 1,
  rejections: 3,
  noResponse: 10,
  daysSample: 4,
  medianDaysToFirstReply: 3.5,
  lowSample: false,
  ...over,
})

describe("rowView: the words of one row", () => {
  it("counts with what they are over, and percentages only next to them", () => {
    const v = rowView(row())
    expect(v).toMatchObject({
      key: "Backend",
      applied: "25",
      replied: "5 of 25 (20%)",
      interviews: "2 of 25 (8%)",
      offers: "1 of 25 (4%)",
      rejections: "3 of 25 (12%)",
      noResponse: "10 of 25 (40%)",
      badge: "",
    })
  })

  it("a group under 20 is marked 'not enough data' and shows no percentage at all", () => {
    const v = rowView(
      row({ applied: 3, replied: 1, lowSample: true, daysSample: 1 }),
    )
    expect(v.badge).toBe("Not enough data (fewer than 20 applications)")
    expect(v.replied).toBe("1 of 3")
    expect(JSON.stringify(v)).not.toMatch(/%/)
  })

  it("the median says how many replies it is over, and says so when there is none", () => {
    // replied 5, measured 4: it says so.
    expect(rowView(row()).days).toBe("3.5 days (over 4 of 5 replies)")
    expect(
      rowView(row({ medianDaysToFirstReply: 2, daysSample: 3, replied: 3 }))
        .days,
    ).toBe("2 days (over 3 replies)")
    expect(
      rowView(row({ medianDaysToFirstReply: 1, daysSample: 1, replied: 1 }))
        .days,
    ).toBe("1 day (over 1 reply)")
    expect(
      rowView(row({ medianDaysToFirstReply: null, daysSample: 0 })).days,
    ).toBe("not measured")
    expect(
      rowView(row({ medianDaysToFirstReply: 0.4, daysSample: 2, replied: 2 }))
        .days,
    ).toBe("0.4 days (over 2 replies)")
  })

  it("a zero group has no NaN and no percentage", () => {
    const v = rowView(
      row({
        applied: 0,
        replied: 0,
        interviews: 0,
        offers: 0,
        rejections: 0,
        noResponse: 0,
        daysSample: 0,
        medianDaysToFirstReply: null,
        lowSample: true,
      }),
    )
    expect(JSON.stringify(v)).not.toMatch(/NaN|Infinity|%/)
    expect(v.replied).toBe("0 of 0")
  })

  it("the key is cut and cleaned (it can be a name the owner typed)", () => {
    expect(
      rowView(row({ key: `a\u0000b${"x".repeat(300)}` })).key.length,
    ).toBeLessThanOrEqual(80)
    expect(rowView(row({ key: "a\u0000b" })).key).toBe("ab")
  })
})

describe("dimensionTitle", () => {
  it("has a plain title for each dimension, and a safe one for an unknown name", () => {
    expect(dimensionTitle("cvVariant")).toBe("By CV variant")
    expect(dimensionTitle("searchProfile")).toBe("By search profile")
    expect(dimensionTitle("source")).toBe("By source")
    expect(dimensionTitle("ats")).toBe("By ATS")
    expect(dimensionTitle("tier")).toBe("By score tier")
    expect(dimensionTitle("country")).toBe("By country")
    expect(dimensionTitle("jobType")).toBe("By job type")
    expect(dimensionTitle("whatever")).toBe("By group")
  })
})

describe("isInsights: what the page accepts as an answer", () => {
  it("an overall row and a dimensions object", () => {
    expect(isInsights({ overall: row(), dimensions: { ats: [row()] } })).toBe(
      true,
    )
    expect(isInsights({ overall: row(), dimensions: {} })).toBe(true)
  })
  it("anything else is not", () => {
    for (const b of [
      null,
      undefined,
      5,
      "x",
      {},
      { overall: 1, dimensions: {} },
      { overall: row() },
      { overall: row(), dimensions: { ats: "x" } },
      { overall: row(), dimensions: { ats: [{ key: 1 }] } },
    ]) {
      expect(isInsights(b), JSON.stringify(b)).toBe(false)
    }
  })
})

describe("insightsNote: the fixed plain note", () => {
  it("is exactly the wording the owner was promised, with the named constant", () => {
    expect(insightsNote()).toBe(
      "Applications from the last 14 days have had little time to get a reply. Interviews counts invitations and assessments and the interviews you recorded yourself, not interviews held. Job type comes from the search profile.",
    )
  })
})
