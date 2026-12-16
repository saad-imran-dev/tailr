import Anthropic from "@anthropic-ai/sdk"
import type { z } from "zod"

const DEFAULT_MODEL = "claude-sonnet-5-5"

const FENCE_RE = /^\s*```(?:json)?\s*\n?([\s\S]*?)\n?\s*```\s*$/i

export async function completeJson<T>(req: {
  system: string
  user: string
  schema: z.ZodType<T>
  model?: string
}): Promise<T> {
  const apiKey = process.env.ANTHROPIC_API_KEY
  if (!apiKey) {
    throw new Error("ANTHROPIC_API_KEY is not set")
  }

  const client = new Anthropic({ apiKey })
  const response = await client.messages.create({
    model: req.model ?? DEFAULT_MODEL,
    max_tokens: 2000,
    system: req.system,
    messages: [{ role: "user", content: req.user }],
  })

  const raw = response.content
    .map((block) => (block.type === "text" ? block.text : ""))
    .join("")
  const body = FENCE_RE.exec(raw)?.[1] ?? raw

  // Errors never include the model output: it may carry text that was
  // sanitised on the way in but is still not ours to log.
  let json: unknown
  try {
    json = JSON.parse(body)
  } catch {
    throw new Error("Model output was not valid JSON")
  }
  const parsed = req.schema.safeParse(json)
  if (!parsed.success) {
    const paths = parsed.error.issues
      .map((i) => i.path.join(".") || "(root)")
      .join(", ")
    throw new Error(`Model output failed schema validation at: ${paths}`)
  }
  return parsed.data
}
