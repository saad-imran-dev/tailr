import { describe, expect, it } from "vitest"
import type { ProfileSnapshot } from "../../types"
import { NOW, profile } from "../__fixtures__/fit-postings"
import { computeScore, matchRequirement, scoreJob } from "../fit"

const withLanguages = (
  languages: { name: string; proficiency: string | null }[] | undefined,
): ProfileSnapshot => ({ ...profile, languages })

const english = (proficiency: string) =>
  withLanguages([
    { name: "English", proficiency },
    { name: "Italian", proficiency: "Elementary proficiency" },
  ])

// A job whose other requirements are all met, plus one language line.
const run = (
  snapshot: ProfileSnapshot,
  language: { text: string; must?: boolean },
) =>
  scoreJob(
    { title: "T", company: "C", description: "D" },
    snapshot,
    [],
    NOW,
    (async (req: { schema: { parse: (x: unknown) => unknown } }) =>
      req.schema.parse({
        requirements: [
          { text: "TypeScript", must: true, kind: "skill", core: true },
          { text: "PostgreSQL", must: true, kind: "skill" },
          { text: "Docker", must: true, kind: "skill" },
          { text: "AWS", must: true, kind: "skill" },
          {
            text: language.text,
            must: language.must ?? true,
            kind: "language",
          },
        ],
        summary: "s",
      })) as never,
  )

