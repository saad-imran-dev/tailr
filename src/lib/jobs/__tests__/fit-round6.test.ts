import { describe, expect, it } from "vitest"
import type { ProfileSnapshot } from "../../types"
import { NOW, profile } from "../__fixtures__/fit-postings"
import { type MatchedRequirement, computeScore, matchRequirement } from "../fit"

const covered = (
  text: string,
  s: ProfileSnapshot = profile,
  kind?: "education" | "language",
  core = false,
) => matchRequirement({ text, must: true, kind, core }, s, NOW).covered

describe("a core conjunction needs every technical part (I1, round 7: strict only for core)", () => {
  it.each([
    "Rust and TypeScript",
    "TypeScript and Rust",
    "Java and TypeScript",
    "Angular and TypeScript",
    "Python and Django",
    "Go and PostgreSQL",
    "Django with PostgreSQL",
    "Elixir/Phoenix with PostgreSQL",
    "AWS and GCP certifications",
    "TypeScript, Rust",
    "TypeScript & Rust",
  ])("misses %s when it is the core", (text) => {
    expect(covered(text, profile, undefined, true)).toBe(false)
  })

  it.each([
    "Node.js and TypeScript",
    "Docker & docker-compose",
    "Typescript, Node",
    "Node/Express style: Node/TypeScript",
    "TypeScript or Rust",
    "TypeScript/Rust",
    "AWS, GCP or Azure",
    "Experience with Docker and PostgreSQL",
    "Building REST APIs with Node.js",
  ])("covers %s", (text) => {
    expect(covered(text)).toBe(true)
  })

  it("does not count a sentence starter as a technology", () => {
    for (const text of [
      "Experience with TypeScript",
      "Strong TypeScript",
      "Solid PostgreSQL",
      "Hands-on Docker",
      "Production Node.js",
      "Advanced TypeScript",
      "Basic Git",
      "Good TypeScript",
      "Excellent PostgreSQL",
    ]) {
      expect([text, covered(text)]).toEqual([text, true])
    }
  })

  it("counts any other capitalised first word as a possible technology", () => {
    expect(covered("Elixir and TypeScript", profile, undefined, true)).toBe(
      false,
    )
    expect(covered("Django")).toBe(false)
  })

  it("stops every route from covering a requirement with an unknown technology", () => {
    // "Go" is too short to be a token, so PostgreSQL alone would cover it by words
    expect(covered("Go and PostgreSQL", profile, undefined, true)).toBe(false)
  })
})

describe("versions and qualifiers are ignored (I2)", () => {
  it.each([
    "Node.js 18+",
    "Postgres (RDS)",
    "Python 3.11",
    "TypeScript 5",
    "AWS (Lambda, SQS)",
    "Node.js v18",
    "TypeScript 5.x",
    "Docker (Compose)",
  ])("covers %s", (text) => {
    expect(covered(text)).toBe(true)
  })

  it("still counts an unknown word in brackets after something that is not a known skill", () => {
    expect(covered("Terraform (IaC)")).toBe(false)
    expect(covered("Experience with relational databases (PostgreSQL)")).toBe(
      true,
    )
  })

  it("does not let a version hide an unknown technology", () => {
    expect(
      covered("Rust 1.70 and TypeScript 5", profile, undefined, true),
    ).toBe(false)
  })
})

const withLanguages = (
  languages: { name: string; proficiency: string | null }[],
): ProfileSnapshot => ({ ...profile, languages })

const elementary = withLanguages([
  { name: "English", proficiency: "Full professional proficiency" },
  { name: "Italian", proficiency: "Elementary proficiency" },
])

