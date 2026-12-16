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

export function loadIngestConfig(path = "ingest.config.json"): IngestConfig {
  let raw: string
  try {
    raw = readFileSync(path, "utf8")
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return defaults()
    throw err
  }

  // A broken file must fail loudly: silently falling back to defaults would
  // drop the client-name block list and let names reach an LLM.
  let parsed: z.infer<typeof fileSchema>
  try {
    parsed = fileSchema.parse(JSON.parse(raw))
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err)
    throw new Error(`Invalid ingest config at ${path}: ${reason}`)
  }
  return { ...defaults(), ...parsed }
}
