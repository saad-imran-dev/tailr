import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { sampleSnapshot, validTailoredCV } from "../../__fixtures__/profile"

const generateContent = vi.fn()

vi.mock("@google/genai", () => ({
  // Uses `this` so Biome keeps it a (constructable) function, not an arrow.
  GoogleGenAI: vi.fn(function (this: { models: unknown }) {
    this.models = { generateContent }
  }),
}))

import { GoogleGenAI } from "@google/genai"
import { tailorCV } from "../tailoring"

describe("tailorCV", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    process.env.GEMINI_API_KEY = "test-key"
  })

  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it("throws when GEMINI_API_KEY is not set", async () => {
    process.env.GEMINI_API_KEY = ""
    await expect(tailorCV(sampleSnapshot, "job")).rejects.toThrow(
      "GEMINI_API_KEY is not set",
    )
    expect(generateContent).not.toHaveBeenCalled()
  })

  it("returns parsed and validated data on success", async () => {
    generateContent.mockResolvedValue({ text: JSON.stringify(validTailoredCV) })
    const result = await tailorCV(sampleSnapshot, "Senior TS role")
    expect(result).toEqual(validTailoredCV)
  })

  it("passes the system prompt, JSON mime type, and profile/job in the prompt", async () => {
    generateContent.mockResolvedValue({ text: JSON.stringify(validTailoredCV) })
    await tailorCV(sampleSnapshot, "Senior TS role")

    expect(GoogleGenAI).toHaveBeenCalledWith({ apiKey: "test-key" })
    const arg = generateContent.mock.calls[0][0]
    expect(arg.model).toBe("gemini-2.5-flash")
    expect(arg.config.responseMimeType).toBe("application/json")
    expect(arg.config.systemInstruction).toContain("expert CV editor")
    expect(arg.contents).toContain("Senior TS role")
    expect(arg.contents).toContain("Ada Lovelace")
  })

  it("wraps Gemini API errors", async () => {
    generateContent.mockRejectedValue(new Error("rate limited"))
    await expect(tailorCV(sampleSnapshot, "job")).rejects.toThrow(
      "Gemini API error: rate limited",
    )
  })

  it("throws on empty response text", async () => {
    generateContent.mockResolvedValue({ text: "" })
    await expect(tailorCV(sampleSnapshot, "job")).rejects.toThrow(
      "Empty response from Gemini",
    )
  })

  it("throws on missing response text", async () => {
    generateContent.mockResolvedValue({})
    await expect(tailorCV(sampleSnapshot, "job")).rejects.toThrow(
      "Empty response from Gemini",
    )
  })

  it("throws when the model returns non-JSON", async () => {
    generateContent.mockResolvedValue({ text: "not json at all" })
    await expect(tailorCV(sampleSnapshot, "job")).rejects.toThrow(
      "Model returned non-JSON output",
    )
  })

  it("throws when the JSON does not match the schema", async () => {
    generateContent.mockResolvedValue({
      text: JSON.stringify({ selectedSummary: "x" }),
    })
    await expect(tailorCV(sampleSnapshot, "job")).rejects.toThrow(
      "Model output did not match expected schema",
    )
  })

  it("rejects JSON with wrong field types", async () => {
    const bad = { ...validTailoredCV, matchedKeywords: "TypeScript" }
    generateContent.mockResolvedValue({ text: JSON.stringify(bad) })
    await expect(tailorCV(sampleSnapshot, "job")).rejects.toThrow(
      "Model output did not match expected schema",
    )
  })
})
