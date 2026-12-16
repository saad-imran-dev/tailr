import { describe, expect, it, vi } from "vitest"
import type { completeJson } from "../../llm"
import type { ProfileSnapshot } from "../../types"
import {
  type MatchedRequirement,
  computeScore,
  matchRequirement,
  requiredYears,
  scoreJob,
} from "../fit"

const NOW = new Date("2026-12-16T12:00:00Z")

const edu = (
  degree: string,
  field: string | null,
  startDate: string,
  endDate: string | null,
) => ({
  id: `${degree}-${field}`,
  institution: "Uni",
  degree,
  field,
  country: null,
  startDate,
  endDate,
})

const snap = (over: Partial<ProfileSnapshot> = {}): ProfileSnapshot => ({
  profile: null,
  skills: [],
  experiences: [
    {
      id: "e1",
      company: "Co",
      role: "Engineer",
      location: null,
      startDate: "2025-01-07",
      endDate: null,
      bullets: [],
    },
  ],
  projects: [],
  education: [
    edu("Bachelor of Science", "Computer Science", "2019-09-01", "2023-06-30"),
    edu("Master of Science", "Computer Engineering", "2024-10-01", null),
  ],
  languages: [
    { name: "English", proficiency: "Fluent" },
    { name: "Italian", proficiency: "B1" },
  ],
  ...over,
})

const covered = (
  text: string,
  kind: "education" | "language" | "years",
  s: ProfileSnapshot = snap(),
  must = true,
) => matchRequirement({ text, must, kind }, s, NOW).covered

describe("education requirements are matched against the education rows", () => {
  it.each([
    "Bachelor's degree in Computer Science or related field",
    "BSc in Computer Science",
    "Laurea triennale in Informatica",
    "Degree in Computer Science",
    "A university degree",
    "Currently enrolled in a Master's degree in Computer Science or Engineering",
    "Master's student in computer engineering",
    "Enrolled in a bachelor's or master's programme",
  ])("covers %s", (text) => {
    expect(covered(text, "education")).toBe(true)
  })

  it.each([
    [
      "a completed master's the profile only has under way",
      "Master's degree in Computer Science",
    ],
    ["a higher level", "PhD in Computer Science"],
    ["a higher level in Italian", "Laurea magistrale in Informatica"],
    ["another field", "Degree in Law"],
    [
      "another field, named first",
      "MSc in Statistics, Mathematics or related field",
    ],
    ["enrolment in a doctorate", "Currently enrolled in a PhD"],
  ])("does not cover %s", (_label, text) => {
    expect(covered(text, "education")).toBe(false)
  })

  it("accepts a field-less education row for a field requirement", () => {
    const s = snap({
      education: [edu("Bachelor", null, "2015-01-01", "2018-01-01")],
    })
    expect(
      covered("Bachelor's degree in Computer Science", "education", s),
    ).toBe(true)
  })

  it("counts an end date in the future as still enrolled", () => {
    const s = snap({
      education: [
        edu(
          "Master of Science",
          "Computer Science",
          "2025-10-01",
          "2027-07-01",
        ),
      ],
    })
    expect(
      covered("Currently enrolled in a Master's degree", "education", s),
    ).toBe(true)
    expect(covered("Master's degree in Computer Science", "education", s)).toBe(
      false,
    )
  })

  it("covers nothing without education rows", () => {
    expect(
      covered("Bachelor's degree", "education", snap({ education: [] })),
    ).toBe(false)
  })

  it("does not read an unknown degree as a level", () => {
    const s = snap({ education: [edu("N/A", null, "1830-01-01", null)] })
    expect(covered("Bachelor's degree", "education", s)).toBe(false)
  })

  it("names the matching row as evidence", () => {
    const m = matchRequirement(
      {
        text: "Bachelor's degree in Computer Science",
        must: true,
        kind: "education",
      },
      snap(),
      NOW,
    )
    expect(m.evidence).toBe("Bachelor of Science in Computer Science")
    expect(m.bulletId).toBeNull()
  })
})

