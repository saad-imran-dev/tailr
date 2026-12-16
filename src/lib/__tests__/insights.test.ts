import { describe, expect, it } from "vitest"

import {
  INSIGHT_DIMENSIONS,
  type InsightApp,
  type InsightEvent,
  MIN_APPLICATIONS,
  computeInsights,
  overallInsights,
  ratioText,
  toInsightApp,
} from "../insights"

const T0 = new Date("2026-11-01T09:00:00Z")
const day = (n: number) => new Date(T0.getTime() + n * 86_400_000)

const ev = (over: Partial<InsightEvent> = {}): InsightEvent => ({
  receivedAt: day(3),
  matchedBy: "alias",
  class: "interview_invite",
  effect: "applied",
  resolution: "none",
  ...over,
})
const app = (over: Partial<InsightApp> = {}): InsightApp => ({
  cvVariant: "Backend",
  searchProfile: "Remote",
  source: "greenhouse",
  ats: "greenhouse",
  score: 4.2,
  country: "IT",
  jobType: "full_time",
  status: "applied",
  appliedAt: T0,
  firstReplyAt: null,
  events: [],
  ...over,
})
const many = (
  n: number,
  over: Partial<InsightApp> | ((i: number) => Partial<InsightApp>) = {},
) =>
  Array.from({ length: n }, (_, i) =>
    app(typeof over === "function" ? over(i) : over),
  )
const one = (
  apps: InsightApp[],
  dim: (typeof INSIGHT_DIMENSIONS)[number] = "cvVariant",
) => computeInsights(apps, dim)[0]

describe("the dimensions", () => {
  it("are the ones the plan names, plus tier, country and job type", () => {
    expect([...INSIGHT_DIMENSIONS]).toEqual([
      "cvVariant",
      "searchProfile",
      "source",
      "ats",
      "tier",
      "country",
      "jobType",
    ])
  })
})

describe("which applications count", () => {
  it("only an application the owner marked applied", () => {
    const rows = computeInsights(
      [
        app(),
        app({ appliedAt: null, status: "prepared" }),
        app({ appliedAt: null }),
      ],
      "cvVariant",
    )
    expect(rows).toHaveLength(1)
    expect(rows[0].applied).toBe(1)
  })

  it("a packet that was never applied to is ignored even when mail names it", () => {
    const never = app({
      appliedAt: null,
      status: "prepared",
      firstReplyAt: day(1),
      events: [ev()],
    })
    expect(computeInsights([never], "cvVariant")).toEqual([])
  })
})

describe("replies (R-C8: a packet with a reply by the alias; firstReplyAt set)", () => {
  it("replied is the packets with firstReplyAt, over applied", () => {
    const apps = [...many(20), ...many(5, { firstReplyAt: day(2) })]
    const r = one(apps)
    expect(r.applied).toBe(25)
    expect(r.replied).toBe(5)
    expect(r.lowSample).toBe(false)
  })

  it("a reply that came BEFORE 'Mark applied' still makes the packet replied, but its days are not measured (the click would make them 0)", () => {
    const early = app({
      firstReplyAt: T0,
      events: [ev({ receivedAt: day(-4), class: "interview_invite" })],
    })
    const r = one([early])
    expect(r.replied).toBe(1)
    expect(r.daysSample).toBe(0)
    expect(r.medianDaysToFirstReply).toBeNull()
  })

  it("a reply at exactly the applied date is excluded from the days too", () => {
    const r = one([app({ firstReplyAt: T0, events: [ev({ receivedAt: T0 })] })])
    expect(r.replied).toBe(1)
    expect(r.medianDaysToFirstReply).toBeNull()
  })

  it("days are from the earliest alias-matched reply AFTER applied, not from firstReplyAt", () => {
    const a = app({
      firstReplyAt: T0, // the click time, as markApplied sets it
      events: [
        ev({ receivedAt: day(-3) }),
        ev({ receivedAt: day(6), class: "rejection", effect: "none" }),
        ev({ receivedAt: day(2), class: "recruiter_screen" }),
      ],
    })
    const r = one([a])
    expect(r.daysSample).toBe(1)
    expect(r.medianDaysToFirstReply).toBe(2)
  })

  it("the median of replies after 2, 4 and 10 days is 4; of an even number it is the middle pair's mean; days may be fractional", () => {
    const at = (d: number) =>
      app({ firstReplyAt: day(d), events: [ev({ receivedAt: day(d) })] })
    expect(one([at(2), at(4), at(10)]).medianDaysToFirstReply).toBe(4)
    expect(one([at(2), at(4)]).medianDaysToFirstReply).toBe(3)
    expect(
      one([
        app({ firstReplyAt: day(1.5), events: [ev({ receivedAt: day(1.5) })] }),
      ]).medianDaysToFirstReply,
    ).toBe(1.5)
  })

  it("only the alias counts for days: a company-name match, an acknowledgement and 'other' do not", () => {
    const a = app({
      firstReplyAt: day(5),
      events: [
        ev({ receivedAt: day(1), matchedBy: "company" }),
        ev({ receivedAt: day(2), class: "acknowledgement", effect: "applied" }),
        ev({ receivedAt: day(3), class: "other", effect: "none" }),
        ev({ receivedAt: day(5) }),
      ],
    })
    expect(one([a]).medianDaysToFirstReply).toBe(5)
  })

  it("a rejection that was only suggested is still a reply for the days (it was a reply), but is not a rejection", () => {
    const a = app({
      firstReplyAt: day(4),
      events: [
        ev({
          receivedAt: day(4),
          class: "rejection",
          effect: "suggested",
          resolution: "pending",
        }),
      ],
    })
    const r = one([a])
    expect(r.medianDaysToFirstReply).toBe(4)
    expect(r.rejections).toBe(0)
  })

  it("a group with no replies: no median, zero counts, no NaN anywhere", () => {
    const r = one(many(25))
    expect(r.replied).toBe(0)
    expect(r.medianDaysToFirstReply).toBeNull()
    expect(JSON.stringify(r)).not.toMatch(/NaN|Infinity/)
  })
})

