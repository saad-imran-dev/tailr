import { describe, expect, it, vi } from "vitest"
import { sampleSnapshot } from "../../../__fixtures__/profile"
import type { completeJson } from "../../llm"
import type { ProfileSnapshot } from "../../types"
import {
  type MatchedRequirement,
  computeScore,
  matchRequirement,
  requiredYears,
  scoreJob,
  totalExperienceYears,
} from "../fit"

const NOW = new Date("2026-06-01T00:00:00Z")

const snapshot = (over: Partial<ProfileSnapshot> = {}): ProfileSnapshot => ({
  profile: { ...sampleSnapshot.profile!, name: "Ada Lovelace" },
  skills: [
    {
      id: "s1",
      name: "TypeScript",
      category: "L",
      proficiency: 5,
      yearsExperience: 6,
      notes: null,
    },
    {
      id: "s2",
      name: "PostgreSQL",
      category: "D",
      proficiency: 4,
      yearsExperience: 4,
      notes: null,
    },
    {
      id: "s3",
      name: "Docker",
      category: "T",
      proficiency: 3,
      yearsExperience: 2,
      notes: null,
    },
    {
      id: "s4",
      name: "C++",
      category: "L",
      proficiency: 3,
      yearsExperience: 2,
      notes: null,
    },
    {
      id: "s5",
      name: "Java",
      category: "L",
      proficiency: 3,
      yearsExperience: 2,
      notes: null,
    },
  ],
  experiences: [
    {
      id: "e1",
      company: "Analytical Engines",
      role: "Engineer",
      location: null,
      startDate: "2020-01-01",
      endDate: null,
      bullets: [
        {
          id: "b1",
          text: "Designed PostgreSQL schemas and TypeScript services for billing",
          skills: ["PostgreSQL", "TypeScript"],
        },
        {
          id: "b2",
          text: "Shipped a CI pipeline that cut deploy time",
          skills: [],
        },
        { id: "b3", text: "Migrated the monolith to Kubernetes", skills: [] },
      ],
    },
  ],
  projects: [
    {
      id: "p1",
      name: "Note G",
      description: "",
      techUsed: "",
      link: null,
      bullets: [
        {
          id: "pb1",
          text: "Built a Rust compiler for a toy language",
          skills: ["Rust"],
        },
      ],
    },
  ],
  education: [],
  ...over,
})

const empty: ProfileSnapshot = {
  profile: null,
  skills: [],
  experiences: [],
  projects: [],
  education: [],
}

