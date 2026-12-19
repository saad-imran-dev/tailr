import { GoogleGenAI } from "@google/genai"
import {
  COVER_LETTER_SYSTEM_PROMPT,
  buildCoverLetterUserPrompt,
} from "./prompts"
import { errorLabel } from "./safe-error"
import type { ProfileSnapshot } from "./types"

export async function generateCoverLetter(
  profile: ProfileSnapshot,
  jobDescription: string,
): Promise<string> {
  const apiKey = process.env.GEMINI_API_KEY
  if (!apiKey) {
    throw new Error("GEMINI_API_KEY is not set")
  }

  const ai = new GoogleGenAI({ apiKey })

  const profileJson = JSON.stringify(profile, null, 2)
  const userPrompt = buildCoverLetterUserPrompt(profileJson, jobDescription)

  let text: string
  try {
    const response = await ai.models.generateContent({
      model: "gemini-2.5-flash",
      contents: userPrompt,
      config: { systemInstruction: COVER_LETTER_SYSTEM_PROMPT },
    })
    text = (response.text ?? "").trim()
  } catch (err) {
    console.error("[cover-letter] gemini call failed:", errorLabel(err))
    throw new Error(
      err instanceof Error
        ? `Gemini API error: ${err.message}`
        : "Gemini API error",
    )
  }

  if (!text) {
    throw new Error("Empty response from Gemini")
  }

  return text
}