describe("a language gates the score only on a real gap (I1)", () => {
  it("a one-level gap is not a blocker and not a cap: Fluent English (C1) against Professional working (B2)", async () => {
    const out = await run(english("Professional working proficiency"), {
      text: "Fluent English",
    })
    expect(out.blockers).toEqual([])
    // not covered, so it costs its share: the core TypeScript counts double, so
    // 5 of 6 weight is covered: 1 + 4 * 5/6
    expect(out.requirements[4]).toMatchObject({
      kind: "language",
      covered: false,
    })
    expect(out.score).toBe(4.3)
  })

  it.each([
    "Proficient in English",
    "Fluent in English (written and spoken)",
    "English (C1)",
  ])("%s with a B2 profile does not gate", async (text) => {
    const out = await run(english("Professional working proficiency"), { text })
    expect(out.blockers).toEqual([])
    expect(out.score).toBeGreaterThan(2.9)
  })

  it("a two-level gap gates: English C1 asked against A2", async () => {
    const out = await run(english("Elementary proficiency"), {
      text: "English (C1)",
    })
    expect(out.blockers).toEqual(["Requires English C1; you have A2"])
    expect(out.score).toBe(2.9)
  })

  it("a language the profile does not list gates", async () => {
    const out = await run(english("Full professional proficiency"), {
      text: "German B2",
    })
    expect(out.blockers).toEqual(["Requires German B2; you have none"])
    expect(out.score).toBe(2.9)
  })

  it("Italian mother tongue gates for an Elementary Italian", async () => {
    const out = await run(english("Full professional proficiency"), {
      text: "Italian mother tongue",
    })
    expect(out.blockers).toEqual(["Requires Italian C2; you have A2"])
    expect(out.score).toBe(2.9)
  })

  it("native or mother tongue asked gates when the profile is below C1", async () => {
    const has = (proficiency: string) =>
      run(english(proficiency), { text: "Native English speaker" })
    expect((await has("Professional working proficiency")).blockers).toEqual([
      "Requires English C2; you have B2",
    ])
    expect((await has("Limited working proficiency")).blockers).toHaveLength(1)
  })

  it("native asked against C1 is a one-level gap: no gate", async () => {
    const out = await run(english("Full professional proficiency"), {
      text: "Native English speaker",
    })
    expect(out.blockers).toEqual([])
    expect(out.requirements[4].covered).toBe(false)
  })

  it("Fluent Italian and English with Italian A2 and English C1 gates on the Italian gap only", async () => {
    const out = await run(english("Full professional proficiency"), {
      text: "Fluent Italian and English",
    })
    expect(out.blockers).toEqual(["Requires Italian C1; you have A2"])
    expect(out.score).toBe(2.9)
  })

  it("a one-level gap among two languages does not gate, a two-level one does", async () => {
    const mixed = withLanguages([
      { name: "English", proficiency: "Professional working proficiency" },
      { name: "Italian", proficiency: "Limited working proficiency" },
    ])
    // English C1 against B2 is one level; Italian B2 against B1 is one level
    expect(
      (await run(mixed, { text: "English (C1) and Italian (B2)" })).blockers,
    ).toEqual([])
    // Italian C1 against B1 is two levels
    expect(
      (await run(mixed, { text: "English (C1) and Italian (C1)" })).blockers,
    ).toEqual(["Requires Italian C1; you have B1"])
  })

  it("a nice-to-have language never gates, however big the gap", async () => {
    for (const text of ["German", "Italian mother tongue", "Fluent German"]) {
      const out = await run(english("Full professional proficiency"), {
        text,
        must: false,
      })
      expect([text, out.blockers, out.score]).toEqual([text, [], 5])
    }
  })

  it("a 'plus' tail on the language line never gates", async () => {
    for (const text of [
      "German is a plus",
      "Italian mother tongue is a plus",
    ]) {
      const out = await run(english("Full professional proficiency"), { text })
      expect([text, out.blockers]).toEqual([text, []])
      expect(out.requirements[4]).toMatchObject({ must: false })
    }
  })

  it("'Fluent English, German is a plus' judges the English and drops the German", async () => {
    const ok = await run(english("Full professional proficiency"), {
      text: "Fluent English, German is a plus",
    })
    expect(ok.blockers).toEqual([])
    expect(ok.requirements[4]).toMatchObject({ covered: true, must: true })
    // English at B2 is a one-level gap: not covered, but still no gate
    const b2 = await run(english("Professional working proficiency"), {
      text: "Fluent English, German is a plus",
    })
    expect(b2.blockers).toEqual([])
    expect(b2.requirements[4]).toMatchObject({ covered: false, must: true })
    expect(b2.requirements[4].languageGaps?.map((g) => g.language)).toEqual([
      "English",
    ])
  })

  it("'English C1; Italian is a plus' does not gate on the Italian", async () => {
    const out = await run(english("Full professional proficiency"), {
      text: "English C1; Italian is a plus",
    })
    expect(out.blockers).toEqual([])
    expect(out.requirements[4]).toMatchObject({ covered: true })
  })

  it("lists every unmet language on the requirement, with whether it gates", () => {
    const m = matchRequirement(
      { text: "English (C1) and Italian (C1)", must: true, kind: "language" },
      english("Professional working proficiency"),
      NOW,
    )
    expect(m.languageGaps).toEqual([
      { language: "English", asked: "C1", have: "B2", gate: false },
      { language: "Italian", asked: "C1", have: "A2", gate: true },
    ])
  })

  it("computeScore gates only on a gap marked as gating", () => {
    const base = {
      text: "x",
      must: true,
      kind: "language" as const,
      covered: false,
      bulletId: null,
      evidence: null,
    }
    const calc = (gate: boolean) =>
      computeScore({
        matched: [
          { ...base, covered: true, kind: "skill" as const },
          {
            ...base,
            languageGaps: [
              { language: "English", asked: "C1", have: "B2", gate },
            ],
          },
        ],
        requiredYears: null,
        experienceYears: 2,
        signals: [],
      })
    expect(calc(false)).toEqual({ score: 3, blockers: [] })
    expect(calc(true)).toEqual({
      score: 2.9,
      blockers: ["Requires English C1; you have B2"],
    })
  })
})

describe("a profile with no languages: language requirements are not judged (N)", () => {
  const NOTE = "Add your languages to judge language requirements"

  it.each([[[]], [undefined]])(
    "leaves a must-have language out of the basis, with no blocker and no cap (languages: %j)",
    async (languages) => {
      const out = await run(withLanguages(languages as never), {
        text: "Fluent English",
      })
      expect(out.blockers).toEqual([])
      expect(out.score).toBe(5) // the four skills are all covered; the language is left out
      expect(out.requirements[4]).toMatchObject({
        kind: "language",
        covered: false,
        judged: false,
        note: NOTE,
      })
    },
  )

  it("does not gate for a language the profile would have lacked either", async () => {
    const out = await run(withLanguages([]), { text: "Italian mother tongue" })
    expect(out.blockers).toEqual([])
    expect(out.score).toBe(5)
  })

  it("judges again as soon as the profile lists one language", async () => {
    const out = await run(
      withLanguages([
        { name: "English", proficiency: "Full professional proficiency" },
      ]),
      { text: "Fluent English" },
    )
    expect(out.requirements[4]).toMatchObject({ covered: true })
    expect(out.requirements[4].judged).not.toBe(false)
    expect(out.requirements[4].note).toBeUndefined()
  })

  it("scores 1.0 with a blocker when nothing could be judged", () => {
    expect(
      computeScore({
        matched: [
          {
            text: "Fluent English",
            must: true,
            kind: "language",
            covered: false,
            judged: false,
            bulletId: null,
            evidence: null,
          },
        ],
        requiredYears: null,
        experienceYears: 2,
        signals: [],
      }),
    ).toEqual({ score: 1, blockers: ["No requirements could be judged"] })
  })
})