describe("matchRequirement", () => {
  it("covers a requirement with the bullet that mentions both skills", () => {
    const m = matchRequirement(
      { text: "Experience with PostgreSQL and TypeScript", must: true },
      snapshot(),
    )
    expect(m).toMatchObject({ covered: true, bulletId: "b1" })
    expect(m.evidence).toContain("PostgreSQL schemas")
    expect(m.must).toBe(true)
  })

  it("does not cover Kubernetes when there is no bullet, skill or mention", () => {
    const s = snapshot()
    s.experiences[0].bullets = s.experiences[0].bullets.filter(
      (b) => b.id !== "b3",
    )
    expect(
      matchRequirement({ text: "Kubernetes in production", must: true }, s),
    ).toMatchObject({
      covered: false,
      bulletId: null,
      evidence: null,
    })
  })

  it("covers a listed skill that no bullet mentions with bulletId null", () => {
    expect(
      matchRequirement({ text: "Docker", must: true }, snapshot()),
    ).toMatchObject({
      covered: true,
      bulletId: null,
      evidence: "Skill: Docker",
    })
  })

  it("prefers a bullet over the skill-only fallback when a bullet mentions the skill", () => {
    expect(
      matchRequirement({ text: "Strong TypeScript", must: false }, snapshot()),
    ).toMatchObject({
      covered: true,
      bulletId: "b1",
    })
  })

  it("picks the highest-overlap bullet", () => {
    const s = snapshot()
    s.experiences[0].bullets = [
      { id: "low", text: "Wrote PostgreSQL queries", skills: [] },
      {
        id: "high",
        text: "Tuned PostgreSQL replication and PostgreSQL backups for failover",
        skills: [],
      },
    ]
    const m = matchRequirement(
      { text: "PostgreSQL replication failover", must: true },
      s,
    )
    expect(m.bulletId).toBe("high")
  })

  it("covers by two shared tokens even when no skill is named", () => {
    const m = matchRequirement(
      { text: "Build CI pipelines to speed up deploys", must: true },
      snapshot(),
    )
    expect(m).toMatchObject({ covered: true, bulletId: "b2" })
  })

  it("covers a one-keyword requirement when a bullet mentions that keyword", () => {
    expect(
      matchRequirement({ text: "Kubernetes", must: true }, snapshot()),
    ).toMatchObject({
      covered: true,
      bulletId: "b3",
    })
  })

  it("finds evidence in project bullets", () => {
    expect(
      matchRequirement(
        { text: "Rust compiler experience", must: true },
        snapshot(),
      ),
    ).toMatchObject({
      covered: true,
      bulletId: "pb1",
    })
  })

  it("does not confuse Java with JavaScript or C with C++", () => {
    const s = snapshot()
    s.experiences[0].bullets = []
    s.projects = []
    // (TypeScript implies JavaScript, so the profile without it)
    const noTs = {
      ...s,
      skills: s.skills.filter((k) => k.name !== "TypeScript"),
    }
    expect(
      matchRequirement({ text: "JavaScript framework", must: true }, noTs)
        .covered,
    ).toBe(false)
    expect(
      matchRequirement({ text: "C++ systems", must: true }, s),
    ).toMatchObject({
      covered: true,
      evidence: "Skill: C++",
    })
    const noCpp = { ...s, skills: s.skills.filter((k) => k.name !== "C++") }
    expect(
      matchRequirement({ text: "Modern C++ systems", must: true }, noCpp)
        .covered,
    ).toBe(false)
  })

  describe("skill names that are short or ordinary words", () => {
    const withSkills = (...names: string[]): ProfileSnapshot => ({
      ...empty,
      skills: names.map((name, i) => ({
        id: `s${i}`,
        name,
        category: "L",
        proficiency: 3,
        yearsExperience: 1,
        notes: null,
      })),
    })

    it("does not cover the skill Go from the English word 'go'", () => {
      const s = withSkills("Go")
      expect(
        matchRequirement({ text: "we go above and beyond", must: true }, s)
          .covered,
      ).toBe(false)
      expect(
        matchRequirement({ text: "ready to go the extra mile", must: true }, s)
          .covered,
      ).toBe(false)
      expect(
        matchRequirement({ text: "Go-to-market strategy", must: true }, s)
          .covered,
      ).toBe(false)
    })

    it("covers the skill Go when written as a name", () => {
      const out = matchRequirement(
        { text: "Go and Kubernetes", must: true },
        withSkills("Go", "Kubernetes"),
      )
      expect(out).toMatchObject({
        covered: true,
        bulletId: null,
        evidence: "Skill: Go",
      })
      // "A and B": Kubernetes is not a skill of this profile. A core line needs
      // both; any other line earns the share it covers (0.5).
      expect(
        matchRequirement(
          { text: "Go and Kubernetes", must: true, core: true },
          withSkills("Go"),
        ).covered,
      ).toBe(false)
      expect(
        matchRequirement(
          { text: "Go and Kubernetes", must: true },
          withSkills("Go"),
        ),
      ).toMatchObject({ covered: true, partial: true, credit: 0.5 })
      expect(
        matchRequirement(
          { text: "Services in Go.", must: true },
          withSkills("Go"),
        ).covered,
      ).toBe(true)
      expect(
        matchRequirement(
          { text: "Python, Go, Rust or Java", must: true },
          withSkills("Go"),
        ).covered,
      ).toBe(true) // a series ending in "or" is a list of alternatives
      expect(
        matchRequirement(
          { text: "Python, Go, Rust", must: true, core: true },
          withSkills("Go"),
        ).covered,
      ).toBe(false) // a plain comma list needs every part of a core line
      expect(
        matchRequirement(
          { text: "Python, Go, Rust", must: true },
          withSkills("Go"),
        ),
      ).toMatchObject({ covered: false, partial: true }) // 1 of 3 is under half
    })

    it("matches R only as the capital letter on its own", () => {
      const s = withSkills("R")
      expect(
        matchRequirement({ text: "R&D budget ownership", must: true }, s)
          .covered,
      ).toBe(false)
      expect(
        matchRequirement({ text: "Statistics in R or Python", must: true }, s)
          .covered,
      ).toBe(true)
      expect(
        matchRequirement({ text: "rust and ruby", must: true }, s).covered,
      ).toBe(false)
    })

    it("matches Spring and Swift only in their capitalised form", () => {
      expect(
        matchRequirement(
          { text: "spring break hiring", must: true },
          withSkills("Spring"),
        ).covered,
      ).toBe(false)
      expect(
        matchRequirement(
          { text: "Backend services in Spring", must: true },
          withSkills("Spring"),
        ).covered,
      ).toBe(true)
      expect(
        matchRequirement(
          { text: "swift response times", must: true },
          withSkills("Swift"),
        ).covered,
      ).toBe(false)
      expect(
        matchRequirement(
          { text: "Services written in Swift", must: true },
          withSkills("Swift"),
        ).covered,
      ).toBe(true)
    })

    it.each([
      ["Git", "git workflows"],
      ["SQL", "sql databases"],
      ["AWS", "Deployed on aws"],
      ["PHP", "legacy php 8 code"],
      ["iOS", "IOS apps"],
      ["CSS", "css grid layouts"],
      ["npm", "NPM packages"],
    ])("matches the short name %s in any case (%j)", (name, text) => {
      expect(
        matchRequirement({ text, must: true }, withSkills(name)),
      ).toMatchObject({
        covered: true,
        evidence: `Skill: ${name}`,
      })
    })

    it("still matches short names only as whole tokens", () => {
      expect(
        matchRequirement(
          { text: "laws and digits", must: true },
          withSkills("AWS", "Git"),
        ).covered,
      ).toBe(false)
      expect(
        matchRequirement(
          { text: "the bios and ios15", must: true },
          withSkills("iOS"),
        ).covered,
      ).toBe(false)
    })

    it("treats Spark as an ambiguous word that needs its capital", () => {
      expect(
        matchRequirement(
          { text: "a spark of creativity", must: true },
          withSkills("Spark"),
        ).covered,
      ).toBe(false)
      expect(
        matchRequirement(
          { text: "Experience with Spark jobs", must: true },
          withSkills("Spark"),
        ).covered,
      ).toBe(true)
    })

    it.each(["Python/Go", "Go/Python", "Python / Go /Rust", "(Go)"])(
      "treats / and , as separators: %j covers Go",
      (text) => {
        expect(
          matchRequirement({ text, must: true }, withSkills("Go")).covered,
        ).toBe(true)
      },
    )

    it.each(["Python, Go", "Go,Python"])(
      "treats a comma list as a conjunction: %j needs Python too (core), else half credit",
      (text) => {
        expect(
          matchRequirement({ text, must: true, core: true }, withSkills("Go"))
            .covered,
        ).toBe(false)
        expect(
          matchRequirement({ text, must: true }, withSkills("Go")).credit,
        ).toBe(0.5)
        expect(
          matchRequirement({ text, must: true }, withSkills("Go", "Python"))
            .covered,
        ).toBe(true)
      },
    )

    it("covers C and R next to a slash or comma but not inside C++ or R&D", () => {
      expect(
        matchRequirement({ text: "C/C++ systems", must: true }, withSkills("C"))
          .covered,
      ).toBe(true)
      expect(
        matchRequirement({ text: "R/Python", must: true }, withSkills("R"))
          .covered,
      ).toBe(true)
      expect(
        matchRequirement({ text: "C++ and C#", must: true }, withSkills("C"))
          .covered,
      ).toBe(false)
      expect(
        matchRequirement({ text: "R&D and A&R", must: true }, withSkills("R"))
          .covered,
      ).toBe(false)
    })

    it("treats a single-letter name as ambiguous and needs its capital", () => {
      expect(
        matchRequirement(
          { text: "option d is fine", must: true },
          withSkills("D"),
        ).covered,
      ).toBe(false)
      expect(
        matchRequirement({ text: "Systems in D", must: true }, withSkills("D"))
          .covered,
      ).toBe(true)
    })

    it("still matches longer names case-insensitively", () => {
      expect(
        matchRequirement(
          { text: "postgresql and typescript", must: true },
          snapshot(),
        ).covered,
      ).toBe(true)
    })

    it("does not let a bullet cover Go through the lowercase word", () => {
      const s = withSkills("Go")
      s.experiences = [
        {
          id: "e",
          company: "A",
          role: "B",
          location: null,
          startDate: "2020-01-01",
          endDate: null,
          bullets: [{ id: "g", text: "Let teams go faster", skills: [] }],
        },
      ]
      expect(
        matchRequirement({ text: "Experience with Go", must: true }, s),
      ).toMatchObject({
        covered: true,
        bulletId: null,
        evidence: "Skill: Go",
      })
    })
  })

  it("ignores stop words and short tokens", () => {
    const s = snapshot()
    s.skills = []
    s.projects = []
    s.experiences[0].bullets = [
      { id: "x", text: "Experience with the team and you", skills: [] },
    ]
    expect(
      matchRequirement(
        { text: "Experience with the team and you", must: true },
        s,
      ).covered,
    ).toBe(false)
  })

  it("handles an empty snapshot and empty requirement text", () => {
    expect(
      matchRequirement({ text: "Anything at all", must: true }, empty),
    ).toMatchObject({
      covered: false,
      bulletId: null,
    })
    expect(
      matchRequirement({ text: "", must: false }, snapshot()).covered,
    ).toBe(false)
  })
})

