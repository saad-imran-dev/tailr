import { readFileSync } from "node:fs"
import { z } from "zod"

export type IngestConfig = {
  blockedClientNames: string[]
  orgCompanies: Record<string, string>
  currentCompany: string | null
  githubAccounts: { login: string; tokenEnv: string | null }[]
}

const fileSchema = z
  .object({
    blockedClientNames: z.array(z.string()),
    orgCompanies: z.record(z.string()),
    currentCompany: z.string().nullable(),
    githubAccounts: z.array(
      z.object({ login: z.string(), tokenEnv: z.string().nullable() }),
    ),
  })
  .partial()
  .strict()

const defaults = (): IngestConfig => ({
  blockedClientNames: [],
  orgCompanies: {},
  currentCompany: null,
  githubAccounts: [
    { login: "muhammad-saad-imran", tokenEnv: "GITHUB_TOKEN" },
    { login: "saad-imran-dev", tokenEnv: "GITHUB_TOKEN_PERSONAL" },
  ],
})

function parseConfig(raw: string, path: string): z.infer<typeof fileSchema> {
  // A broken file must fail loudly: silently falling back to defaults would
  // drop the client-name block list and let names reach an LLM.
  try {
    return fileSchema.parse(JSON.parse(raw))
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err)
    throw new Error(`Invalid ingest config at ${path}: ${reason}`)
  }
}

function readConfigFile(path: string): string | null {
  try {
    return readFileSync(path, "utf8")
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return null
    throw err
  }
}

// For callers that do not send employer text anywhere: a missing file means the
// defaults, with an empty blocklist.
export function loadIngestConfig(path = "ingest.config.json"): IngestConfig {
  const raw = readConfigFile(path)
  if (raw === null) return defaults()
  return { ...defaults(), ...parseConfig(raw, path) }
}

export const MISSING_CONFIG_MESSAGE =
  "ingest.config.json not found: copy ingest.config.example.json and list your client names; refusing to send employer text with an empty blocklist"
export const MISSING_BLOCKLIST_MESSAGE =
  "ingest.config.json has no blockedClientNames: list your client names, or set it to [] to confirm there are none; refusing to send employer text without a blocklist"

// For callers that send employer text to an external model: the blocklist must
// be a decision, never an accident. A missing file, or a file that does not
// mention blockedClientNames, is refused; an explicit [] is accepted. The
// messages are fixed so they never echo a path or file content.
export function requireIngestConfig(path = "ingest.config.json"): IngestConfig {
  const raw = readConfigFile(path)
  if (raw === null) throw new Error(MISSING_CONFIG_MESSAGE)
  const parsed = parseConfig(raw, path)
  if (parsed.blockedClientNames === undefined) {
    throw new Error(MISSING_BLOCKLIST_MESSAGE)
  }
  return { ...defaults(), ...parsed }
}