describe('an "or" language line gates only when every alternative gates', () => {
  const profileOf = (
    languages: { name: string; proficiency: string | null }[],
  ) => withLanguages(languages)

  it("Fluent English or German: English B2 and German unlisted does not gate", async () => {
    const out = await run(
      profileOf([
        { name: "English", proficiency: "Professional working proficiency" },
      ]),
      { text: "Fluent English or German" },
    )
    expect(out.blockers).toEqual([])
    expect(out.requirements[4].covered).toBe(false)
    // not covered, so it costs its share, but no cap
    expect(out.score).toBe(4.3)
    expect(
      out.requirements[4].languageGaps?.every((g) => g.gate === false),
    ).toBe(true)
  })

  it("Fluent English or German: English A2 and German unlisted gates on both", async () => {
    const out = await run(
      profileOf([{ name: "English", proficiency: "Elementary proficiency" }]),
      { text: "Fluent English or German" },
    )
    expect(out.blockers).toEqual([
      "Requires English C1; you have A2",
      "Requires German C1; you have none",
    ])
    expect(out.score).toBe(2.9)
  })

  it("English or Italian C1: English C1 and Italian A2 is covered", async () => {
    const out = await run(
      profileOf([
        { name: "English", proficiency: "Full professional proficiency" },
        { name: "Italian", proficiency: "Elementary proficiency" },
      ]),
      { text: "English or Italian C1" },
    )
    expect(out.blockers).toEqual([])
    expect(out.requirements[4].covered).toBe(true)
    expect(out.score).toBe(5)
  })

  it("an alternative one level away stops the gate even when the other is a full gap", async () => {
    const out = await run(
      profileOf([
        { name: "English", proficiency: "Professional working proficiency" },
        { name: "Italian", proficiency: "Elementary proficiency" },
      ]),
      { text: "English (C1) or Italian (C1)" },
    )
    // English is one level short (B2 against C1), Italian is three
    expect(out.blockers).toEqual([])
    expect(out.requirements[4].covered).toBe(false)
  })

  it("lists each unmet alternative with its own level, none of them gating, when one is close", () => {
    const m = matchRequirement(
      { text: "English (C1) or Italian (C1)", must: true, kind: "language" },
      profileOf([
        { name: "English", proficiency: "Professional working proficiency" },
        { name: "Italian", proficiency: "Elementary proficiency" },
      ]),
      NOW,
    )
    expect(m.languageGaps).toEqual([
      { language: "English", asked: "C1", have: "B2", gate: false },
      { language: "Italian", asked: "C1", have: "A2", gate: false },
    ])
  })

  it("an unlisted alternative gates only if every alternative gates", async () => {
    // Italian unlisted, English listed at C1 but the line asks nothing of it
    const out = await run(
      profileOf([
        { name: "English", proficiency: "Full professional proficiency" },
      ]),
      { text: "Italian or German" },
    )
    expect(out.blockers).toEqual([
      "Requires Italian; you have none",
      "Requires German; you have none",
    ])
    expect(out.score).toBe(2.9)
  })

  it('"and" lines are unchanged: every language must be met, and each gap gates on its own', async () => {
    const mixed = profileOf([
      { name: "English", proficiency: "Professional working proficiency" },
      { name: "Italian", proficiency: "Elementary proficiency" },
    ])
    // English one level short does not gate, Italian three levels short does
    const out = await run(mixed, { text: "English (C1) and Italian (C1)" })
    expect(out.blockers).toEqual(["Requires Italian C1; you have A2"])
    expect(out.score).toBe(2.9)
    // one level short on every language: no gate
    const close = await run(
      profileOf([
        { name: "English", proficiency: "Professional working proficiency" },
        { name: "Italian", proficiency: "Professional working proficiency" },
      ]),
      { text: "English (C1) and Italian (C1)" },
    )
    expect(close.blockers).toEqual([])
  })
})
