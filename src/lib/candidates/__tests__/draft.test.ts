import { beforeEach, describe, expect, it, vi } from "vitest"

const { create } = vi.hoisted(() => ({ create: vi.fn() }))
vi.mock("@anthropic-ai/sdk", () => ({
  default: vi.fn(function (this: { messages: unknown }) {
    this.messages = { create }
  }),
}))

import type { IngestConfig } from "../../ingest-config"
import type { completeJson } from "../../llm"
import { type ThemeInput, draftCandidates } from "../draft"

const cfg: IngestConfig = {
  blockedClientNames: ["Acme Corp"],
  orgCompanies: {},
  currentCompany: null,
  githubAccounts: [],
}

const ref = (n: number) => ({ type: "pr" as const, ref: `PR-${n}` })

function input(overrides: Partial<ThemeInput> = {}): ThemeInput {
  return {
    theme: "Payments",
    items: [
      { title: "Add retries", body: "Cut errors", ref: ref(1) },
      { title: "Add metrics", ref: ref(2) },
    ],
    stats: { prs: 2 },
    suggestedTarget: null,
    ...overrides,
  }
}

type Llm = typeof completeJson
function fakeLlm(bullets: unknown[]) {
  return vi.fn(async () => ({ bullets })) as unknown as Llm &
    ReturnType<typeof vi.fn>
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.stubEnv("ANTHROPIC_API_KEY", "test-key")
})

describe("draftCandidates prompt", () => {
  it("replaces blocked client names before the prompt is built", async () => {
    const llm = fakeLlm([{ text: "Did a thing", skills: [], itemIndexes: [0] }])
    await draftCandidates(
      input({
        theme: "Acme Corp payments",
        items: [
          { title: "Fix Acme Corp bug", body: "for acme corp", ref: ref(1) },
        ],
        stats: { client: "Acme Corp" },
      }),
      cfg,
      llm,
    )
    const user: string = llm.mock.calls[0][0].user
    const system: string = llm.mock.calls[0][0].system
    expect(user).toContain("an insurance carrier client")
    expect(user.toLowerCase()).not.toContain("acme")
    expect(system.toLowerCase()).not.toContain("acme")
  })

  it("keeps token-like strings out of the prompt", async () => {
    const llm = fakeLlm([{ text: "x", skills: [], itemIndexes: [0] }])
    await draftCandidates(
      input({
        items: [
          {
            title: "Rotate keys",
            body: "found ghp_abcdefghijklmnopqrstuvwxyz0123 and AKIAIOSFODNN7EXAMPLE",
            ref: ref(1),
          },
        ],
      }),
      cfg,
      llm,
    )
    const user: string = llm.mock.calls[0][0].user
    expect(user).not.toContain("ghp_abcdefghijklmnopqrstuvwxyz0123")
    expect(user).not.toContain("AKIAIOSFODNN7EXAMPLE")
    expect(user).toContain("[redacted]")
  })

  it("sends at most 40 items, highest estimate first, and does not send refs", async () => {
    const items = Array.from({ length: 50 }, (_, i) => ({
      title: `item-${i}`,
      estimate: i,
      ref: ref(i),
    }))
    const llm = fakeLlm([{ text: "x", skills: [], itemIndexes: [0] }])
    await draftCandidates(input({ items }), cfg, llm)
    const user: string = llm.mock.calls[0][0].user
    expect(user).toContain("item-49")
    expect(user).toContain("item-10")
    expect(user).not.toContain("item-9")
    expect(user).not.toContain("item-0")
    expect(user).not.toContain("PR-49")
  })

  it("forbids numbers that are not in the items or stats", async () => {
    const llm = fakeLlm([{ text: "x", skills: [], itemIndexes: [0] }])
    await draftCandidates(input(), cfg, llm)
    expect(llm.mock.calls[0][0].system).toMatch(/number/i)
  })
})

