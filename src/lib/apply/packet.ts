import { mkdir, rm, writeFile } from "node:fs/promises"
import path from "node:path"
import type { Application, SearchProfile } from "@prisma/client"
import { type IngestConfig, requireIngestConfig } from "../ingest-config"
import { totalExperienceYears } from "../jobs/fit"
import { prisma } from "../prisma"
import { loadProfileSnapshot } from "../profile-snapshot"
import { namesBlockedClient } from "../sanitize"
import type { ProfileSnapshot } from "../types"
import type { VariantLike } from "./cv"
import { renderFitted } from "./fit"
import type { renderCvPdf } from "./render-cv"
import {
  hasPlaceholder,
  sanitizeLine,
  sanitizeSnapshot,
} from "./sanitize-inputs"
import { cvForJob, levelsFor, mentions } from "./select"
import {
  PACKET_ID_SHAPE,
  PDF_FAILED_WARNING,
  PREPARING_MARKER,
  STALE_AFTER_MS,
  isPreparing,
} from "./status"
import {
  type EvidencePair,
  type WritingInput,
  writeCoverLetter,
  writeMotivation,
  writeSummary,
} from "./writing"

// Prepares what Saad needs to apply by hand: a CV PDF with a per-application
// alias as its email, a summary, a cover letter and copy-paste answers. Nothing
// here sends anything anywhere; every text is shown to Saad first.

export type PacketErrorCode =
  | "no_job"
  | "no_score"
  | "no_profile"
  | "no_variant"
  | "no_mailbox"
  | "bad_mailbox"
  | "bad_id"

export class PacketError extends Error {
  code: PacketErrorCode

  constructor(code: PacketErrorCode, message: string) {
    super(message)
    this.name = "PacketError"
    this.code = code
  }
}

const MAX_PAIRS = 8
const PACKETS_DIR = path.join("saved", "applications")

// The marker, the stale limit and the id shape live in ./status (a page can
// import that file); they are exported from here as before.
export { PREPARING_MARKER, STALE_AFTER_MS, isPreparing }

// ------------------------------------------------------------------- alias

// The next number of the database counter: 1, 2, 3 ... A number is never given
// out twice, so a late reply to an old address cannot land on a newer packet.
async function nextPacketNumber(): Promise<string> {
  const rows = await prisma.$queryRaw<
    { n: bigint }[]
  >`select nextval('application_number_seq') as n`
  return String(rows[0].n)
}

// saad@x.com and abc123 give saad+abc123@x.com.
export function aliasFor(mailbox: string, applicationId: string): string {
  const parts = mailbox.trim().split("@")
  if (parts.length !== 2 || !parts[0] || !parts[1] || /\s/.test(mailbox)) {
    throw new PacketError(
      "bad_mailbox",
      "APPLICATION_MAILBOX must be an address like name@example.com",
    )
  }
  if (parts[0].includes("+")) {
    throw new PacketError(
      "bad_mailbox",
      "APPLICATION_MAILBOX already contains a plus sign: use the plain address, the alias is added to it",
    )
  }
  if (!applicationId)
    throw new PacketError("bad_id", "The application id is empty")
  return `${parts[0]}+${applicationId}@${parts[1]}`
}

// ----------------------------------------------------------------- answers

export type AnswerItem = {
  key: string
  label: string
  value: string
  kind: "factual" | "work_rights" | "salary" | "eeo" | "draft"
}

type AnswerSource = Partial<
  Pick<
    SearchProfile,
    | "availabilityAnswer"
    | "workRightsAuthorized"
    | "workRightsNeedsSponsorship"
    | "salaryAnswer"
    | "salaryFloor"
  >
>

const DEGREE_RANK: [RegExp, number][] = [
  [/ph\.?d|doctor/i, 4],
  [/master|m\.?sc|mba|m\.?eng/i, 3],
  [/bachelor|b\.?sc|b\.?eng/i, 2],
]

function highestEducation(
  education: ProfileSnapshot["education"],
): string | null {
  const rank = (e: { degree: string }) =>
    DEGREE_RANK.find(([re]) => re.test(e.degree))?.[1] ?? 1
  const best = [...education].sort(
    (a, b) => rank(b) - rank(a) || b.startDate.localeCompare(a.startDate),
  )[0]
  if (!best) return null
  return [
    best.field ? `${best.degree} in ${best.field}` : best.degree,
    best.institution,
    best.country,
  ]
    .filter(Boolean)
    .join(", ")
}

