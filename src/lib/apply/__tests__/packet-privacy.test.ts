import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

// B-1: the packet writers quote the candidate's bullets, typed metrics and the
// variant summary to the model. They must go through the sanitizer and the
// blocklist first. Here the REAL writers and prompt builders run against a
// recording fake model, and every prompt that reaches it is searched.
const { prismaMock, model } = vi.hoisted(() => {
  const m = () => ({
    findUnique: vi.fn(),
    findMany: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
    delete: vi.fn(),
  })
  return {
    prismaMock: {
      application: m(),
      jobPosting: m(),
      cvVariant: m(),
      searchProfile: m(),
      $queryRaw: vi.fn(async () => [{ n: 1n }]),
    },
    // What the fake model says, by writer; and every prompt it was sent.
    model: {
      prompts: [] as { system: string; user: string }[],
      answers: {} as Record<string, (n: number) => unknown>,
    },
  }
})
vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }))
vi.mock("../../llm", () => ({
  completeJson: vi.fn(async (req: { system: string; user: string }) => {
    model.prompts.push({ system: req.system, user: req.user })
    const kind = req.system.includes("summary paragraph")
      ? "summary"
      : req.system.includes("cover letter")
        ? "letter"
        : "motivation"
    const n = model.prompts.filter((p) => p.system === req.system).length
    return model.answers[kind](n)
  }),
}))

import type { ProfileSnapshot } from "../../types"
import { prepareApplication } from "../packet"

const NOW = new Date("2026-12-16T00:00:00Z")
const SECRET = "AKIAIOSFODNN7EXAMPLE"
const CLIENT = "Acme Insurance"
const config = (names: string[] = [CLIENT]) => ({
  blockedClientNames: names,
  orgCompanies: {},
  currentCompany: null,
  githubAccounts: [],
})

const snapshot: ProfileSnapshot = {
  profile: {
    name: "Sara Bianchi",
    email: "sara@personal.example",
    phone: null,
    location: "Padova, Italy",
    summary: `Backend engineer who built platforms for ${CLIENT}.`,
    githubUrl: null,
    linkedinUrl: null,
    portfolioUrl: null,
  },
  skills: [
    {
      id: "s1",
      name: "TypeScript",
      category: "Languages",
      proficiency: 5,
      yearsExperience: 3,
      notes: `used at ${CLIENT}`,
    },
  ],
  experiences: [
    {
      id: "e1",
      company: "Aperture",
      role: "Engineer",
      location: "Remote",
      startDate: "2025-01-07",
      endDate: null,
      bullets: [
        {
          id: "b1",
          text: `Built pricing APIs in TypeScript for ${CLIENT} (key ${SECRET})`,
          skills: [],
          metric: `cut ${CLIENT} claim time by 40%`,
        },
      ],
    },
  ],
  projects: [],
  education: [],
}

const job = {
  id: "job1",
  company: "Acme",
  title: "Backend Engineer",
  description: "Acme builds payment tools. You will write TypeScript services.",
  url: "https://acme.example/jobs/1",
  searchProfileId: null,
  score: {
    score: 4.2,
    requirements: [
      {
        text: "TypeScript",
        must: true,
        covered: true,
        bulletId: "b1",
        evidence: `Built pricing APIs in TypeScript for ${CLIENT} (key ${SECRET})`,
      },
    ],
  },
}

const words = (n: number) =>
  Array.from({ length: n }, (_, i) => `word${i}`).join(" ")
const LETTER = `Dear Hiring Team at Acme,\n\nI am applying for the Backend Engineer role. ${words(150)}\n\nKind regards,\nSara Bianchi`

let root: string
let applied: Record<string, unknown>
beforeEach(async () => {
  vi.clearAllMocks()
  model.prompts.length = 0
  root = await mkdtemp(path.join(tmpdir(), "tailr-privacy-"))
  prismaMock.application.findUnique.mockResolvedValue(null)
  prismaMock.jobPosting.findUnique.mockResolvedValue(job)
  prismaMock.searchProfile.findUnique.mockResolvedValue(null)
  prismaMock.cvVariant.findMany.mockResolvedValue([
    {
      id: "v1",
      name: "v1",
      summary: `Engineer on ${CLIENT} platforms.`,
      skillOrder: [],
      experienceBulletIds: ["b1"],
      projectIds: [],
    },
  ])
  prismaMock.cvVariant.findUnique.mockResolvedValue(null)
  let created: Record<string, unknown> = {}
  prismaMock.application.create.mockImplementation(
    async ({ data }: { data: Record<string, unknown> }) => {
      created = { ...data, status: "prepared", warnings: [] }
      return created
    },
  )
  prismaMock.application.update.mockImplementation(
    async ({ data }: { data: Record<string, unknown> }) => {
      applied = { ...created, ...data }
      return applied
    },
  )
})
afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

