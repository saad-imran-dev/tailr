import { prisma } from "@/lib/prisma"
import { loadProfileSnapshot } from "@/lib/profile-snapshot"
import { assertReady } from "@/lib/readiness"
import type { AtsName } from "./detect"
import { scoreJob } from "./fit"
import { ghostSignals } from "./ghost"
import { checkLive } from "./live"
import { safeErrorText } from "./safe-error"

export type ScoreRunSummary = {
  scored: number
  shortlisted: number
  closed: number
  // Descriptions under 300 characters among the scored jobs: a source that
  // returns only snippets would be penalised, and hidden, all at once.
  shortDescriptions: number
  // Scored jobs for which the model flagged no core item: a high share means
  // the extraction prompt has regressed and wrong-stack jobs are not gated.
  noCoreItems: number
  // Scored jobs with a language requirement that was left unjudged because the
  // profile lists no languages.
  languagesMissing: number
  // For calibrating a real run on counts: requirements with credit strictly
  // between 0 and 1, requirements left out as not judged, and shortlisted jobs
  // that scored 4.0 or more (the full tier). Counts of the scored jobs only.
  partialRequirements: number
  unjudgedRequirements: number
  shortlistedAbove4: number
  errors: string[]
}

const DEFAULT_LIMIT = 40
// The schema default of SearchProfile.minScore, for a job whose profile is gone.
const DEFAULT_MIN_SCORE = 3
const SHORT_DESCRIPTION = 300
const MAX_ERROR_CHARS = 160

export class ScoreBusyError extends Error {
  constructor() {
    super("A scoring run is already in progress")
    this.name = "ScoreBusyError"
  }
}

let running = false

// Takes the new jobs, newest first. Each posting is scored once: only "new" jobs
// are read and every write is guarded on the job still being "new", so a job
// that was dismissed (or scored by another run) meanwhile is left alone, and
// scored, shortlisted and dismissed jobs are never scored again.
export async function scoreNewJobs(
  opts: { limit?: number } = {},
  deps: {
    live?: typeof checkLive
    score?: typeof scoreJob
    now?: () => Date
  } = {},
): Promise<ScoreRunSummary> {
  const limit = opts.limit ?? DEFAULT_LIMIT
  if (!Number.isInteger(limit) || limit < 1) {
    throw new Error("limit must be a positive whole number")
  }
  if (running) throw new ScoreBusyError()
  running = true
  try {
    return await run(limit, deps)
  } finally {
    running = false
  }
}

async function run(
  limit: number,
  deps: {
    live?: typeof checkLive
    score?: typeof scoreJob
    now?: () => Date
  },
): Promise<ScoreRunSummary> {
  const live = deps.live ?? checkLive
  const score = deps.score ?? scoreJob
  const now = deps.now ?? (() => new Date())

  const summary: ScoreRunSummary = {
    scored: 0,
    shortlisted: 0,
    closed: 0,
    shortDescriptions: 0,
    noCoreItems: 0,
    languagesMissing: 0,
    partialRequirements: 0,
    unjudgedRequirements: 0,
    shortlistedAbove4: 0,
    errors: [],
  }

  const jobs = await prisma.jobPosting.findMany({
    where: { status: "new" },
    orderBy: { fetchedAt: "desc" },
    take: limit,
    include: { searchProfile: { select: { minScore: true } } },
  })
  if (jobs.length === 0) return summary
  // The languages are what a "Fluent English" must-have is judged against.
  const snapshot = await loadProfileSnapshot({ includeLanguages: true })

  for (const job of jobs) {
    try {
      const checkedAt = now()
      const liveStatus = await live({
        url: job.url,
        applyUrl: job.applyUrl,
        ats: job.ats as AtsName,
      })

      if (liveStatus === "closed") {
        const { count } = await prisma.jobPosting.updateMany({
          where: { id: job.id, status: "new" },
          data: {
            status: "filtered_out",
            filterReason: "closed",
            liveStatus,
            liveCheckedAt: checkedAt,
          },
        })
        if (count === 1) summary.closed++
        continue
      }

      const signals = ghostSignals(job, checkedAt)
      const result = await score(
        {
          title: job.title,
          company: job.company,
          description: job.description,
        },
        snapshot,
        signals,
        checkedAt,
      )

      const minScore = job.searchProfile?.minScore ?? DEFAULT_MIN_SCORE
      const shortlisted =
        result.score >= minScore && result.blockers.length === 0
      const stored = {
        score: result.score,
        requirements: result.requirements,
        blockers: result.blockers,
        signals,
        summary: result.summary,
        model: result.model,
      }
      // One transaction: the status moves only while the job is still "new", and
      // the score is written only when it did. A run that lost the race, or a
      // failure halfway, leaves neither a status without a score nor a score that
      // overwrites another run's.
      const matched = await prisma.$transaction(async (tx) => {
        const { count } = await tx.jobPosting.updateMany({
          where: { id: job.id, status: "new" },
          data: {
            status: shortlisted ? "shortlisted" : "scored",
            liveStatus,
            liveCheckedAt: checkedAt,
          },
        })
        if (count === 1) {
          await tx.jobScore.upsert({
            where: { jobId: job.id },
            create: { jobId: job.id, ...stored },
            update: stored,
          })
        }
        return count === 1
      })
      if (matched) {
        summary.scored++
        if (shortlisted) summary.shortlisted++
        if (job.description.trim().length < SHORT_DESCRIPTION) {
          summary.shortDescriptions++
        }
        if (result.coreCount === 0) summary.noCoreItems++
        if (shortlisted && result.score >= 4) summary.shortlistedAbove4++
        for (const r of result.requirements) {
          if (r.credit !== undefined && r.credit > 0 && r.credit < 1) {
            summary.partialRequirements++
          }
          if (r.judged === false) summary.unjudgedRequirements++
        }
        if (
          result.requirements.some(
            (r) => r.kind === "language" && r.judged === false,
          )
        ) {
          summary.languagesMissing++
        }
      }
    } catch (err) {
      // The job stays "new" for the next run. Only the job id and the error's
      // own (fixed-form) message: never the posting or the model's output.
      const reason = safeErrorText(err, MAX_ERROR_CHARS)
      summary.errors.push(`Scoring failed for job ${job.id}: ${reason}`)
    }
  }
  return summary
}

// The readiness gate, then a run: what the route and the script call.
export async function runScoring(opts: { limit?: number } = {}) {
  await assertReady()
  return scoreNewJobs(opts)
}

export function formatSummary(s: ScoreRunSummary): string[] {
  return [
    `Scored: ${s.scored} (shortlisted: ${s.shortlisted})`,
    `Closed: ${s.closed}`,
    `Short descriptions (under ${SHORT_DESCRIPTION} characters): ${s.shortDescriptions}`,
    `Scored with no core item: ${s.noCoreItems}`,
    `Language requirements not judged (add your languages): ${s.languagesMissing}`,
    `Partly covered requirements: ${s.partialRequirements}`,
    `Requirements not judged: ${s.unjudgedRequirements}`,
    `Shortlisted at 4.0 or more: ${s.shortlistedAbove4}`,
    `Errors: ${s.errors.length}`,
    ...s.errors.map((e) => `  ${e}`),
  ]
}
