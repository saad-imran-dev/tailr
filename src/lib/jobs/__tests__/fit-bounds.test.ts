import { describe, expect, it, vi } from "vitest"
import type { completeJson } from "../../llm"
import { NOW, profile } from "../__fixtures__/fit-postings"
import { matchRequirement, scoreJob } from "../fit"

type Llm = typeof completeJson
const fakeLlm = (requirements: unknown[]) =>
  vi.fn(async () => ({ requirements, summary: "s" })) as unknown as Llm
const posting = { title: "T", company: "C", description: "D" }
const run = (requirements: unknown[]) =>
  scoreJob(posting, profile, [], NOW, fakeLlm(requirements))

const skill = (text: string, over: Record<string, unknown> = {}) => ({
  text,
  must: true,
  kind: "skill",
  core: false,
  ...over,
})

describe("core is honoured for the first three skill must-haves only (L1)", () => {
  const unknown = ["Rust", "Elixir", "Zig", "Haskell", "Erlang", "Clojure"]

  it("gates only the first three of six core flags", async () => {
    const out = await run(unknown.map((t) => skill(t, { core: true })))
    expect(out.coreCount).toBe(3)
    expect(out.blockers).toEqual(["Missing core stack: Rust; Elixir; Zig"])
    expect(out.requirements.map((r) => r.core)).toEqual([
      true,
      true,
      true,
      false,
      false,
      false,
    ])
  })

  it("is not capped by a miss among the flags after the first three", async () => {
    const out = await run([
      skill("TypeScript", { core: true }),
      skill("Node.js", { core: true }),
      skill("PostgreSQL", { core: true }),
      skill("Rust", { core: true }),
      skill("Elixir", { core: true }),
      skill("Zig", { core: true }),
    ])
    expect(out.coreCount).toBe(3)
    expect(out.blockers).toEqual([])
    // 3 core covered (6 of 9 weight): 1 + 4 * 6/9, no cap
    expect(out.score).toBe(3.7)
  })

  it("counts in the order the model returned them", async () => {
    const out = await run([
      skill("Rust"),
      skill("Elixir", { core: true }),
      skill("Zig", { core: true }),
      skill("Haskell", { core: true }),
      skill("Erlang", { core: true }),
    ])
    expect(out.blockers).toEqual(["Missing core stack: Elixir; Zig; Haskell"])
  })

  it("ignores a core flag on education, years, language, soft, other and nice-to-have lines", async () => {
    const out = await run([
      skill("TypeScript"),
      {
        text: "PhD in Computer Science",
        must: true,
        kind: "education",
        core: true,
      },
      {
        text: "10+ years of experience",
        must: true,
        kind: "years",
        core: true,
      },
      { text: "Fluent German", must: true, kind: "language", core: true },
      { text: "Team player", must: true, kind: "soft", core: true },
      { text: "On-call rotation", must: true, kind: "other", core: true },
      skill("Rust", { must: false, core: true }),
    ])
    expect(out.coreCount).toBe(0)
    expect(out.blockers.some((b) => b.startsWith("Missing core stack"))).toBe(
      false,
    )
    // the other flags used up nothing: a later skill line still counts
    const after = await run([
      { text: "Team player", must: true, kind: "soft", core: true },
      skill("Rust", { core: true }),
    ])
    expect(after.coreCount).toBe(1)
  })

  it("reports zero when the model flags nothing", async () => {
    expect((await run([skill("TypeScript")])).coreCount).toBe(0)
  })
})

describe("a kind is honoured only when the text supports it (L2)", () => {
  // Without the check these would be dropped from the basis and lift the score.
  const kindOf = async (text: string, kind: string) =>
    (await run([skill("TypeScript"), { text, must: true, kind, core: false }]))
      .requirements[1]

  it("a hard requirement labelled years without a number is judged as a skill", async () => {
    const r = await kindOf("Experience with Kubernetes", "years")
    expect(r.kind).toBe("skill")
    expect(r.covered).toBe(false)
    const out = await run([
      skill("TypeScript"),
      { text: "Experience with Kubernetes", must: true, kind: "years" },
    ])
    expect(out.score).toBe(3) // one of two covered, not 5.0
  })

  it("a requirement labelled education without a degree word is judged as a skill", async () => {
    const r = await kindOf("Experience with Kubernetes", "education")
    expect(r.kind).toBe("skill")
    expect(r.covered).toBe(false)
  })

  it("a requirement labelled language without a language name is judged as a skill", async () => {
    const r = await kindOf("Experience with Kubernetes", "language")
    expect(r.kind).toBe("skill")
    expect(r.covered).toBe(false)
  })

  it("a requirement labelled soft that contains a technology word is judged as a skill", async () => {
    for (const text of [
      "Experience with Kubernetes",
      "Strong Docker skills",
      "Comfortable with gRPC",
      "Python and a team spirit",
    ]) {
      expect([text, (await kindOf(text, "soft")).kind]).toEqual([text, "skill"])
    }
  })

  it("cannot inflate the score: mislabelled hard requirements still count", async () => {
    const hard = ["Kubernetes", "Terraform", "Rust", "Elixir"]
    const out = await run([
      skill("TypeScript"),
      ...hard.map((text, i) => ({
        text: `Experience with ${text}`,
        must: true,
        kind: ["years", "soft", "education", "language"][i],
      })),
    ])
    expect(out.score).toBe(1.8) // 1 of 5 covered, not 5.0
  })

  it("keeps a label the text supports", async () => {
    const out = await run([
      skill("TypeScript"),
      {
        text: "At least 2 years of experience",
        must: true,
        kind: "years",
      },
      {
        text: "Bachelor's degree in CS",
        must: true,
        kind: "education",
      },
      { text: "Fluent English", must: true, kind: "language" },
      {
        text: "Strong communication skills in English",
        must: true,
        kind: "soft",
      },
      { text: "Team player", must: true, kind: "soft" },
    ])
    expect(out.requirements.map((r) => r.kind)).toEqual([
      "skill",
      "years",
      "education",
      "language",
      "soft",
      "soft",
    ])
  })

  it("keeps skill and other as they are, and a missing kind a skill", async () => {
    const out = await run([
      { text: "Work permit", must: true, kind: "other" },
      { text: "TypeScript", must: true },
    ])
    expect(out.requirements.map((r) => r.kind)).toEqual(["other", "skill"])
  })

  it("does not let a skill the profile spells like a common word make a soft line technical", async () => {
    const out = await run([
      skill("TypeScript"),
      { text: "Make decisions under pressure", must: true, kind: "soft" },
    ])
    expect(out.requirements[1].kind).toBe("soft")
  })
})

describe("a years requirement with no readable number is not judged (H-m6)", () => {
  const years = (text: string) =>
    matchRequirement({ text, must: true, kind: "years" }, profile, NOW)

  it("is shown as not judged, not as a tick", () => {
    expect(years("Senior-level experience")).toMatchObject({
      covered: false,
      judged: false,
    })
  })

  it("is judged when the number can be read", () => {
    expect(years("2+ years of experience")).toMatchObject({
      covered: true,
      judged: true,
    })
    expect(years("9+ years of experience")).toMatchObject({
      covered: false,
      judged: true,
    })
  })
})
