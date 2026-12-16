import { describe, expect, it } from "vitest"
import type { ProfileSnapshot } from "../../types"
import { NOW, profile } from "../__fixtures__/fit-postings"
import { matchRequirement, scoreJob } from "../fit"

const withLanguages = (
  languages: { name: string; proficiency: string | null }[],
): ProfileSnapshot => ({ ...profile, languages })

const A2 = "Elementary proficiency"
const B1 = "Limited working proficiency"
const B2 = "Professional working proficiency"
const C1 = "Full professional proficiency"
const C2 = "Native or bilingual proficiency"

const asked = (text: string, language: "Italian" | "English", have: string) =>
  matchRequirement(
    { text, must: true, kind: "language" },
    withLanguages([{ name: language, proficiency: have }]),
    NOW,
  )

// A job whose other requirements are all met, plus one language line.
const run = (have: string, text: string) =>
  scoreJob(
    { title: "T", company: "C", description: "D" },
    withLanguages([{ name: "English", proficiency: have }]),
    [],
    NOW,
    (async (req: { schema: { parse: (x: unknown) => unknown } }) =>
      req.schema.parse({
        requirements: [
          { text: "TypeScript", must: true, kind: "skill", core: true },
          { text: "PostgreSQL", must: true, kind: "skill" },
          { text: "Docker", must: true, kind: "skill" },
          { text: "AWS", must: true, kind: "skill" },
          { text, must: true, kind: "language" },
        ],
        summary: "s",
      })) as never,
  )

describe("business, very good and excellent are mapped to levels", () => {
  it.each(["Business-level Italian", "Business Italian"])(
    "%s is not met by A2, and the gap gates (B2 asked, two levels)",
    (text) => {
      const m = asked(text, "Italian", A2)
      expect(m.covered).toBe(false)
      expect(m.languageGaps).toEqual([
        { language: "Italian", asked: "B2", have: "A2", gate: true },
      ])
    },
  )

  it("Business-level Italian is met by B2, C1 and C2, and not by B1 (one level, no gate)", () => {
    for (const have of [B2, C1, C2]) {
      expect(asked("Business-level Italian", "Italian", have).covered).toBe(
        true,
      )
    }
    const b1 = asked("Business-level Italian", "Italian", B1)
    expect(b1.covered).toBe(false)
    expect(b1.languageGaps?.[0].gate).toBe(false)
  })

  it("Business English is met by B2 and not by A2", () => {
    expect(asked("Business English", "English", B2).covered).toBe(true)
    expect(asked("Business English", "English", A2).covered).toBe(false)
    expect(
      asked("Business English", "English", A2).languageGaps?.[0].asked,
    ).toBe("B2")
  })

  it("Excellent written and spoken English is met by C1 and C2, not by B2", () => {
    const text = "Excellent written and spoken English"
    expect(asked(text, "English", C1).covered).toBe(true)
    expect(asked(text, "English", C2).covered).toBe(true)
    const b2 = asked(text, "English", B2)
    expect(b2.covered).toBe(false)
    expect(b2.languageGaps).toEqual([
      { language: "English", asked: "C1", have: "B2", gate: false },
    ])
  })

  it("Excellent English against B2 is a one-level gap: not covered, no blocker, no cap", async () => {
    const out = await run(B2, "Excellent written and spoken English")
    expect(out.blockers).toEqual([])
    expect(out.requirements[4].covered).toBe(false)
    expect(out.score).toBe(4.3) // 5 of 6 weight, no cap
  })

  it("Excellent English against A2 gates", async () => {
    const out = await run(A2, "Excellent written and spoken English")
    expect(out.blockers).toEqual(["Requires English C1; you have A2"])
    expect(out.score).toBe(2.9)
  })

  it("Very good Italian is not met by A2", () => {
    const m = asked("Very good Italian", "Italian", A2)
    expect(m.covered).toBe(false)
    expect(m.languageGaps?.[0]).toMatchObject({
      language: "Italian",
      have: "A2",
    })
  })

  it("Very good English is B2: met by B2 and above, not met by B1", () => {
    expect(asked("Very good English", "English", B2).covered).toBe(true)
    expect(asked("Very good English", "English", C1).covered).toBe(true)
    const b1 = asked("Very good English", "English", B1)
    expect(b1.covered).toBe(false)
    expect(b1.languageGaps).toEqual([
      { language: "English", asked: "B2", have: "B1", gate: false },
    ])
    // "a very good command of English" does not make a B2 speaker look short
    expect(asked("A very good command of English", "English", B2).covered).toBe(
      true,
    )
  })

  it("Excellent English still needs C1, and fluent too", () => {
    expect(asked("Excellent English", "English", B2).covered).toBe(false)
    expect(asked("Excellent English", "English", C1).covered).toBe(true)
    expect(asked("Fluent English", "English", B2).covered).toBe(false)
  })

  it("very good is still tested before good: it is not B1", () => {
    // B1 would meet "good"; it must not meet "very good"
    expect(asked("Good English", "English", B1).covered).toBe(true)
    expect(asked("Very good English", "English", B1).covered).toBe(false)
  })

  it("keeps every earlier word where it was", () => {
    const level = (text: string, have: string) =>
      asked(text, "English", have).covered
    // good, working knowledge: B1
    expect(level("Good communication skills in English", B1)).toBe(true)
    expect(level("Working knowledge of English", A2)).toBe(false)
    // professional: B2; conversational and intermediate: B1; basic: A2
    expect(level("Professional English", B2)).toBe(true)
    expect(level("Conversational English", B1)).toBe(true)
    expect(level("Intermediate English", A2)).toBe(false)
    expect(level("Basic English", A2)).toBe(true)
    // fluent, advanced, proficient: C1; native, bilingual, mother tongue: C2
    for (const word of ["Fluent", "Advanced", "Proficient"]) {
      expect([word, level(`${word} English`, B2)]).toEqual([word, false])
      expect([word, level(`${word} English`, C1)]).toEqual([word, true])
    }
    for (const word of ["Native", "Bilingual"]) {
      expect([word, level(`${word} English`, C1)]).toEqual([word, false])
      expect([word, level(`${word} English`, C2)]).toEqual([word, true])
    }
    expect(level("English mother tongue", C2)).toBe(true)
    // a CEFR code still wins over any word
    expect(level("Business English (C1)", B2)).toBe(false)
    expect(level("Business English (B1)", B2)).toBe(true)
  })
})

