import Anthropic from "@anthropic-ai/sdk"
import type { z } from "zod"

const DEFAULT_MODEL = "claude-sonnet-5-5"
// The cap counts every token the model produces, not only the JSON we keep: on a
// real run, 9 of 40 job postings were cut off at 2000 while the same postings
// parsed to under 2 KB of JSON at 8000. You only pay for what is produced.
const DEFAULT_MAX_TOKENS = 6000
const DEFAULT_TIMEOUT_MS = 60_000
const MAX_RETRIES = 2
const MAX_CANDIDATES = 20

// The SDK's structured output (output_config + zodOutputFormat) takes zod v4
// schemas; ours are zod v3 and some use transforms, so the reply is parsed here.

// Every fenced block, in order.
function fencedBlocks(text: string): string[] {
  return [...text.matchAll(/```(?:json)?[ \t]*\n?([\s\S]*?)```/gi)].map(
    (m) => m[1],
  )
}

// Every balanced {...} or [...] in the text, in order, string-aware so a brace
// inside a JSON string does not end it. A start that never balances is skipped.
function balancedSpans(text: string): string[] {
  const spans: string[] = []
  for (let start = 0; start < text.length; start++) {
    const open = text[start]
    if (open !== "{" && open !== "[") continue
    const stack: string[] = []
    let inString = false
    for (let i = start; i < text.length; i++) {
      const c = text[i]
      if (inString) {
        if (c === "\\") i++
        else if (c === '"') inString = false
      } else if (c === '"') inString = true
      else if (c === "{" || c === "[") stack.push(c === "{" ? "}" : "]")
      else if (c === "}" || c === "]") {
        if (stack.pop() !== c) break
        if (stack.length === 0) {
          spans.push(text.slice(start, i + 1))
          break
        }
      }
    }
    if (spans.length >= MAX_CANDIDATES) break
  }
  return spans
}

export async function completeJson<T>(req: {
  system: string
  user: string
  schema: z.ZodType<T>
  model?: string
  maxTokens?: number
  timeoutMs?: number
}): Promise<T> {
  const apiKey = process.env.ANTHROPIC_API_KEY
  if (!apiKey) {
    throw new Error("ANTHROPIC_API_KEY is not set")
  }

  const client = new Anthropic({
    apiKey,
    maxRetries: MAX_RETRIES,
    timeout: req.timeoutMs ?? DEFAULT_TIMEOUT_MS,
  })
  const response = await client.messages.create({
    model: req.model ?? DEFAULT_MODEL,
    max_tokens: req.maxTokens ?? DEFAULT_MAX_TOKENS,
    system: req.system,
    messages: [{ role: "user", content: req.user }],
  })

  // Errors never include the prompt, the model output or the key: the output
  // may carry text that was sanitised on the way in but is still not ours to log.
  if (response.stop_reason === "max_tokens") {
    throw new Error("Model output was cut off")
  }
  if (response.stop_reason === "refusal") {
    throw new Error("Model declined to answer")
  }

  const raw = response.content
    .map((block) => (block.type === "text" ? block.text : ""))
    .join("")

  // The whole reply first, then each fenced block, then each balanced span
  // inside the reply: the first one that parses and passes the schema wins.
  const attempts = [raw.trim(), ...fencedBlocks(raw), ...balancedSpans(raw)]
  let firstSchemaError: string | null = null
  let sawJson = false
  for (const attempt of attempts) {
    let json: unknown
    try {
      json = JSON.parse(attempt.trim())
    } catch {
      continue
    }
    sawJson = true
    const parsed = req.schema.safeParse(json)
    if (parsed.success) return parsed.data
    firstSchemaError ??= parsed.error.issues
      .map((i) => i.path.join(".") || "(root)")
      .join(", ")
  }
  if (!sawJson) throw new Error("Model output was not valid JSON")
  throw new Error(
    `Model output failed schema validation at: ${firstSchemaError}`,
  )
}