export function buildAnswers(args: {
  profile: NonNullable<ProfileSnapshot["profile"]>
  snapshot: ProfileSnapshot
  alias: string
  sp: AnswerSource
  motivation: string | null
  now: Date
}): AnswerItem[] {
  const { profile, snapshot, alias, sp, motivation, now } = args
  const items: AnswerItem[] = []
  const add = (
    key: string,
    label: string,
    value: string | null | undefined,
    kind: AnswerItem["kind"],
  ) => {
    const text = value?.trim()
    if (text) items.push({ key, label, value: text, kind })
  }

  add("name", "Full name", profile.name, "factual")
  add("email", "Email", alias, "factual")
  add("phone", "Phone", profile.phone, "factual")
  add("location", "Location", profile.location, "factual")
  add("linkedin", "LinkedIn", profile.linkedinUrl, "factual")
  add("github", "GitHub", profile.githubUrl, "factual")
  add("portfolio", "Portfolio", profile.portfolioUrl, "factual")
  add(
    "years_experience",
    "Years of experience",
    snapshot.experiences.length > 0
      ? totalExperienceYears(snapshot.experiences, now).toFixed(1)
      : null,
    "factual",
  )
  add(
    "education",
    "Highest education",
    highestEducation(snapshot.education),
    "factual",
  )
  add("availability", "Availability", sp.availabilityAnswer, "factual")
  add(
    "work_authorization",
    "Work authorization",
    sp.workRightsAuthorized,
    "work_rights",
  )
  add(
    "sponsorship",
    "Sponsorship required",
    sp.workRightsNeedsSponsorship,
    "work_rights",
  )
  // The search profile stores a number with no currency. A written answer is
  // used as it is; a number from the floor says so in its label, so the
  // currency is added by the person, not guessed.
  const written = sp.salaryAnswer?.trim()
  add(
    "salary",
    written || sp.salaryFloor == null
      ? "Expected salary"
      : "Expected salary (minimum per year; no currency is stored: add it)",
    written
      ? written
      : sp.salaryFloor != null
        ? `Minimum ${sp.salaryFloor} per year`
        : null,
    "salary",
  )
  add(
    "eeo",
    "Gender / ethnicity / veteran / disability",
    "Decline to self-identify",
    "eeo",
  )
  add(
    "motivation",
    "Why this company? (DRAFT: review before using)",
    motivation,
    "draft",
  )
  return items
}

// ------------------------------------------------------------------ variant

// The variant that suits the posting best, by, in turn:
//  1. how many requirements cite a bullet in its default selection;
//  2. on a tie, how much the requirements cite a bullet it could show, default
//     or pool (a must-have counts 3, other 1);
//  3. on a tie, how many of its listed skills the requirements name (a must-have
//     counts 2, other 1), a sign of its theme;
//  4. on a tie, the first in the order given. Callers pass the variants in name
//     order, so a tie is settled the same way every time.
// Among your 69 scored jobs the first rule alone left 60 tied.
export function pickVariant(
  variants: (VariantLike & { id: string })[],
  requirements: { bulletId: string | null; text?: string; must?: boolean }[],
): string | null {
  const keyOf = (v: VariantLike): number[] => {
    const defaults = new Set(v.experienceBulletIds)
    const pool = new Set([...defaults, ...(v.poolBulletIds ?? [])])
    return [
      requirements.filter((r) => r.bulletId && defaults.has(r.bulletId)).length,
      requirements.reduce(
        (sum, r) =>
          sum + (r.bulletId && pool.has(r.bulletId) ? (r.must ? 3 : 1) : 0),
        0,
      ),
      requirements.reduce(
        (sum, r) =>
          sum +
          (r.must ? 2 : 1) *
            v.skillOrder.filter((k) => mentions(r.text ?? "", k)).length,
        0,
      ),
    ]
  }
  const later = (a: number[], b: number[]) => {
    for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return a[i] > b[i]
    return false
  }
  let best: { id: string; key: number[] } | null = null
  for (const v of variants) {
    const key = keyOf(v)
    if (!best || later(key, best.key)) best = { id: v.id, key }
  }
  return best?.id ?? null
}

