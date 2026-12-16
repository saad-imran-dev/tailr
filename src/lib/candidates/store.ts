import { randomBytes } from "node:crypto"
import { mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises"
import { basename, dirname, join } from "node:path"
import { z } from "zod"
import type { Candidate } from "./draft"

export type CandidatesFile = {
  generatedAt: string
  activityMetrics: { label: string; value: string; source: string }[]
  candidates: Candidate[]
  warnings: string[]
}

export const CANDIDATES_PATH = "saved/candidates.json"
export const STATE_PATH = "saved/candidates-state.json"

export type StorePaths = { candidates: string; state: string }
const DEFAULT_PATHS: StorePaths = {
  candidates: CANDIDATES_PATH,
  state: STATE_PATH,
}

const candidateSchema = z.object({
  id: z.string(),
  theme: z.string(),
  text: z.string(),
  skills: z.array(z.string()),
  sourceRefs: z.array(
    z.object({
      type: z.enum(["shortcut", "pr", "repo"]),
      ref: z.string(),
      url: z.string().optional(),
    }),
  ),
  suggestedTarget: z
    .object({ kind: z.enum(["experience", "project"]), hint: z.string() })
    .nullable(),
  redacted: z.boolean(),
})

const candidatesFileSchema = z.object({
  generatedAt: z.string(),
  activityMetrics: z.array(
    z.object({ label: z.string(), value: z.string(), source: z.string() }),
  ),
  candidates: z.array(candidateSchema),
  warnings: z.array(z.string()),
})

const stateSchema = z.object({ decided: z.array(z.string()) })

async function readJson<T>(
  path: string,
  schema: z.ZodType<T>,
): Promise<T | null> {
  let text: string
  try {
    text = await readFile(path, "utf8")
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return null
    throw err
  }
  // A damaged file must stop the run, not be mistaken for "nothing there":
  // the decided list would be lost and rejected candidates would come back.
  let parsed: z.SafeParseReturnType<unknown, T>
  try {
    parsed = schema.safeParse(JSON.parse(text))
  } catch {
    throw new Error(`${path} is not valid JSON`)
  }
  if (!parsed.success)
    throw new Error(`${path} does not have the expected shape`)
  return parsed.data
}

// Writes next to the target (same filesystem, so the rename is atomic), then
// renames over it: a reader sees the old file or the new one, never half of it.
async function writeJsonAtomic(path: string, data: unknown): Promise<void> {
  const dir = dirname(path)
  await mkdir(dir, { recursive: true })
  const tmp = join(
    dir,
    `.${basename(path)}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`,
  )
  try {
    await writeFile(tmp, `${JSON.stringify(data, null, 2)}\n`, {
      flag: "wx",
      mode: 0o600,
    })
    await rename(tmp, path)
  } catch (err) {
    await unlink(tmp).catch(() => {})
    throw err
  }
}

export async function readCandidates(
  path: string = CANDIDATES_PATH,
): Promise<CandidatesFile | null> {
  return readJson(path, candidatesFileSchema)
}

export async function readState(
  path: string = STATE_PATH,
): Promise<{ decided: string[] }> {
  return (await readJson(path, stateSchema)) ?? { decided: [] }
}

export async function writeCandidates(
  file: CandidatesFile,
  path: string = CANDIDATES_PATH,
): Promise<void> {
  await writeJsonAtomic(path, file)
}

// Calls run one at a time so two quick decisions cannot overwrite each other.
let queue: Promise<unknown> = Promise.resolve()

export function markDecided(
  id: string,
  paths: StorePaths = DEFAULT_PATHS,
): Promise<void> {
  const run = queue.then(async () => {
    // The decision is stored first, so it survives a failure on the second write.
    const state = await readState(paths.state)
    if (!state.decided.includes(id)) {
      await writeJsonAtomic(paths.state, { decided: [...state.decided, id] })
    }
    const file = await readCandidates(paths.candidates)
    if (file?.candidates.some((c) => c.id === id)) {
      await writeCandidates(
        { ...file, candidates: file.candidates.filter((c) => c.id !== id) },
        paths.candidates,
      )
    }
  })
  queue = run.catch(() => {})
  return run
}