const run = (over: Record<string, unknown> = {}) =>
  prepareApplication("job1", {}, {
    snapshot: async () => snapshot,
    ingestConfig: () => config(),
    pdf: vi.fn(async () => undefined),
    env: { APPLICATION_MAILBOX: "sara@x.com" },
    outRoot: root,
    now: () => NOW,
    ...over,
  } as never)

const everything = () =>
  model.prompts.map((p) => `${p.system}\n${p.user}`).join("\n=====\n")

describe("B-1: the packet writers send only sanitized profile text", () => {
  it("on every path (summary, its retry, letter, its retry, motivation) no prompt holds the client name or the secret", async () => {
    // The first answers fail the checks, so the retry prompts are built too.
    model.answers.summary = (n) => ({
      text:
        n === 1
          ? "One short sentence."
          : "Backend engineer. Writes TypeScript services.",
    })
    model.answers.letter = (n) => ({ text: n === 1 ? "Too short." : LETTER })
    model.answers.motivation = () => ({
      text: "Acme builds payment tools. That fits the work.",
    })
    await run()
    // summary x2, letter x2, motivation x1.
    expect(model.prompts.length).toBe(5)
    const all = everything().toLowerCase()
    expect(all).not.toContain(CLIENT.toLowerCase())
    expect(all).not.toContain("acme insurance")
    expect(all).not.toContain(SECRET.toLowerCase())
    // The evidence and the recorded result are still there, as placeholders.
    expect(all).toContain("insurance carrier client")
    expect(all).toContain("40%")
    // The posting's own company is public data and stays.
    expect(all).toContain("acme")
  })

  it("the grounding check works against the sanitized evidence: a text built from it is accepted", async () => {
    model.answers.summary = () => ({
      text: "Backend engineer. Built pricing APIs in TypeScript and cut claim time by 40%.",
    })
    model.answers.letter = () => ({ text: LETTER })
    model.answers.motivation = () => ({ text: null })
    const app = await run()
    expect(app.summaryText).toBe(
      "Backend engineer. Built pricing APIs in TypeScript and cut claim time by 40%.",
    )
    expect(
      model.prompts.filter((p) => p.system.includes("summary paragraph")),
    ).toHaveLength(1)
  })

  it("a summary fallback is the owner's own text, not the sanitized copy", async () => {
    model.answers.summary = () => ({ text: "No." })
    model.answers.letter = () => ({ text: LETTER })
    model.answers.motivation = () => ({ text: null })
    const app = await run()
    expect(app.summaryText).toBe(`Engineer on ${CLIENT} platforms.`)
    expect(app.warnings as string[]).toContain(
      "Summary used the variant fallback",
    )
  })

  it("no ingest.config.json: the model is not called, the summary falls back, there is no letter, and the warning is coded", async () => {
    model.answers.summary = () => ({ text: "never used" })
    model.answers.letter = () => ({ text: "never used" })
    model.answers.motivation = () => ({ text: "never used" })
    const app = await run({
      ingestConfig: () => {
        throw new Error("ingest.config.json not found")
      },
    })
    expect(model.prompts).toHaveLength(0)
    expect(app.summaryText).toBe(`Engineer on ${CLIENT} platforms.`)
    expect(app.coverLetterText).toBe("")
    expect(app.warnings as string[]).toContain("ingest_config_missing")
  })

  it("a blocked name in a generated text is flagged, and the text is still shown", async () => {
    model.answers.summary = () => ({
      text: "Backend engineer. Writes TypeScript services.",
    })
    model.answers.letter = () => ({
      text: LETTER.replace(
        "Dear Hiring Team at Acme",
        `Dear Hiring Team at Acme, after ${CLIENT}`,
      ),
    })
    model.answers.motivation = () => ({ text: null })
    const app = await run()
    expect(app.warnings as string[]).toContain("blocked_name_in_output")
    expect(String(app.coverLetterText)).toContain(CLIENT)
  })

  it("a letter that copies a redaction placeholder is dropped, with a coded warning", async () => {
    model.answers.summary = () => ({
      text: "Backend engineer. Writes TypeScript services.",
    })
    model.answers.letter = () => ({
      text: LETTER.replace("word3 ", "[redacted] "),
    })
    model.answers.motivation = () => ({ text: null })
    const app = await run()
    expect(app.coverLetterText).toBe("")
    expect(app.warnings as string[]).toContain("placeholder_in_output")
  })

  it("an empty blocklist that is written down ([]) is a decision: the model is called, secrets are still masked", async () => {
    model.answers.summary = () => ({
      text: "Backend engineer. Writes TypeScript services.",
    })
    model.answers.letter = () => ({ text: LETTER })
    model.answers.motivation = () => ({ text: null })
    await run({ ingestConfig: () => config([]) })
    expect(model.prompts.length).toBeGreaterThan(0)
    expect(everything()).not.toContain(SECRET)
  })
})