// ---------------------------------------------------------------- warnings

type StoredRequirement = {
  text: string
  must: boolean
  covered: boolean
  bulletId: string | null
  evidence: string | null
}

export function requirementsOf(json: unknown): StoredRequirement[] {
  if (!Array.isArray(json)) return []
  return json.flatMap((r): StoredRequirement[] => {
    if (typeof r !== "object" || r === null) return []
    const o = r as Record<string, unknown>
    if (typeof o.text !== "string") return []
    return [
      {
        text: o.text,
        must: o.must === true,
        covered: o.covered === true,
        bulletId: typeof o.bulletId === "string" ? o.bulletId : null,
        evidence: typeof o.evidence === "string" ? o.evidence : null,
      },
    ]
  })
}

// The covered requirements and what backs them, must-haves first.
function evidencePairs(requirements: StoredRequirement[]): EvidencePair[] {
  return requirements
    .filter((r) => r.covered && r.evidence?.trim())
    .sort((a, b) => Number(b.must) - Number(a.must))
    .slice(0, MAX_PAIRS)
    .map((r) => ({
      requirement: r.text,
      evidence: (r.evidence as string).trim(),
    }))
}

const ABOUT_PROFILE =
  /profile|alphabets|multiplier|seniority|work history|education/i

// Problems with what the text claims about the candidate come before problems
// of style: they are the ones to read first.
function letterWarnings(warnings: string[]): string[] {
  const claims = warnings.filter((w) => ABOUT_PROFILE.test(w))
  const style = warnings.filter((w) => !ABOUT_PROFILE.test(w))
  return [
    ...claims.map((w) => `Check against your profile: ${w}`),
    ...style.map((w) => `Style: ${w}`),
  ]
}

// ----------------------------------------------------------------- prepare

export type PrepareDeps = {
  write?: typeof writeSummary
  letter?: typeof writeCoverLetter
  motivation?: typeof writeMotivation
  pdf?: typeof renderCvPdf
  now?: () => Date
  // Where packets are written; the folder inside is the application id.
  outRoot?: string
  env?: Record<string, string | undefined>
  snapshot?: typeof loadProfileSnapshot
  // The blocklist the writers sanitize with; throws when there is none.
  ingestConfig?: () => IngestConfig
  newId?: () => string | Promise<string>
}

const isUniqueViolation = (err: unknown) =>
  (err as { code?: string } | null)?.code === "P2002"

// Removes a dead run: the row first (if that fails, stop and report: carrying
// on would meet the same row again), then its folder. The row goes only while
// it still has the marker: a slow call that finished in the meantime has
// replaced the marker, and its packet is kept and returned (never deleted and
// made again under a new alias).
async function discard(
  id: string,
  packetsRoot: string,
): Promise<Application | null> {
  const { count } = await prisma.application.deleteMany({
    where: { id, warnings: { has: PREPARING_MARKER } },
  })
  if (count === 0) return prisma.application.findUnique({ where: { id } })
  if (PACKET_ID_SHAPE.test(id)) {
    await rm(path.join(packetsRoot, id), { recursive: true, force: true })
  }
  return null
}