describe("totalExperienceYears", () => {
  const years = (ms: number) => ms / (365.25 * 86_400_000)

  it("counts the union of overlapping roles once", () => {
    const total = totalExperienceYears(
      [
        { startDate: "2018-01-01", endDate: "2020-01-01" },
        { startDate: "2019-01-01", endDate: "2021-01-01" },
      ],
      NOW,
    )
    expect(total).toBeCloseTo(
      years(Date.parse("2021-01-01") - Date.parse("2018-01-01")),
      5,
    )
  })

  it("counts a null end date up to now", () => {
    expect(
      totalExperienceYears([{ startDate: "2025-06-01", endDate: null }], NOW),
    ).toBeCloseTo(years(NOW.getTime() - Date.parse("2025-06-01")), 5)
  })

  it("adds separate roles and ignores gaps", () => {
    const total = totalExperienceYears(
      [
        { startDate: "2010-01-01", endDate: "2011-01-01" },
        { startDate: "2015-01-01", endDate: "2017-01-01" },
      ],
      NOW,
    )
    expect(total).toBeCloseTo(3, 1)
  })

  it("gives 0 for an empty list, invalid dates and roles that end before they start", () => {
    expect(totalExperienceYears([], NOW)).toBe(0)
    expect(
      totalExperienceYears([{ startDate: "garbage", endDate: null }], NOW),
    ).toBe(0)
    expect(
      totalExperienceYears([{ startDate: "2020-01-01", endDate: "bad" }], NOW),
    ).toBe(0)
    expect(
      totalExperienceYears(
        [{ startDate: "2021-01-01", endDate: "2020-01-01" }],
        NOW,
      ),
    ).toBe(0)
  })

  it("does not count time in the future", () => {
    expect(
      totalExperienceYears(
        [{ startDate: "2030-01-01", endDate: "2032-01-01" }],
        NOW,
      ),
    ).toBe(0)
    expect(
      totalExperienceYears(
        [{ startDate: "2026-01-01", endDate: "2030-01-01" }],
        NOW,
      ),
    ).toBeCloseTo(years(NOW.getTime() - Date.parse("2026-01-01")), 5)
  })
})