describe("the opener lexicon knows more technologies", () => {
  // technologies the fixture profile does not have
  const MISSING = [
    "Snowflake",
    "Tableau",
    "Selenium",
    "Cypress",
    "Pandas",
    "TensorFlow",
    "Gradle",
    "DynamoDB",
    "NumPy",
    "PyTorch",
    "Scikit-learn",
    "Maven",
    "Airflow",
    "Databricks",
    "Spark",
    "Kafka",
    "RabbitMQ",
    "Elasticsearch",
    "Terraform",
    "Ansible",
    "Kubernetes",
    "Salesforce",
    "Rails",
    "Ruby",
    "Laravel",
    "PHP",
    "Symfony",
    "Django",
    "Flask",
    "FastAPI",
    "Spring",
    "gRPC",
    "Playwright",
    "Jenkins",
    "Datadog",
    "Grafana",
    "Prometheus",
  ]

  it.each(MISSING)(
    "a core line '%s and TypeScript' is not covered by TypeScript alone",
    (tech) => {
      const m = matchRequirement(
        {
          text: `${tech} and TypeScript`,
          must: true,
          kind: "skill",
          core: true,
        },
        profile,
        NOW,
      )
      expect(m.covered).toBe(false)
    },
  )

  it("Snowflake and Python, as a core line, is not covered by Python alone", () => {
    expect(
      matchRequirement(
        { text: "Snowflake and Python", must: true, kind: "skill", core: true },
        profile,
        NOW,
      ).covered,
    ).toBe(false)
  })

  it("Tableau and SQL, not core, earns 0.5 when only SQL is known", () => {
    expect(
      matchRequirement(
        { text: "Tableau and SQL", must: true, kind: "skill" },
        profile,
        NOW,
      ),
    ).toMatchObject({ covered: true, partial: true, credit: 0.5 })
  })

  it("still covers a first-word technology the profile has", () => {
    for (const text of [
      "Python and SQL",
      "Docker and Redis",
      "GraphQL and TypeScript",
    ]) {
      expect([
        text,
        matchRequirement(
          { text, must: true, kind: "skill", core: true },
          profile,
          NOW,
        ).covered,
      ]).toEqual([text, true])
    }
  })

  it("still reads an ordinary opening word as prose", () => {
    for (const text of [
      "Familiar with Docker",
      "Expertise in TypeScript",
      "Exposure to PostgreSQL",
    ]) {
      expect(
        matchRequirement(
          { text, must: true, kind: "skill", core: true },
          profile,
          NOW,
        ).covered,
      ).toBe(true)
    }
  })
})
