import { describe, expect, it } from "vitest"
import { ghostSignals } from "../ghost"

const NOW = new Date("2026-06-01T12:00:00Z")
const day = 86_400_000
const FULL = "x".repeat(400)

const job = (over: Partial<Parameters<typeof ghostSignals>[0]> = {}) => ({
  postedAt: new Date(NOW.getTime() - 5 * day),
  description: FULL,
  location: "Milan",
  seenCount: 1,
  ...over,
})

describe("ghostSignals", () => {
  it("returns three signals for an old, widely listed, short posting", () => {
    expect(
      ghostSignals(
        {
          postedAt: new Date(NOW.getTime() - 60 * day),
          description: "x".repeat(100),
          location: "Milan",
          seenCount: 3,
        },
        NOW,
      ),
    ).toEqual([
      "Posted over 45 days ago",
      "Listed on 3 or more boards",
      "Very short description",
    ])
  })

  it("returns nothing for a fresh, full posting", () => {
    expect(ghostSignals(job(), NOW)).toEqual([])
  })

  it("flags a missing or blank location", () => {
    expect(ghostSignals(job({ location: null }), NOW)).toEqual(["No location"])
    expect(ghostSignals(job({ location: "   " }), NOW)).toEqual(["No location"])
  })

  it("uses strict boundaries", () => {
    expect(
      ghostSignals(job({ postedAt: new Date(NOW.getTime() - 45 * day) }), NOW),
    ).toEqual([])
    expect(
      ghostSignals(
        job({ postedAt: new Date(NOW.getTime() - 45 * day - 1) }),
        NOW,
      ),
    ).toEqual(["Posted over 45 days ago"])
    expect(ghostSignals(job({ seenCount: 2 }), NOW)).toEqual([])
    expect(ghostSignals(job({ seenCount: 3 }), NOW)).toEqual([
      "Listed on 3 or more boards",
    ])
    expect(ghostSignals(job({ description: "x".repeat(300) }), NOW)).toEqual([])
    expect(ghostSignals(job({ description: "x".repeat(299) }), NOW)).toEqual([
      "Very short description",
    ])
  })

  it("measures the description without surrounding whitespace", () => {
    expect(
      ghostSignals(job({ description: `   ${"x".repeat(100)}   ` }), NOW),
    ).toEqual(["Very short description"])
  })

  it("ignores an unknown, future or invalid posted date", () => {
    expect(ghostSignals(job({ postedAt: null }), NOW)).toEqual([])
    expect(
      ghostSignals(job({ postedAt: new Date(NOW.getTime() + 10 * day) }), NOW),
    ).toEqual([])
    expect(ghostSignals(job({ postedAt: new Date("garbage") }), NOW)).toEqual(
      [],
    )
  })
})
