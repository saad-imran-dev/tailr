import { GoogleGenAI } from "@google/genai"
import { z } from "zod"
import { TAILOR_SYSTEM_PROMPT, buildTailorUserPrompt } from "./prompts"
import { errorLabel } from "./safe-error"
import type { ProfileSnapshot, TailoredCV } from "./types"

const TailoredCVSchema = z.object({
  selectedSummary: z.string(),
  selectedSkills: z.array(z.object({ name: z.string(), category: z.string() })),
  selectedExperiences: z.array(
    z.object({
      company: z.string(),
      role: z.string(),
      location: z.string().nullable(),
      startDate: z.string(),
      endDate: z.string().nullable(),
      bullets: z.array(z.string()),
    }),
  ),
  selectedProjects: z.array(
    z.object({
      name: z.string(),
      description: z.string(),
      techUsed: z.string(),
      link: z.string().nullable(),
      bullets: z.array(z.string()),
    }),
  ),
  selectedEducation: z.array(
    z.object({
      institution: z.string(),
      degree: z.string(),
      field: z.string().nullable(),
      country: z.string().nullable(),
      startDate: z.string(),
      endDate: z.string().nullable(),
    }),
  ),
  matchedKeywords: z.array(z.string()),
  missingKeywords: z.array(z.string()),
})

export async function tailorCV(
  profile: ProfileSnapshot,
  jobDescription: string,
): Promise<TailoredCV> {
  const apiKey = process.env.GEMINI_API_KEY
  if (!apiKey) {
    throw new Error("GEMINI_API_KEY is not set")
  }

  const ai = new GoogleGenAI({ apiKey })

  const profileJson = JSON.stringify(profile, null, 2)
  const userPrompt = buildTailorUserPrompt(profileJson, jobDescription)

  let raw: string
  try {
    const response = await ai.models.generateContent({
      model: "gemini-2.5-flash",
      contents: userPrompt,
      config: {
        systemInstruction: TAILOR_SYSTEM_PROMPT,
        responseMimeType: "application/json",
      },
    })
    raw = response.text ?? ""
  } catch (err) {
    console.error("[tailoring] gemini call failed:", errorLabel(err))
    throw new Error(
      err instanceof Error
        ? `Gemini API error: ${err.message}`
        : "Gemini API error",
    )
  }

  if (!raw) {
    throw new Error("Empty response from Gemini")
  }

  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    // The raw output is a tailored CV: it is not logged.
    console.error("[tailoring] json_parse_failed")
    throw new Error("Model returned non-JSON output")
  }

  const result = TailoredCVSchema.safeParse(parsed)
  if (!result.success) {
    console.error("[tailoring] schema_validation_failed")
    throw new Error("Model output did not match expected schema")
  }

  return result.data
}
