import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { sampleSnapshot } from "../../__fixtures__/profile"

const generateContent = vi.fn()
vi.mock("@google/genai", () => ({
  GoogleGenAI: vi.fn(function (this: { models: unknown }) {
    this.models = { generateContent }
  }),
}))

import { generateCoverLetter } from "../cover-letter"
import { errorLabel } from "../safe-error"
import { tailorCV } from "../tailoring"

// The older Gemini flow works on your whole profile: what it logs must not carry
// the model's raw output, the prompt or an error message with them in it.
const SECRET_OUTPUT = "RAW-MODEL-OUTPUT-WITH-PROFILE-TEXT-Acme-Insurance"

describe("the older Gemini path logs codes only", () => {
  let logged: string[]
  beforeEach(() => {
    vi.clearAllMocks()
    process.env.GEMINI_API_KEY = "test-key"
    logged = []
    vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => {
      logged.push(
        args
          .map((a) => (typeof a === "string" ? a : JSON.stringify(a)))
          .join(" "),
      )
    })
  })
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it("output that is not JSON is not logged", async () => {
    generateContent.mockResolvedValue({ text: SECRET_OUTPUT })
    await expect(tailorCV(sampleSnapshot, "job")).rejects.toThrow("non-JSON")
    expect(logged.join("\n")).not.toContain("RAW-MODEL-OUTPUT")
    expect(logged.join("\n")).toContain("json_parse_failed")
  })

  it("output that fails the schema is not logged", async () => {
    generateContent.mockResolvedValue({
      text: JSON.stringify({ selectedSummary: SECRET_OUTPUT }),
    })
    await expect(tailorCV(sampleSnapshot, "job")).rejects.toThrow(
      "expected schema",
    )
    expect(logged.join("\n")).not.toContain("RAW-MODEL-OUTPUT")
    expect(logged.join("\n")).toContain("schema_validation_failed")
  })

  it("a failed call logs the kind and code of the error, not its message", async () => {
    const err = Object.assign(new Error(`bad request: ${SECRET_OUTPUT}`), {
      name: "ApiError",
      status: 429,
    })
    generateContent.mockRejectedValue(err)
    await expect(tailorCV(sampleSnapshot, "job")).rejects.toThrow(
      "Gemini API error",
    )
    await expect(generateCoverLetter(sampleSnapshot, "job")).rejects.toThrow(
      "Gemini API error",
    )
    const all = logged.join("\n")
    expect(all).not.toContain("RAW-MODEL-OUTPUT")
    expect(all).toContain("ApiError 429")
  })

  it("errorLabel", () => {
    expect(errorLabel(new TypeError("secret"))).toBe("TypeError none")
    expect(
      errorLabel(Object.assign(new Error("x"), { code: "ECONNRESET" })),
    ).toBe("Error ECONNRESET")
    expect(errorLabel(null)).toBe("Error none")
    expect(errorLabel("a string with a secret")).toBe("Error none")
  })
})