describe("interviews, offers and rejections count only what happened (applied by a rule, or accepted)", () => {
  const happened = (cls: string, effect: string, resolution = "none") =>
    app({
      firstReplyAt: day(3),
      events: [ev({ class: cls, effect, resolution })],
    })

  it("a status applied by itself counts", () => {
    const r = one([happened("interview_invite", "applied")])
    expect(r.interviews).toBe(1)
  })

  it("an accepted suggestion counts, for a rejection and an offer too", () => {
    const r = one([
      happened("rejection", "suggested", "accepted"),
      happened("offer", "suggested", "accepted"),
    ])
    expect(r.rejections).toBe(1)
    expect(r.offers).toBe(1)
  })

  it("a pending suggestion does not count", () => {
    const r = one([
      happened("rejection", "suggested", "pending"),
      happened("offer", "suggested", "pending"),
      happened("interview_invite", "suggested", "pending"),
    ])
    expect([r.rejections, r.offers, r.interviews]).toEqual([0, 0, 0])
  })

  it("a dismissed suggestion does not count", () => {
    const r = one([
      happened("rejection", "suggested", "dismissed"),
      happened("interview_invite", "suggested", "dismissed"),
    ])
    expect([r.rejections, r.interviews]).toEqual([0, 0])
  })

  it("a late reply (stored as 'late') does not count as an interview, though the packet is replied", () => {
    const r = one([happened("interview_invite", "late")])
    expect(r.interviews).toBe(0)
    expect(r.replied).toBe(1)
  })

  it("a mail that did nothing does not count", () => {
    expect(one([happened("rejection", "none")]).rejections).toBe(0)
  })

  it("an interview invitation, a screen and an assessment are interviews; an offer is an offer; each packet counts once per kind", () => {
    const a = app({
      firstReplyAt: day(1),
      events: [
        ev({ class: "recruiter_screen" }),
        ev({ class: "interview_invite" }),
        ev({ class: "assessment" }),
        ev({ class: "offer", effect: "suggested", resolution: "accepted" }),
      ],
    })
    const r = one([a])
    expect(r.interviews).toBe(1)
    expect(r.offers).toBe(1)
  })

  it("an acknowledgement is not an interview", () => {
    expect(one([happened("acknowledgement", "applied")]).interviews).toBe(0)
  })
})

describe("no_response", () => {
  it("is counted, and stays in the applied total", () => {
    const r = one([
      app({ status: "no_response" }),
      app({ status: "no_response" }),
      app(),
    ])
    expect(r.applied).toBe(3)
    expect(r.noResponse).toBe(2)
  })
})

describe("not enough data: fewer than 20 applications", () => {
  it("19 is low, 20 is not", () => {
    expect(MIN_APPLICATIONS).toBe(20)
    expect(one(many(19)).lowSample).toBe(true)
    expect(one(many(20)).lowSample).toBe(false)
    expect(one(many(1)).lowSample).toBe(true)
  })
})

describe("zero applications", () => {
  it("gives no rows and an overall of zeros, with no division by zero", () => {
    for (const d of INSIGHT_DIMENSIONS)
      expect(computeInsights([], d)).toEqual([])
    const o = overallInsights([])
    expect(o).toMatchObject({
      applied: 0,
      replied: 0,
      interviews: 0,
      offers: 0,
      rejections: 0,
      noResponse: 0,
      medianDaysToFirstReply: null,
      lowSample: true,
    })
    expect(JSON.stringify(o)).not.toMatch(/NaN|Infinity|null.*null.*NaN/)
  })
})