describe("requiredYears", () => {
  it.each([
    ["5+ years of experience", 5],
    ["3 years of Python", 3],
    ["At least 7 years building APIs", 7],
    ["minimum of 4 years", 4],
    ["3-5 years of experience", 5],
    ["2+ years and 6+ years of leadership", 6],
    ["10 yrs experience", 10],
    ["5 years experience in Go", 5],
    ["3-5 years", 5],
    ["3 to 5 years", 5],
    ["3\u20135 yrs", 5],
    ["Minimum 2 - 4 years in sales", 4],
    ["3-5+ years", 5],
    ["10 to 12 years of experience", 12],
  ])("reads %j as %i", (text, n) => {
    expect(requiredYears(text)).toBe(n)
  })

  it.each([
    "no years mentioned",
    "",
    "Founded 5 years ago",
    "In the last 5 years we grew",
    "Salary 2025",
  ])("gives null for %j", (text) => {
    expect(requiredYears(text)).toBeNull()
  })
})

const m = (covered: boolean, must = true): MatchedRequirement => ({
  text: "r",
  must,
  covered,
  bulletId: null,
  evidence: null,
})

describe("computeScore", () => {
  it("gives 4.0 when 3 of 4 must-haves are covered", () => {
    expect(
      computeScore({
        matched: [m(true), m(true), m(true), m(false)],
        requiredYears: null,
        experienceYears: 5,
        signals: [],
      }),
    ).toEqual({ score: 4, blockers: [] })
  })

  it("adds a years blocker and lowers the score by the scaled penalty", () => {
    const base = {
      matched: [m(true), m(true), m(true), m(false)],
      experienceYears: 2,
      signals: [],
    }
    expect(computeScore({ ...base, requiredYears: null }).score).toBe(4)
    const out = computeScore({ ...base, requiredYears: 5 })
    // gap 3: penalty 1 + 0.5 * 2 = 2, so 4 - 2
    expect(out.score).toBe(2)
    expect(out.blockers).toEqual(["Requires 5+ years; you have 2.0"])
  })

  it("does not flag years within one year of the requirement", () => {
    const out = computeScore({
      matched: [m(true)],
      requiredYears: 5,
      experienceYears: 4,
      signals: [],
    })
    expect(out).toEqual({ score: 5, blockers: [] })
    expect(
      computeScore({
        matched: [m(true)],
        requiredYears: 5,
        experienceYears: 3.9,
        signals: [],
      }).blockers,
    ).toHaveLength(1)
  })

  it("subtracts 0.5 once when there are signals", () => {
    expect(
      computeScore({
        matched: [m(true)],
        requiredYears: null,
        experienceYears: 5,
        signals: ["a", "b"],
      }).score,
    ).toBe(4.5)
  })

  it("scores 1.0 with a blocker when there are no requirements", () => {
    expect(
      computeScore({
        matched: [],
        requiredYears: null,
        experienceYears: 5,
        signals: [],
      }),
    ).toEqual({
      score: 1,
      blockers: ["No requirements could be extracted"],
    })
  })

  it("uses all requirements when none is a must-have", () => {
    expect(
      computeScore({
        matched: [m(true, false), m(false, false)],
        requiredYears: null,
        experienceYears: 5,
        signals: [],
      }).score,
    ).toBe(3)
  })

  it("ignores nice-to-haves when there are must-haves", () => {
    expect(
      computeScore({
        matched: [m(true, true), m(false, false), m(false, false)],
        requiredYears: null,
        experienceYears: 5,
        signals: [],
      }).score,
    ).toBe(5)
  })

  it("clamps to 1..5 and rounds to one decimal", () => {
    expect(
      computeScore({
        matched: [m(false)],
        requiredYears: 20,
        experienceYears: 0,
        signals: ["x"],
      }).score,
    ).toBe(1)
    expect(
      computeScore({
        matched: [m(true), m(true), m(false)],
        requiredYears: null,
        experienceYears: 5,
        signals: [],
      }).score,
    ).toBe(3.7)
  })

  it("never returns NaN, whatever the numbers", () => {
    const inputs = [
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.NEGATIVE_INFINITY,
      -3,
    ]
    for (const experienceYears of inputs) {
      for (const requiredYearsValue of [
        null,
        Number.NaN,
        5,
        Number.POSITIVE_INFINITY,
      ]) {
        const out = computeScore({
          matched: [m(true), m(false)],
          requiredYears: requiredYearsValue,
          experienceYears,
          signals: [],
        })
        expect(Number.isFinite(out.score)).toBe(true)
        expect(out.score).toBeGreaterThanOrEqual(1)
        expect(out.score).toBeLessThanOrEqual(5)
      }
    }
  })
})

