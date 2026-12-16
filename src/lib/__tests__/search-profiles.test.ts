import { describe, expect, it } from "vitest"
import {
  STARTER_PROFILES,
  SearchProfileInput,
  parseListField,
} from "../search-profiles"

describe("SearchProfileInput", () => {
  const base = { name: "x", jobTypes: ["internship"], remote: "any" }

  it("accepts a minimal valid profile and applies defaults", () => {
    const parsed = SearchProfileInput.parse(base)
    expect(parsed.languages).toEqual(["en"])
    expect(parsed.minScore).toBe(3)
    expect(parsed.enabled).toBe(true)
    expect(parsed.queries).toEqual([])
  })

  it("rejects non-English languages", () => {
    expect(
      SearchProfileInput.safeParse({ ...base, languages: ["it"] }).success,
    ).toBe(false)
  })

  it("rejects a minScore outside 1-5", () => {
    expect(SearchProfileInput.safeParse({ ...base, minScore: 6 }).success).toBe(
      false,
    )
    expect(SearchProfileInput.safeParse({ ...base, minScore: 0 }).success).toBe(
      false,
    )
  })

  it("rejects an empty name, bad job type, bad remote and out-of-range hours", () => {
    expect(SearchProfileInput.safeParse({ ...base, name: " " }).success).toBe(
      false,
    )
    expect(
      SearchProfileInput.safeParse({ ...base, jobTypes: ["gig"] }).success,
    ).toBe(false)
    expect(
      SearchProfileInput.safeParse({ ...base, remote: "anywhere" }).success,
    ).toBe(false)
    expect(
      SearchProfileInput.safeParse({ ...base, maxHoursPerWeek: 61 }).success,
    ).toBe(false)
    expect(
      SearchProfileInput.safeParse({ ...base, salaryFloor: -1 }).success,
    ).toBe(false)
  })

  it("rejects blank list entries", () => {
    expect(
      SearchProfileInput.safeParse({ ...base, queries: ["a", " "] }).success,
    ).toBe(false)
  })
})

describe("STARTER_PROFILES", () => {
  it("has the four starters with unset work-rights answers", () => {
    expect(STARTER_PROFILES.map((p) => p.name)).toEqual([
      "italy-internship-parttime",
      "italy-fulltime-sponsor",
      "eu-fulltime-sponsor",
      "remote-foreign",
    ])
    for (const p of STARTER_PROFILES) {
      expect(p.workRightsAuthorized).toBeUndefined()
      expect(p.workRightsNeedsSponsorship).toBeUndefined()
    }
  })

  it("encodes the key settings", () => {
    const [intern, italy, eu, remote] = STARTER_PROFILES
    expect(intern.jobTypes).toEqual(["internship", "part_time", "student_job"])
    expect(intern.locations).toEqual(["Milan", "Rome", "Turin", "Italy"])
    expect(intern.maxHoursPerWeek).toBe(20)
    expect(italy.jobTypes).toEqual(["full_time"])
    expect(italy.requireSponsorshipSignal).toBe(true)
    expect(eu.locations).toEqual(["Germany", "Netherlands", "Spain", "Ireland"])
    expect(eu.requireSponsorshipSignal).toBe(true)
    expect(remote.remote).toBe("remote")
  })
})

describe("parseListField", () => {
  it("trims each line and drops blanks", () => {
    expect(
      parseListField("backend engineer\n  full stack developer  \n\n"),
    ).toEqual(["backend engineer", "full stack developer"])
  })

  it("keeps inner spaces of multi-word entries", () => {
    expect(parseListField("backend  engineer \nfull stack developer")).toEqual([
      "backend  engineer",
      "full stack developer",
    ])
  })
})
})