describe("language requirements are matched against the languages list", () => {
  it.each([
    "Fluent English",
    "Good communication skills in English",
    "English (C1)",
    "Italian",
    "Basic Italian",
  ])("covers %s", (text) => {
    expect(covered(text, "language")).toBe(true)
  })

  it.each([
    "Fluent Italian",
    "Italian C2",
    "Native Italian speaker",
    "German B2",
    "Fluent German",
  ])("does not cover %s", (text) => {
    expect(covered(text, "language")).toBe(false)
  })

  it("counts a listed language with no proficiency as covered, even when fluent is asked", () => {
    const s = snap({ languages: [{ name: "Italian", proficiency: null }] })
    expect(covered("Fluent Italian", "language", s)).toBe(true)
  })

  it.each(["C1", "C2", "Native", "Full professional proficiency", "fluent"])(
    "treats %s as fluent",
    (proficiency) => {
      const s = snap({ languages: [{ name: "English", proficiency }] })
      expect(covered("Fluent English", "language", s)).toBe(true)
    },
  )

  it("does not treat an intermediate level as fluent", () => {
    const s = snap({ languages: [{ name: "English", proficiency: "B2" }] })
    expect(covered("Fluent English", "language", s)).toBe(false)
    expect(covered("English", "language", s)).toBe(true)
  })

  it("covers nothing when the snapshot has no languages", () => {
    expect(
      covered("Fluent English", "language", snap({ languages: undefined })),
    ).toBe(false)
    expect(covered("Fluent English", "language", snap({ languages: [] }))).toBe(
      false,
    )
  })
})

describe("years requirements are judged once, against the experience", () => {
  it("covers a requirement within a year of the experience, and not beyond", () => {
    // 1.94 years of experience at NOW: 2.94 is the most it can meet
    expect(
      covered("2+ years of experience in backend development", "years"),
    ).toBe(true)
    expect(covered("At least 2 years of experience", "years")).toBe(true)
    expect(covered("3+ years of experience", "years")).toBe(false)
    expect(covered("5+ years of experience", "years")).toBe(false)
  })

  it("does not judge a years line that states no number (not a tick)", () => {
    expect(covered("Relevant professional experience", "years")).toBe(false)
    expect(
      matchRequirement(
        { text: "Relevant professional experience", must: true, kind: "years" },
        snap(),
        NOW,
      ).judged,
    ).toBe(false)
  })
})

const m = (over: Partial<MatchedRequirement>): MatchedRequirement => ({
  text: "r",
  must: true,
  covered: true,
  bulletId: null,
  evidence: null,
  ...over,
})
const score = (
  matched: MatchedRequirement[],
  requiredYears: number | null = null,
) => computeScore({ matched, requiredYears, experienceYears: 2, signals: [] })

describe("computeScore leaves years and soft requirements out of the coverage basis", () => {
  it("does not count an uncovered years requirement as a miss", () => {
    expect(score([m({}), m({ kind: "years", covered: false })]).score).toBe(5)
  })

  it("does not count an uncovered soft requirement as a miss", () => {
    expect(score([m({}), m({ kind: "soft", covered: false })]).score).toBe(5)
  })

  it("counts education, language, skill and other requirements", () => {
    for (const kind of ["education", "language", "skill", "other"] as const) {
      expect(score([m({}), m({ kind, covered: false })]).score).toBe(3)
    }
  })

  it("scores on all requirements when every one is years or soft", () => {
    expect(
      score([
        m({ kind: "years", covered: false }),
        m({ kind: "soft", covered: true }),
      ]).score,
    ).toBe(3)
  })

  it("charges the years once: a years line plus the blocker costs the penalty only", () => {
    const out = score([m({}), m({ kind: "years", covered: false })], 6)
    // gap 4: penalty 1 + 0.5 * 3 = 2.5 once, and the years line is not a miss
    expect(out.score).toBe(2.5)
    expect(out.blockers).toEqual(["Requires 6+ years; you have 2.0"])
  })
})

describe("years patterns and the blocker text", () => {
  it.each([
    ["Almeno 5 anni di esperienza", 5],
    ["5+ anni", 5],
    ["1 anno di esperienza", 1],
    ["3-5 anni", 5],
    ["Minimo 2 anni", 2],
  ])("reads %s", (text, years) => {
    expect(requiredYears(text)).toBe(years)
  })

  it("rounds the experience in the blocker down, so it never contradicts the rule", () => {
    // 1.96 years: 3 > 1.96 + 1, so the blocker fires, and it must say 1.9
    const out = computeScore({
      matched: [m({})],
      requiredYears: 3,
      experienceYears: 1.96,
      signals: [],
    })
    expect(out.blockers).toEqual(["Requires 3+ years; you have 1.9"])
  })
})

