import { beforeEach, describe, expect, it, vi } from "vitest"
import { z } from "zod"

const { create, ctor } = vi.hoisted(() => ({
  create: vi.fn(),
  ctor: vi.fn(),
}))
vi.mock("@anthropic-ai/sdk", () => ({
  // Uses `this` so Biome keeps it a (constructable) function, not an arrow.
  default: vi.fn(function (this: { messages: unknown }, opts: unknown) {
    ctor(opts)
    this.messages = { create }
  }),
}))

import { completeJson } from "../index"

const schema = z.object({ answer: z.number() })
const req = { system: "sys", user: "usr", schema }

function reply(text: string) {
  create.mockResolvedValue({ content: [{ type: "text", text }] })
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.stubEnv("ANTHROPIC_API_KEY", "test-key")
})

describe("completeJson", () => {
  it("throws mentioning ANTHROPIC_API_KEY when the key is unset", async () => {
    vi.stubEnv("ANTHROPIC_API_KEY", "")
    await expect(completeJson(req)).rejects.toThrow(/ANTHROPIC_API_KEY/)
    expect(create).not.toHaveBeenCalled()
  })

  it("calls the SDK with the default model and max_tokens 6000", async () => {
    reply('{"answer": 42}')
    expect(await completeJson(req)).toEqual({ answer: 42 })
    expect(ctor).toHaveBeenCalledWith({
      apiKey: "test-key",
      maxRetries: 2,
      timeout: 60_000,
    })
    expect(create).toHaveBeenCalledWith({
      model: "claude-sonnet-5-5",
      max_tokens: 6000,
      system: "sys",
      messages: [{ role: "user", content: "usr" }],
    })
  })

  it("uses a model override", async () => {
    reply('{"answer": 1}')
    await completeJson({ ...req, model: "claude-haiku-5-5" })
    expect(create.mock.calls[0][0].model).toBe("claude-haiku-5-5")
  })

  it("strips code fences", async () => {
    reply('```json\n{"answer": 7}\n```')
    expect(await completeJson(req)).toEqual({ answer: 7 })
    reply('```\n{"answer": 8}\n```')
    expect(await completeJson(req)).toEqual({ answer: 8 })
  })

  it("joins multiple text blocks and ignores non-text blocks", async () => {
    create.mockResolvedValue({
      content: [
        { type: "thinking", thinking: "hmm" },
        { type: "text", text: '{"answer":' },
        { type: "text", text: " 3}" },
      ],
    })
    expect(await completeJson(req)).toEqual({ answer: 3 })
  })

  it("throws a JSON error for output that is not JSON", async () => {
    reply("Sure! Here is the answer: 42")
    await expect(completeJson(req)).rejects.toThrow(/JSON/)
  })

  it("throws a schema error for JSON of the wrong shape", async () => {
    reply('{"answer": "forty-two"}')
    await expect(completeJson(req)).rejects.toThrow(/schema/i)
  })

  it("does not echo the raw model output in its errors", async () => {
    reply("secret-client-name is not json")
    const err = await completeJson(req).catch((e) => e)
    expect(String(err.message)).not.toContain("secret-client-name")
  })
})