type Llm = typeof completeJson
const fakeLlm = (out: unknown) =>
  vi.fn(async () => out) as unknown as Llm & ReturnType<typeof vi.fn>

const posting = {
  title: "Backend Engineer",
  company: "Acme Payments",
  description: "We need PostgreSQL and TypeScript. 5+ years of experience.",
}

describe("scoreJob", () => {
  it("sends only the posting text, never the profile", async () => {
    const llm = fakeLlm({
      requirements: [{ text: "PostgreSQL", must: true }],
      summary: "s",
    })
    await scoreJob(posting, snapshot(), [], NOW, llm)
    const call = llm.mock.calls[0][0]
    const sent = `${call.system}\n${call.user}`
    expect(call.user).toContain("Backend Engineer")
    expect(call.user).toContain("Acme Payments")
    expect(call.user).toContain("PostgreSQL and TypeScript")
    expect(call.model).toBe("claude-haiku-5-5")
    expect(sent).not.toContain("Ada Lovelace")
    expect(sent).not.toContain("ada@example.com")
    expect(sent).not.toContain("Analytical Engines")
    for (const e of snapshot().experiences) {
      for (const b of e.bullets) expect(sent).not.toContain(b.text)
    }
    for (const p of snapshot().projects) {
      for (const b of p.bullets) expect(sent).not.toContain(b.text)
    }
  })

  it("computes the score in code from the model's requirements", async () => {
    const llm = fakeLlm({
      requirements: [
        { text: "PostgreSQL and TypeScript", must: true },
        { text: "Kubernetes operators", must: true },
        { text: "Haskell", must: false },
      ],
      summary: "Backend role at a payments company.",
      score: 5, // a model-supplied score must be ignored
    })
    const out = await scoreJob(posting, snapshot(), [], NOW, llm)
    expect(out.model).toBe("claude-haiku-5-5")
    expect(out.summary).toBe("Backend role at a payments company.")
    expect(out.requirements.map((r) => [r.text, r.covered])).toEqual([
      ["PostgreSQL and TypeScript", true],
      ["Kubernetes operators", false], // b3 shares only one token with it
      ["Haskell", false],
    ])
    // one of two must-haves covered: 1 + 4 * 0.5
    expect(out.score).toBe(3)
    expect(out.blockers).toEqual([])
  })

  it("adds the years blocker from a requirement text", async () => {
    const llm = fakeLlm({
      requirements: [
        { text: "PostgreSQL", must: true },
        { text: "5+ years of backend experience", must: true },
      ],
      summary: "s",
    })
    const young = snapshot()
    young.experiences[0].startDate = "2025-01-01"
    const out = await scoreJob(posting, young, [], NOW, llm)
    expect(out.blockers[0]).toMatch(/^Requires 5\+ years; you have 1\.\d$/)
    // one of two must-haves covered (3.0) minus the scaled penalty (gap 3.6 is
    // 2.3), clamped at 1
    expect(out.score).toBe(1)
  })

  it("ignores years mentioned only in the posting text", async () => {
    const llm = fakeLlm({
      requirements: [{ text: "PostgreSQL", must: true }],
      summary: "s",
    })
    const out = await scoreJob(
      {
        ...posting,
        description:
          "We have 15 years of experience serving customers. 10+ years of growth.",
      },
      snapshot(),
      [],
      NOW,
      llm,
    )
    expect(out.blockers).toEqual([])
    expect(out.score).toBe(5)
  })

  it("ignores a nice-to-have years requirement", async () => {
    const llm = fakeLlm({
      requirements: [
        { text: "PostgreSQL", must: true },
        { text: "5+ years of Kubernetes (nice to have)", must: false },
      ],
      summary: "s",
    })
    const young = snapshot()
    young.experiences[0].startDate = "2025-01-01"
    const out = await scoreJob(posting, young, [], NOW, llm)
    expect(out.blockers).toEqual([])
    expect(out.score).toBe(5)
  })

  it("applies the same years text when it is a must-have", async () => {
    const llm = fakeLlm({
      requirements: [
        { text: "PostgreSQL", must: true },
        { text: "5+ years of Kubernetes", must: true },
      ],
      summary: "s",
    })
    const young = snapshot()
    young.experiences[0].startDate = "2025-01-01"
    const out = await scoreJob(posting, young, [], NOW, llm)
    expect(out.blockers[0]).toMatch(/^Requires 5\+ years; you have 1\.\d$/)
  })

  it("falls back to all requirements when none is a must-have", async () => {
    const llm = fakeLlm({
      requirements: [
        { text: "PostgreSQL", must: false },
        { text: "5+ years of experience", must: false },
      ],
      summary: "s",
    })
    const young = snapshot()
    young.experiences[0].startDate = "2025-01-01"
    const out = await scoreJob(posting, young, [], NOW, llm)
    expect(out.blockers[0]).toMatch(/^Requires 5\+ years/)
  })

  it("takes the largest years figure among the must-haves only", async () => {
    const llm = fakeLlm({
      requirements: [
        { text: "3+ years of Go", must: true },
        { text: "10+ years of leadership (preferred)", must: false },
      ],
      summary: "s",
    })
    const young = snapshot()
    young.experiences[0].startDate = "2025-01-01"
    const out = await scoreJob(posting, young, [], NOW, llm)
    expect(out.blockers[0]).toMatch(/^Requires 3\+ years/)
  })

  it("applies the signals penalty only for two or more signals", async () => {
    const llm = fakeLlm({
      requirements: [{ text: "PostgreSQL", must: true }],
      summary: "s",
    })
    const score = async (signals: string[]) =>
      (
        await scoreJob(
          { ...posting, description: "PostgreSQL" },
          snapshot(),
          signals,
          NOW,
          llm,
        )
      ).score
    expect(await score(["Very short description"])).toBe(5)
    expect(await score(["Very short description", "No location"])).toBe(4.5)
  })

  it("scores 1.0 with a blocker when the model finds no requirements", async () => {
    const out = await scoreJob(
      posting,
      snapshot(),
      [],
      NOW,
      fakeLlm({ requirements: [], summary: "s" }),
    )
    expect(out.score).toBe(1)
    expect(out.blockers).toContain("No requirements could be extracted")
  })

  it("scores 1.0 with a blocker for an empty snapshot", async () => {
    const llm = fakeLlm({
      requirements: [{ text: "PostgreSQL", must: true }],
      summary: "s",
    })
    const out = await scoreJob(posting, empty, [], NOW, llm)
    expect(out.score).toBe(1)
    expect(Number.isNaN(out.score)).toBe(false)
    expect(out.blockers.length).toBeGreaterThan(0)
    expect(out.requirements[0].covered).toBe(false)
  })

  it("stays valid when no experience has usable dates", async () => {
    const s = snapshot()
    s.experiences[0].startDate = "n/a"
    const llm = fakeLlm({
      requirements: [
        { text: "PostgreSQL", must: true },
        { text: "5+ years of experience", must: true },
      ],
      summary: "s",
    })
    const out = await scoreJob(posting, s, [], NOW, llm)
    expect(Number.isFinite(out.score)).toBe(true)
    expect(out.blockers[0]).toBe("Requires 5+ years; you have 0.0")
  })

  it("truncates a very long description before sending it", async () => {
    const llm = fakeLlm({ requirements: [], summary: "s" })
    await scoreJob(
      { ...posting, description: "word ".repeat(20_000) },
      snapshot(),
      [],
      NOW,
      llm,
    )
    expect(llm.mock.calls[0][0].user.length).toBeLessThan(13_000)
  })

  it("cuts more than 15 requirements to the first 15 instead of rejecting", async () => {
    const many = Array.from({ length: 20 }, (_, i) => ({
      text: `Requirement number ${i}`,
      must: false,
    }))
    // Behave like completeJson: validate the raw answer with the request's schema.
    const llm = vi.fn(
      async (req: { schema: { parse: (v: unknown) => unknown } }) =>
        req.schema.parse({ requirements: many, summary: "s" }),
    ) as unknown as Llm
    const out = await scoreJob(posting, snapshot(), [], NOW, llm)
    expect(out.requirements).toHaveLength(15)
    expect(out.requirements.map((r) => r.text)).toEqual(
      many.slice(0, 15).map((r) => r.text),
    )
  })

  it("keeps the request schema strict about shape", async () => {
    const llm = fakeLlm({ requirements: [], summary: "s" })
    await scoreJob(posting, snapshot(), [], NOW, llm)
    const { schema } = llm.mock.calls[0][0]
    expect(
      schema.safeParse({
        requirements: [{ text: "x", must: "yes" }],
        summary: "s",
      }).success,
    ).toBe(false)
    expect(
      schema.safeParse({
        requirements: [{ text: "", must: true }],
        summary: "s",
      }).success,
    ).toBe(false)
    expect(schema.safeParse({ requirements: [], summary: 3 }).success).toBe(
      false,
    )
    expect(schema.safeParse({ requirements: [], summary: "s" }).success).toBe(
      true,
    )
  })

  it("lets a model failure reject, for the caller to handle", async () => {
    const llm = vi.fn(async () => {
      throw new Error("Model output failed schema validation at: summary")
    }) as unknown as Llm
    await expect(scoreJob(posting, snapshot(), [], NOW, llm)).rejects.toThrow(
      /schema/,
    )
  })
})