export async function prepareApplication(
  jobId: string,
  opts: { cvVariantId?: string } = {},
  deps: PrepareDeps = {},
): Promise<Application> {
  const clock = deps.now ?? (() => new Date())
  const packetsRoot = deps.outRoot ?? path.join(process.cwd(), PACKETS_DIR)

  // A job has at most one application: preparing again returns it. A fresh
  // marker means another request is still writing it. A stale one is a dead
  // run: it goes, with its folder, and the packet is prepared again.
  const existing = await prisma.application.findUnique({ where: { jobId } })
  if (existing) {
    const age = clock().getTime() - existing.createdAt.getTime()
    if (!isPreparing(existing) || !(age > STALE_AFTER_MS)) return existing
    const finished = await discard(existing.id, packetsRoot)
    if (finished) return finished
  }

  const job = await prisma.jobPosting.findUnique({
    where: { id: jobId },
    include: { score: true },
  })
  if (!job) throw new PacketError("no_job", "That job does not exist")
  if (!job.score) {
    throw new PacketError("no_score", "That job has not been scored yet")
  }

  const mailbox = (deps.env ?? process.env).APPLICATION_MAILBOX?.trim()
  if (!mailbox) {
    throw new PacketError(
      "no_mailbox",
      "APPLICATION_MAILBOX is not set: add the dedicated application address to .env",
    )
  }

  // Every packet text is written from this snapshot, with the languages and
  // the metrics. It never goes to Gemini.
  const snapshot = await (deps.snapshot ?? loadProfileSnapshot)({
    includeLanguages: true,
    includeMetrics: true,
  })
  const profile = snapshot.profile
  if (!profile) throw new PacketError("no_profile", "There is no profile yet")

  const sp = job.searchProfileId
    ? await prisma.searchProfile.findUnique({
        where: { id: job.searchProfileId },
      })
    : null
  const requirements = requirementsOf(job.score.requirements)

  let variant: (VariantLike & { id: string }) | null
  if (opts.cvVariantId) {
    variant = await prisma.cvVariant.findUnique({
      where: { id: opts.cvVariantId },
    })
    if (!variant)
      throw new PacketError("no_variant", "That CV variant does not exist")
  } else {
    const own = sp?.cvVariantIds.length
      ? await prisma.cvVariant.findMany({
          where: { id: { in: sp.cvVariantIds } },
          orderBy: { name: "asc" },
        })
      : []
    // In name order: a tie between variants goes to the first, and without an
    // order the database returns rows in whatever order they were last written.
    const pool =
      own.length > 0
        ? own
        : await prisma.cvVariant.findMany({ orderBy: { name: "asc" } })
    const id = pickVariant(pool, requirements)
    variant = pool.find((v) => v.id === id) ?? null
  }
  if (!variant)
    throw new PacketError("no_variant", "There is no CV variant yet")

  // The id is made here, so the alias can be stored with the row in one write.
  const id = await (deps.newId ?? nextPacketNumber)()
  if (!PACKET_ID_SHAPE.test(id))
    throw new PacketError("bad_id", "The application id is not a plain id")
  const alias = aliasFor(mailbox, id)

  try {
    await prisma.application.create({
      data: {
        id,
        jobId,
        alias,
        searchProfileId: job.searchProfileId,
        cvVariantId: variant.id,
        score: job.score.score,
        warnings: [PREPARING_MARKER],
      },
    })
  } catch (err) {
    // Another request created it first: that one is the packet.
    if (isUniqueViolation(err)) {
      const winner = await prisma.application.findUnique({ where: { jobId } })
      if (winner) return winner
    }
    throw err
  }

  try {
    const now = clock()
    const originalSummary = variant.summary.trim() || profile.summary
    const writing: WritingInput = {
      company: job.company,
      title: job.title,
      description: job.description,
      pairs: evidencePairs(requirements),
      variantSummary: originalSummary,
    }
    const warnings: string[] = []

    // What the model is sent is sanitized like the candidate drafting: the same
    // blocklist, fail-closed. With no ingest.config.json nothing is sent at all.
    let cfg: IngestConfig | null = null
    try {
      cfg = (deps.ingestConfig ?? (() => requireIngestConfig()))()
    } catch {
      cfg = null
    }

    // The three texts do not depend on each other.
    let [summary, letter, motivation]: [
      Awaited<ReturnType<typeof writeSummary>>,
      Awaited<ReturnType<typeof writeCoverLetter>>,
      Awaited<ReturnType<typeof writeMotivation>>,
    ] = cfg
      ? await (async () => {
          const safeSnapshot = sanitizeSnapshot(snapshot, cfg)
          const safe: WritingInput = {
            ...writing,
            pairs: writing.pairs.map((p) => ({
              requirement: p.requirement,
              evidence: sanitizeLine(p.evidence, cfg),
            })),
            variantSummary: sanitizeLine(writing.variantSummary, cfg),
          }
          return Promise.all([
            (deps.write ?? writeSummary)(safe, safeSnapshot),
            (deps.letter ?? writeCoverLetter)(safe, safeSnapshot),
            (deps.motivation ?? writeMotivation)(
              {
                company: job.company,
                title: job.title,
                description: job.description,
              },
              safeSnapshot,
            ),
          ])
        })()
      : [
          {
            text: originalSummary,
            usedFallback: true,
            reason: "ingest_config_missing" as const,
          },
          {
            text: "",
            warnings: [] as string[],
            reason: "ingest_config_missing" as const,
          },
          null,
        ]
    if (!cfg) {
      warnings.push(
        "ingest_config_missing",
        "The texts were not written by the model: ingest.config.json is missing (copy ingest.config.example.json and list your client names)",
      )
    } else {
      // The model works from sanitized text, so the summary it falls back to is
      // the owner's own, not the sanitized copy.
      if (summary.usedFallback) summary = { ...summary, text: originalSummary }
      if (letter.text && hasPlaceholder(letter.text)) {
        warnings.push(
          "placeholder_in_output",
          "The cover letter copied a redaction placeholder and was dropped",
        )
        letter = { ...letter, text: "" }
      }
      if (motivation && hasPlaceholder(motivation)) {
        warnings.push("placeholder_in_output")
        motivation = null
      }
      // A blocked name that is back in a text (the posting names the client, or
      // the model guessed): the text is shown, marked.
      const texts = [summary.text, letter.text, motivation ?? ""]
      if (texts.some((t) => t && namesBlockedClient(t, cfg))) {
        warnings.push(
          "blocked_name_in_output",
          "A client name from ingest.config.json appears in a generated text: read it before you use it",
        )
      }
    }

    warnings.push(
      ...letterWarnings(
        letter.reason === "model_error" && !letter.text ? [] : letter.warnings,
      ),
    )
    if (summary.usedFallback) {
      // The text is the plan's literal, so that anything matching it works; the
      // reason is a separate entry.
      warnings.push(
        "Summary used the variant fallback",
        `Summary fallback reason: ${summary.reason ?? "checks_failed"}`,
      )
    }
    if (letter.reason === "model_error") {
      warnings.push(
        letter.text
          ? "Cover letter retry failed, the first attempt is kept (model_error)"
          : "Cover letter was not written (model_error)",
      )
    }

    // Folder and file names come from the stored id only.
    const dir = path.join(packetsRoot, id)
    const pdfOut = path.join(dir, "cv.pdf")
    let pdfPath: string | null = path.posix.join(
      PACKETS_DIR.replace(/\\/g, "/"),
      id,
      "cv.pdf",
    )
    try {
      const render = deps.pdf ?? (await import("./render-cv")).renderCvPdf
      await renderFitted({
        levels: levelsFor(sp?.jobTypes),
        outPath: pdfOut,
        build: (budget) =>
          cvForJob(variant, snapshot, summary.text, requirements, budget),
        render: ({ cv, outPath }) =>
          render({ cv, profile: { ...profile, email: alias }, outPath }),
      })
    } catch (err) {
      // The texts are still worth keeping. The log gets the kind of failure
      // and its code, never the message: it can carry paths or posting text.
      const e = err as { name?: unknown; code?: unknown } | null
      console.error(
        "[packet] PDF render failed:",
        typeof e?.name === "string" ? e.name : "unknown",
        typeof e?.code === "string" ? e.code : "none",
      )
      pdfPath = null
      warnings.push(PDF_FAILED_WARNING)
    }

    if (letter.text) {
      await mkdir(dir, { recursive: true })
      await writeFile(path.join(dir, "cover-letter.txt"), letter.text, "utf8")
    }

    return await prisma.application.update({
      where: { id },
      data: {
        summaryText: summary.text,
        coverLetterText: letter.text,
        answers: buildAnswers({
          profile,
          snapshot,
          alias,
          sp: sp ?? {},
          motivation,
          now,
        }),
        pdfPath,
        warnings,
      },
    })
  } catch (err) {
    // Nothing is half made: a retry starts clean. If the row cannot be removed
    // either, its marker goes stale and the next call redoes it.
    try {
      await prisma.application.delete({ where: { id } })
    } catch {
      // The original error is the one to report.
    }
    await rm(path.join(packetsRoot, id), {
      recursive: true,
      force: true,
    }).catch(() => {})
    throw err
  }
}
