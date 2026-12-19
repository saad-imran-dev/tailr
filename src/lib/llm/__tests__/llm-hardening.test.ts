import { beforeEach, describe, expect, it, vi } from "vitest"
import { z } from "zod"

const { create, ctor } = vi.hoisted(() => ({
  create: vi.fn(),
  ctor: vi.fn(),
}))
vi.mock("@anthropic-ai/sdk", () => ({
  default: vi.fn(function (this: { messages: unknown }, opts: unknown) {
    ctor(opts)
    this.messages = { create }
  }),
}))

import { completeJson } from "../index"

const schema = z.object({ answer: z.number() })
const req = { system: "sys-prompt-text", user: "user-prompt-text", schema }

const reply = (text: string, stop_reason = "end_turn") =>
  create.mockResolvedValue({ content: [{ type: "text", text }], stop_reason })

const message = async (p: Promise<unknown>) => {
  try {
    await p
  } catch (e) {
    return (e as Error).message
  }
  throw new Error("did not reject")
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.stubEnv("ANTHROPIC_API_KEY", "sk-test-key-123")
})

describe("completeJson extraction", () => {
  it("reads JSON after a preface", async () => {
    reply('Sure, here is the answer:\n{"answer": 1}')
    expect(await completeJson(req)).toEqual({ answer: 1 })
  })

  it("reads JSON followed by trailing text", async () => {
    reply('{"answer": 2}\n\nLet me know if you need anything else {ok}.')
    expect(await completeJson(req)).toEqual({ answer: 2 })
  })

  it("skips a brace pair in the preface that is not JSON", async () => {
    reply('Using the {format} you asked for: {"answer": 3} done')
    expect(await completeJson(req)).toEqual({ answer: 3 })
  })

  it("reads an array when the schema wants one", async () => {
    reply("Result: [1, 2, 3] as requested")
    expect(await completeJson({ ...req, schema: z.array(z.number()) })).toEqual(
      [1, 2, 3],
    )
  })

  it("is not fooled by braces inside strings", async () => {
    reply('Here: {"answer": 4, "note": "a } brace"} bye')
    expect(
      await completeJson({
        ...req,
        schema: z.object({ answer: z.number(), note: z.string() }),
      }),
    ).toEqual({ answer: 4, note: "a } brace" })
  })

  it("takes the first fenced block that passes the schema", async () => {
    reply(
      'First try:\n```json\n{"answer": "wrong type"}\n```\nBetter:\n```json\n{"answer": 5}\n```',
    )
    expect(await completeJson(req)).toEqual({ answer: 5 })
  })

  it("skips a fenced block that is not JSON", async () => {
    reply('```\nnot json at all\n```\n```json\n{"answer": 6}\n```')
    expect(await completeJson(req)).toEqual({ answer: 6 })
  })
})

describe("completeJson stop reasons and errors", () => {
  it("throws a fixed message on max_tokens, without the output", async () => {
    reply('{"answer": 1, "secret": "OUTPUT-TEXT"', "max_tokens")
    const m = await message(completeJson(req))
    expect(m).toBe("Model output was cut off")
    expect(m).not.toContain("OUTPUT-TEXT")
  })

  it("throws a fixed message on refusal, without the output", async () => {
    reply("I cannot help with OUTPUT-TEXT", "refusal")
    const m = await message(completeJson(req))
    expect(m).toBe("Model declined to answer")
    expect(m).not.toContain("OUTPUT-TEXT")
  })

  it("names only the paths on a schema mismatch", async () => {
    reply('{"answer": "OUTPUT-TEXT"}')
    const m = await message(completeJson(req))
    expect(m).toBe("Model output failed schema validation at: answer")
  })

  it("says the output was not JSON without quoting it", async () => {
    reply("OUTPUT-TEXT without any json")
    const m = await message(completeJson(req))
    expect(m).toBe("Model output was not valid JSON")
  })

  it("never puts the prompt, the output or the key in an error", async () => {
    for (const [text, stop] of [
      ["OUTPUT-TEXT", "end_turn"],
      ['{"answer":"OUTPUT-TEXT"}', "end_turn"],
      ["OUTPUT-TEXT", "max_tokens"],
      ["OUTPUT-TEXT", "refusal"],
    ]) {
      reply(text, stop)
      const m = await message(completeJson(req))
      for (const secret of [
        "OUTPUT-TEXT",
        "sk-test-key-123",
        "sys-prompt-text",
        "user-prompt-text",
      ]) {
        expect(m).not.toContain(secret)
      }
    }
  })

  it("throws mentioning ANTHROPIC_API_KEY when the key is unset, without calling the SDK", async () => {
    vi.stubEnv("ANTHROPIC_API_KEY", "")
    await expect(completeJson(req)).rejects.toThrow(/ANTHROPIC_API_KEY/)
    expect(ctor).not.toHaveBeenCalled()
    expect(create).not.toHaveBeenCalled()
  })
})

describe("completeJson request options", () => {
  it("defaults to 2000 tokens, a 60 s timeout and 2 retries", async () => {
    reply('{"answer": 1}')
    await completeJson(req)
    expect(create.mock.calls[0][0].max_tokens).toBe(2000)
    expect(ctor).toHaveBeenCalledWith({
      apiKey: "sk-test-key-123",
      maxRetries: 2,
      timeout: 60_000,
    })
  })

  it("passes maxTokens and timeoutMs through", async () => {
    reply('{"answer": 1}')
    await completeJson({ ...req, maxTokens: 500, timeoutMs: 5_000 })
    expect(create.mock.calls[0][0].max_tokens).toBe(500)
    expect(ctor).toHaveBeenCalledWith({
      apiKey: "sk-test-key-123",
      maxRetries: 2,
      timeout: 5_000,
    })
  })

  it("rejects when the SDK itself times out, with the SDK's message only", async () => {
    create.mockRejectedValue(new Error("Request timed out."))
    await expect(completeJson(req)).rejects.toThrow("Request timed out.")
  })
})