describe("language levels on the CEFR scale (I3)", () => {
  it.each([
    "Italian (B1)",
    "Italian (B2)",
    "Working knowledge of Italian",
    "Good Italian",
    "Fluent Italian",
    "Italian mother tongue",
    "Italian C1",
  ])("%s is not met by Elementary Italian", (text) => {
    expect(covered(text, elementary, "language")).toBe(false)
  })

  it.each(["Basic Italian", "Italian (A2)", "Elementary Italian", "Italian"])(
    "%s is met by Elementary Italian",
    (text) => {
      expect(covered(text, elementary, "language")).toBe(true)
    },
  )

  it("needs every named language", () => {
    expect(covered("Fluent Italian and English", elementary, "language")).toBe(
      false,
    )
    const englishOnly = withLanguages([
      { name: "English", proficiency: "Full professional proficiency" },
    ])
    expect(covered("English and Italian", englishOnly, "language")).toBe(false)
    expect(covered("Fluent Italian and English", englishOnly, "language")).toBe(
      false,
    )
    expect(covered("English and Italian", elementary, "language")).toBe(true)
    expect(
      covered("Italian (B1) and English (C1)", elementary, "language"),
    ).toBe(false)
  })

  it("lets 'or' be met by either language", () => {
    expect(covered("English or Italian", elementary, "language")).toBe(true)
    expect(covered("Fluent German or Italian", elementary, "language")).toBe(
      false,
    )
  })

  it("compares each language with the level written next to it", () => {
    const both = withLanguages([
      { name: "English", proficiency: "Full professional proficiency" },
      { name: "Italian", proficiency: "Limited working proficiency" },
    ])
    expect(covered("English (C1) and Italian (B1)", both, "language")).toBe(
      true,
    )
    expect(covered("English (C1) and Italian (B2)", both, "language")).toBe(
      false,
    )
  })

  it.each([
    ["Elementary proficiency", "A2"],
    ["Limited working proficiency", "B1"],
    ["Professional working proficiency", "B2"],
    ["Full professional proficiency", "C1"],
    ["Native or bilingual proficiency", "C2"],
  ])("reads LinkedIn's %s as %s", (proficiency, level) => {
    const s = withLanguages([{ name: "Italian", proficiency }])
    const rank = ["A1", "A2", "B1", "B2", "C1", "C2"]
    for (const asked of rank) {
      expect([asked, covered(`Italian (${asked})`, s, "language")]).toEqual([
        asked,
        rank.indexOf(asked) <= rank.indexOf(level),
      ])
    }
  })

  // R31: LinkedIn's Professional working proficiency is B2, and C1 needs Full
  // professional. "Fluent" in a posting is C1.
  it("does not meet 'Fluent English' (C1) with Professional working (B2), but does with Full professional or Native", () => {
    const has = (proficiency: string, text: string) =>
      covered(
        text,
        withLanguages([{ name: "English", proficiency }]),
        "language",
      )
    expect(has("Professional working proficiency", "Fluent English")).toBe(
      false,
    )
    expect(has("Full professional proficiency", "Fluent English")).toBe(true)
    expect(has("Native or bilingual proficiency", "Fluent English")).toBe(true)
  })

  it("meets a 'good command' or B2 English requirement with Professional working", () => {
    const has = (text: string) =>
      covered(
        text,
        withLanguages([
          { name: "English", proficiency: "Professional working proficiency" },
        ]),
        "language",
      )
    expect(has("Good command of English")).toBe(true)
    expect(has("English (B2)")).toBe(true)
    expect(has("English (B1)")).toBe(true)
    expect(has("Professional English")).toBe(true)
    expect(has("English (C1)")).toBe(false)
  })

  it("meets English (C1) with Full professional or native, not with Professional working (B2)", () => {
    const has = (proficiency: string) =>
      covered(
        "English (C1)",
        withLanguages([{ name: "English", proficiency }]),
        "language",
      )
    expect(has("Full professional proficiency")).toBe(true)
    expect(has("Native or bilingual proficiency")).toBe(true)
    expect(has("Professional working proficiency")).toBe(false)
  })

  it("treats a language listed with no proficiency as covered", () => {
    expect(
      covered(
        "Italian mother tongue",
        withLanguages([{ name: "Italian", proficiency: null }]),
        "language",
      ),
    ).toBe(true)
  })

  it("reports the gap on the requirement", () => {
    const m = matchRequirement(
      { text: "Italian mother tongue", must: true, kind: "language" },
      elementary,
      NOW,
    )
    expect(m.covered).toBe(false)
    expect(m.languageGaps).toEqual([
      { language: "Italian", asked: "C2", have: "A2", gate: true },
    ])
    const none = matchRequirement(
      { text: "German B2", must: true, kind: "language" },
      elementary,
      NOW,
    )
    expect(none.languageGaps).toEqual([
      { language: "German", asked: "B2", have: null, gate: true },
    ])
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
const run = (matched: MatchedRequirement[]) =>
  computeScore({
    matched,
    requiredYears: null,
    experienceYears: 2,
    signals: [],
  })

describe("a must-have language gates the score like a core item (I3)", () => {
  const gap = (over = {}) =>
    m({
      kind: "language",
      covered: false,
      languageGaps: [
        { language: "Italian", asked: "C2", have: "A2", gate: true },
      ],
      ...over,
    })

  it("adds the blocker and caps the score at 2.9", () => {
    const out = run([m({}), m({}), m({}), m({}), m({}), gap()])
    expect(out.score).toBe(2.9)
    expect(out.blockers).toEqual(["Requires Italian C2; you have A2"])
  })

  it("says 'none' when the language is not listed, and omits an unasked level", () => {
    const out = run([
      m({}),
      gap({
        languageGaps: [
          { language: "German", asked: null, have: null, gate: true },
        ],
      }),
    ])
    expect(out.blockers).toEqual(["Requires German; you have none"])
  })

  it("has one blocker per missing language", () => {
    const out = run([
      m({}),
      gap({
        languageGaps: [
          { language: "Italian", asked: "C1", have: "A2", gate: true },
          { language: "German", asked: "C1", have: null, gate: true },
        ],
      }),
    ])
    expect(out.blockers).toEqual([
      "Requires Italian C1; you have A2",
      "Requires German C1; you have none",
    ])
  })

  it("does not gate on a nice-to-have language, nor when the language is met", () => {
    expect(run([m({}), gap({ must: false })])).toEqual({
      score: 5,
      blockers: [],
    })
    expect(run([m({}), m({ kind: "language" })])).toEqual({
      score: 5,
      blockers: [],
    })
  })

  it("puts the language blocker after the core blocker", () => {
    const out = run([m({ text: "Java", core: true, covered: false }), gap()])
    expect(out.blockers).toEqual([
      "Missing core stack: Java",
      "Requires Italian C2; you have A2",
    ])
  })
})

describe("common degree phrasings (I4)", () => {
  it.each([
    "Bachelor's degree in CS",
    "Bachelor's or Master's in CS, Engineering or related",
    "Degree in Engineering",
    "Degree in a technical field",
    "BSc/MSc in Computer Science",
    "Bachelor's degree in CS or related field",
    "Degree in IT",
    "Degree in a STEM field",
    "Bachelor's degree in a related field",
    "Bachelor's degree in Computer Science or a similar field",
  ])("covers %s", (text) => {
    expect(covered(text, profile, "education")).toBe(true)
  })

  it.each([
    "Master's degree in CS",
    "PhD in CS",
    "Degree in Law",
    "Degree in Statistics",
  ])("does not cover %s", (text) => {
    expect(covered(text, profile, "education")).toBe(false)
  })
})