type Llm = typeof completeJson
const fakeLlm = (out: unknown) =>
  vi.fn(async () => out) as unknown as Llm & ReturnType<typeof vi.fn>
const posting = { title: "Backend Engineer", company: "Acme", description: "x" }

describe("scoreJob with kinds", () => {
  const skills = [
    {
      id: "s1",
      name: "TypeScript",
      category: "L",
      proficiency: 5,
      yearsExperience: 2,
      notes: null,
    },
  ]
  const bullets = [
    { id: "b1", text: "Wrote TypeScript services", skills: ["TypeScript"] },
  ]
  const profile = snap({
    skills,
    experiences: [
      {
        id: "e1",
        company: "Co",
        role: "Eng",
        location: null,
        startDate: "2025-01-07",
        endDate: null,
        bullets,
      },
    ],
  })

  it("judges each requirement by its kind and the years once", async () => {
    const llm = fakeLlm({
      requirements: [
        { text: "TypeScript", must: true, kind: "skill", core: true },
        {
          text: "Bachelor's degree in Computer Science",
          must: true,
          kind: "education",
        },
        { text: "Fluent English", must: true, kind: "language" },
        {
          text: "At least 2 years of experience in backend development",
          must: true,
          kind: "years",
        },
        { text: "Team player", must: true, kind: "soft" },
      ],
      summary: "s",
    })
    const out = await scoreJob(posting, profile, [], NOW, llm)
    expect(out.requirements.map((r) => [r.kind, r.covered])).toEqual([
      ["skill", true],
      ["education", true],
      ["language", true],
      ["years", true],
      ["soft", false],
    ])
    expect(out.score).toBe(5)
    expect(out.blockers).toEqual([])
  })

  it("charges an unmet years line once, through the blocker", async () => {
    const llm = fakeLlm({
      requirements: [
        { text: "TypeScript", must: true, kind: "skill" },
        {
          text: "At least 6 years of experience in backend development",
          must: true,
          kind: "years",
        },
      ],
      summary: "s",
    })
    const out = await scoreJob(posting, profile, [], NOW, llm)
    expect(out.requirements[1].covered).toBe(false)
    expect(out.blockers).toEqual(["Requires 6+ years; you have 1.9"])
    expect(out.score).toBe(2.5) // 5.0 for the one skill, minus the penalty (gap 4.06: 2.53)
  })

  it("treats a requirement without a kind as a skill", async () => {
    const llm = fakeLlm({
      requirements: [{ text: "TypeScript", must: true }],
      summary: "s",
    })
    const out = await scoreJob(posting, profile, [], NOW, llm)
    expect(out.requirements[0].covered).toBe(true)
  })

  it("asks for kind and core in the schema, with safe defaults", async () => {
    const llm = fakeLlm({
      requirements: [{ text: "x", must: true }],
      summary: "s",
    })
    await scoreJob(posting, profile, [], NOW, llm)
    const { schema } = llm.mock.calls[0][0]
    const parsed = schema.parse({
      requirements: [
        { text: "a", must: true, kind: "education", core: true },
        { text: "b", must: true },
        { text: "c", must: true, kind: "nonsense", core: "yes" },
      ],
      summary: "s",
    })
    expect(parsed.requirements).toEqual([
      { text: "a", must: true, kind: "education", core: true },
      { text: "b", must: true, kind: "skill", core: false },
      { text: "c", must: true, kind: "skill", core: false },
    ])
  })

  it("asks the model for English text and the kinds, and still sends only the posting", async () => {
    const llm = fakeLlm({
      requirements: [{ text: "x", must: true }],
      summary: "s",
    })
    await scoreJob(posting, profile, [], NOW, llm)
    const { system, user } = llm.mock.calls[0][0]
    expect(system).toMatch(/in English/)
    for (const kind of [
      "skill",
      "years",
      "education",
      "language",
      "soft",
      "other",
    ]) {
      expect(system).toContain(`"${kind}"`)
    }
    expect(system).toMatch(
      /core is true for the one to three must-haves that DEFINE the role/,
    )
    expect(system).toContain("main programming language or framework")
    expect(system).toContain("defining domain skill")
    expect(system).toContain("machine learning for a data-science role")
    expect(system).toContain("iOS development for a mobile role")
    expect(system).toContain("embedded firmware for an embedded role")
    expect(user).not.toContain("TypeScript")
    expect(user).not.toContain("Wrote")
  })
})
