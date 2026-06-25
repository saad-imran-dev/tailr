import { describe, expect, it } from "vitest"
import {
  COVER_LETTER_SYSTEM_PROMPT,
  TAILOR_SYSTEM_PROMPT,
  buildCoverLetterUserPrompt,
  buildTailorUserPrompt,
} from "../prompts"

describe("system prompts", () => {
  it("tailor prompt forbids inventing content and requires strict JSON", () => {
    expect(TAILOR_SYSTEM_PROMPT).toContain("NEVER invent")
    expect(TAILOR_SYSTEM_PROMPT).toContain("STRICT JSON")
  })

  it("cover letter prompt forbids inventing content and requires letter-only output", () => {
    expect(COVER_LETTER_SYSTEM_PROMPT).toContain("NEVER invent")
    expect(COVER_LETTER_SYSTEM_PROMPT).toContain("letter text only")
  })
})

describe("buildTailorUserPrompt", () => {
  it("embeds the profile JSON and job description", () => {
    const prompt = buildTailorUserPrompt('{"name":"Ada"}', "Senior TS role")
    expect(prompt).toContain('{"name":"Ada"}')
    expect(prompt).toContain("Senior TS role")
  })

  it("instructs the model to return JSON only and includes the schema shape", () => {
    const prompt = buildTailorUserPrompt("{}", "job")
    expect(prompt).toContain('"selectedSummary": string')
    expect(prompt).toContain('"matchedKeywords": string[]')
    expect(prompt.trimEnd().endsWith("Return JSON only.")).toBe(true)
  })
})

describe("buildCoverLetterUserPrompt", () => {
  it("embeds the profile JSON and job description", () => {
    const prompt = buildCoverLetterUserPrompt(
      '{"name":"Ada"}',
      "Cover this job",
    )
    expect(prompt).toContain('{"name":"Ada"}')
    expect(prompt).toContain("Cover this job")
  })

  it("asks for letter text only", () => {
    const prompt = buildCoverLetterUserPrompt("{}", "job")
    expect(prompt).toContain("Letter text only")
  })
})