describe("grouping", () => {
  it("groups by the dimension, none under (none), biggest group first", () => {
    const apps = [
      ...many(3, { cvVariant: "Backend" }),
      ...many(5, { cvVariant: "Fullstack" }),
      ...many(2, { cvVariant: null }),
    ]
    const rows = computeInsights(apps, "cvVariant")
    expect(rows.map((r) => [r.key, r.applied])).toEqual([
      ["Fullstack", 5],
      ["Backend", 3],
      ["(none)", 2],
    ])
  })

  it("ties are ordered by key", () => {
    const rows = computeInsights(
      [app({ source: "b" }), app({ source: "a" })],
      "source",
    )
    expect(rows.map((r) => r.key)).toEqual(["a", "b"])
  })

  it("tier buckets the score: 4.2 and 4.0 are >=4, 3.4 and 3.0 are 3-4, 2.9 is <3, no score is (none)", () => {
    const apps = [4.2, 4.0, 3.4, 3.0, 2.9, null].map((score) => app({ score }))
    const rows = Object.fromEntries(
      computeInsights(apps, "tier").map((r) => [r.key, r.applied]),
    )
    expect(rows).toEqual({ ">=4": 2, "3-4": 2, "<3": 1, "(none)": 1 })
  })

  it("every dimension groups on its own field", () => {
    const a = app({
      cvVariant: "V",
      searchProfile: "P",
      source: "S",
      ats: "A",
      country: "DE",
      jobType: "internship",
    })
    expect(computeInsights([a], "cvVariant")[0].key).toBe("V")
    expect(computeInsights([a], "searchProfile")[0].key).toBe("P")
    expect(computeInsights([a], "source")[0].key).toBe("S")
    expect(computeInsights([a], "ats")[0].key).toBe("A")
    expect(computeInsights([a], "country")[0].key).toBe("DE")
    expect(computeInsights([a], "jobType")[0].key).toBe("internship")
  })

  it("an empty string value is (none), not a group of its own", () => {
    expect(computeInsights([app({ ats: "" })], "ats")[0].key).toBe("(none)")
  })

  it("the overall row is every applied packet", () => {
    const o = overallInsights([...many(20), app({ appliedAt: null })])
    expect(o.applied).toBe(20)
    expect(o.lowSample).toBe(false)
    expect(o.key).toBe("All applications")
  })
})

describe("ratioText: counts and denominators, never a bare percentage", () => {
  it("shows 'n of d' always, and a percentage only next to it and only with enough data", () => {
    expect(ratioText(5, 25, false)).toBe("5 of 25 (20%)")
    expect(ratioText(3, 3, true)).toBe("3 of 3")
    expect(ratioText(0, 0, false)).toBe("0 of 0")
    expect(ratioText(0, 0, true)).toBe("0 of 0")
    expect(ratioText(1, 3, false)).toBe("1 of 3 (33%)")
  })

  it("never prints NaN, Infinity or a negative for odd input", () => {
    for (const [n, d] of [
      [Number.NaN, 5],
      [1, Number.NaN],
      [-1, 5],
      [5, 0],
      [Number.POSITIVE_INFINITY, 1],
    ] as const) {
      expect(ratioText(n, d, false)).not.toMatch(/NaN|Infinity|-/)
    }
  })
})

describe("toInsightApp: from stored rows", () => {
  const row = (over: Record<string, unknown> = {}) => ({
    status: "applied",
    score: 3.7,
    appliedAt: T0,
    firstReplyAt: null,
    cvVariantId: "v1",
    searchProfileId: "p1",
    job: { source: "greenhouse", ats: "greenhouse", location: "Milan, Italy" },
    events: [
      {
        receivedAt: day(2),
        matchedBy: "alias",
        class: "interview_invite",
        effect: "applied",
        resolution: "none",
      },
    ],
    ...over,
  })
  const names = {
    variants: new Map([["v1", "Backend"]]),
    profiles: new Map([
      ["p1", { name: "Remote", jobTypes: ["part_time", "full_time"] }],
    ]),
  }

  it("takes names, the country from the location, and the job types of the profile (sorted)", () => {
    expect(toInsightApp(row(), names)).toMatchObject({
      cvVariant: "Backend",
      searchProfile: "Remote",
      source: "greenhouse",
      ats: "greenhouse",
      score: 3.7,
      country: "IT",
      jobType: "full_time, part_time",
      status: "applied",
    })
    expect(toInsightApp(row(), names).events).toHaveLength(1)
  })

  it("unknown ids, an unknown location and no profile are null, not made up", () => {
    const a = toInsightApp(
      row({
        cvVariantId: "x",
        searchProfileId: null,
        job: { source: "s", ats: "", location: "Nowhere-ville" },
      }),
      names,
    )
    expect(a).toMatchObject({
      cvVariant: null,
      searchProfile: null,
      country: null,
      jobType: null,
    })
  })

  it("a location with two countries is both, sorted", () => {
    expect(
      toInsightApp(
        row({
          job: {
            source: "s",
            ats: "a",
            location: "Berlin, Germany or Milan, Italy",
          },
        }),
        names,
      ).country,
    ).toBe("DE+IT")
  })

  it("a bad event (not a date, not text) is dropped, not trusted", () => {
    const a = toInsightApp(
      row({
        events: [
          {
            receivedAt: "nope",
            matchedBy: "alias",
            class: "offer",
            effect: "applied",
            resolution: "none",
          },
          {
            receivedAt: day(1),
            matchedBy: 5,
            class: "offer",
            effect: "applied",
            resolution: "none",
          },
        ],
      }),
      names,
    )
    expect(a.events).toEqual([])
  })
})