describe("draftCandidates output", () => {
  it("sanitizes output text and flags redacted", async () => {
    const llm = fakeLlm([
      {
        text: "Built X for Acme Corp",
        skills: ["TypeScript", "Acme Corp"],
        itemIndexes: [0],
      },
    ])
    const [c] = await draftCandidates(input(), cfg, llm)
    expect(c.text).toBe("Built X for an insurance carrier client")
    expect(c.skills).toEqual(["TypeScript", "an insurance carrier client"])
    expect(c.redacted).toBe(true)
  })

  it("flags redacted when only the input was redacted", async () => {
    const llm = fakeLlm([{ text: "Clean", skills: [], itemIndexes: [0] }])
    const [c] = await draftCandidates(
      input({ items: [{ title: "token=abc", ref: ref(1) }] }),
      cfg,
      llm,
    )
    expect(c.redacted).toBe(true)
  })

  it("is not redacted when nothing was replaced", async () => {
    const llm = fakeLlm([{ text: "Clean", skills: [], itemIndexes: [0] }])
    const [c] = await draftCandidates(input(), cfg, llm)
    expect(c.redacted).toBe(false)
  })

  it("keeps only refs for valid indexes", async () => {
    const llm = fakeLlm([
      { text: "Mixed", skills: [], itemIndexes: [0, 99, -1, 1.5] },
    ])
    const [c] = await draftCandidates(input(), cfg, llm)
    expect(c.sourceRefs).toEqual([ref(1)])
  })

  it("drops a bullet with only invalid indexes", async () => {
    const llm = fakeLlm([
      { text: "Ghost", skills: [], itemIndexes: [99] },
      { text: "Real", skills: [], itemIndexes: [1] },
    ])
    const out = await draftCandidates(input(), cfg, llm)
    expect(out.map((c) => c.text)).toEqual(["Real"])
  })

  it("de-duplicates repeated indexes", async () => {
    const llm = fakeLlm([{ text: "Dup", skills: [], itemIndexes: [1, 1, 0] }])
    const [c] = await draftCandidates(input(), cfg, llm)
    expect(c.sourceRefs).toEqual([ref(2), ref(1)])
  })

  it("maps indexes through the highest-estimate-first order sent to the model", async () => {
    const llm = fakeLlm([{ text: "Top", skills: [], itemIndexes: [0] }])
    const [c] = await draftCandidates(
      input({
        items: [
          { title: "low", estimate: 1, ref: ref(1) },
          { title: "high", estimate: 8, ref: ref(2) },
        ],
      }),
      cfg,
      llm,
    )
    expect(c.sourceRefs).toEqual([ref(2)])
  })

  it("gives the same id for the same theme and text, 12 hex chars", async () => {
    const make = () => fakeLlm([{ text: "Same", skills: [], itemIndexes: [0] }])
    const [a] = await draftCandidates(input(), cfg, make())
    const [b] = await draftCandidates(input(), cfg, make())
    expect(a.id).toBe(b.id)
    expect(a.id).toMatch(/^[0-9a-f]{12}$/)
    const [c] = await draftCandidates(input({ theme: "Other" }), cfg, make())
    expect(c.id).not.toBe(a.id)
  })

  it("passes through the suggested target and theme", async () => {
    const target = { kind: "project" as const, hint: "tailr" }
    const llm = fakeLlm([{ text: "x", skills: ["Go"], itemIndexes: [0] }])
    const [c] = await draftCandidates(
      input({ suggestedTarget: target }),
      cfg,
      llm,
    )
    expect(c.suggestedTarget).toEqual(target)
    expect(c.theme).toBe("Payments")
  })

  it("returns nothing for a theme with no items without calling the model", async () => {
    const llm = fakeLlm([])
    expect(await draftCandidates(input({ items: [] }), cfg, llm)).toEqual([])
    expect(llm).not.toHaveBeenCalled()
  })
})

describe("draftCandidates with the real wrapper", () => {
  it("rejects when the model output is not JSON", async () => {
    create.mockResolvedValue({ content: [{ type: "text", text: "not json" }] })
    await expect(draftCandidates(input(), cfg)).rejects.toThrow(/schema|JSON/i)
  })

  it("rejects when the output has the wrong shape (7 skills)", async () => {
    create.mockResolvedValue({
      content: [
        {
          type: "text",
          text: JSON.stringify({
            bullets: [
              { text: "x", skills: "abcdefg".split(""), itemIndexes: [0] },
            ],
          }),
        },
      ],
    })
    await expect(draftCandidates(input(), cfg)).rejects.toThrow(/schema|JSON/i)
  })

  it("works end to end with a faked SDK", async () => {
    create.mockResolvedValue({
      content: [
        {
          type: "text",
          text: '```json\n{"bullets":[{"text":"Cut errors","skills":["Go"],"itemIndexes":[0]}]}\n```',
        },
      ],
    })
    const [c] = await draftCandidates(input(), cfg)
    expect(c.text).toBe("Cut errors")
    expect(create.mock.calls[0][0].messages[0].content).toContain("Add retries")
  })
})
