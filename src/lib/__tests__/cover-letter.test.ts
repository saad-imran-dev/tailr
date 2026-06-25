import { beforeEach, describe, expect, it, vi } from "vitest"
import { sampleSnapshot } from "../../__fixtures__/profile"

const generateContent = vi.fn()

vi.mock("@google/genai", () => ({
  // Uses `this` so Biome keeps it a (constructable) function, not an arrow.
  GoogleGenAI: vi.fn(function (this: { models: unknown }) {
    this.models = { generateContent }
  }),
}))

import { generateCoverLetter } from "../cover-letter"

describe("generateCoverLetter", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    process.env.GEMINI_API_KEY = "test-key"
  })

  it("throws when GEMINI_API_KEY is not set", async () => {
    process.env.GEMINI_API_KEY = ""
    await expect(generateCoverLetter(sampleSnapshot, "job")).rejects.toThrow(
      "GEMINI_API_KEY is not set",
    )
    expect(generateContent).not.toHaveBeenCalled()
  })

  it("returns the trimmed letter text on success", async () => {
    generateContent.mockResolvedValue({ text: "  Dear hiring manager...  \n" })
    const result = await generateCoverLetter(sampleSnapshot, "job")
    expect(result).toBe("Dear hiring manager...")
  })

  it("passes the cover-letter system prompt and profile/job to Gemini", async () => {
    generateContent.mockResolvedValue({ text: "letter" })
    await generateCoverLetter(sampleSnapshot, "Senior TS role")
    const arg = generateContent.mock.calls[0][0]
    expect(arg.model).toBe("gemini-2.5-flash")
    expect(arg.config.systemInstruction).toContain("cover letter writer")
    expect(arg.contents).toContain("Senior TS role")
    expect(arg.contents).toContain("Ada Lovelace")
  })

  it("wraps Gemini API errors", async () => {
    generateContent.mockRejectedValue(new Error("boom"))
    await expect(generateCoverLetter(sampleSnapshot, "job")).rejects.toThrow(
      "Gemini API error: boom",
    )
  })

  it("throws when the response is empty after trimming", async () => {
    generateContent.mockResolvedValue({ text: "   " })
    await expect(generateCoverLetter(sampleSnapshot, "job")).rejects.toThrow(
      "Empty response from Gemini",
    )
  })

  it("throws when the response text is missing", async () => {
    generateContent.mockResolvedValue({})
    await expect(generateCoverLetter(sampleSnapshot, "job")).rejects.toThrow(
      "Empty response from Gemini",
    )
  })
})
