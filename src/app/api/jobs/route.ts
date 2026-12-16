import { guardRequest } from "@/lib/guard-request"
import { prisma } from "@/lib/prisma"
import { profileReadiness } from "@/lib/readiness"
import { type NextRequest, NextResponse } from "next/server"

export const dynamic = "force-dynamic"

const STATUSES = [
  "new",
  "filtered_out",
  "scored",
  "shortlisted",
  "dismissed",
  "applied",
]
const MAX_JOBS = 200
const MAX_Q_CHARS = 100
const LIST_DESCRIPTION_CHARS = 600

// A list does not need the whole description (up to 100,000 characters a row).
const clip = <T extends { description?: string }>(job: T) => {
  const description = job.description ?? ""
  return {
    ...job,
    description: description.slice(0, LIST_DESCRIPTION_CHARS),
    descriptionTruncated: description.length > LIST_DESCRIPTION_CHARS,
  }
}

// % and _ are LIKE wildcards: searched as plain characters.
const escapeLike = (text: string) => text.replace(/[\\%_]/g, "\\$&")

export async function GET(req: NextRequest) {
  const refused = guardRequest(req)
  if (refused) return refused
  const params = req.nextUrl.searchParams
  const status = params.get("status") || "shortlisted"
  if (!STATUSES.includes(status)) {
    return NextResponse.json({ error: "Unknown status" }, { status: 400 })
  }
  const minScoreParam = params.get("minScore")
  const minScore = minScoreParam === null ? null : Number(minScoreParam)
  if (
    minScore !== null &&
    (minScoreParam === "" ||
      !Number.isFinite(minScore) ||
      minScore < 1 ||
      minScore > 5)
  ) {
    return NextResponse.json(
      { error: "minScore must be a number from 1 to 5" },
      { status: 400 },
    )
  }

  const { ready, missing } = await profileReadiness()
  if (!ready) return NextResponse.json({ ready, missing, jobs: [] })

  const profileId = params.get("profileId")
  const q = params.get("q")?.trim().slice(0, MAX_Q_CHARS)
  const needle = q ? escapeLike(q) : ""
  const jobs = await prisma.jobPosting.findMany({
    where: {
      status,
      ...(profileId ? { searchProfileId: profileId } : {}),
      ...(minScore !== null ? { score: { score: { gte: minScore } } } : {}),
      ...(needle
        ? {
            OR: [
              { title: { contains: needle, mode: "insensitive" as const } },
              { company: { contains: needle, mode: "insensitive" as const } },
              { location: { contains: needle, mode: "insensitive" as const } },
            ],
          }
        : {}),
    },
    include: { score: true },
    // Best score first for the shortlist. Other lists hold jobs with no score
    // (new, filtered out), which a score order would put first: newest first. The
    // id is the last key, so equal rows keep a stable order and a stable cut.
    orderBy:
      status === "shortlisted"
        ? [{ score: { score: "desc" } }, { fetchedAt: "desc" }, { id: "asc" }]
        : [{ fetchedAt: "desc" }, { id: "asc" }],
    take: MAX_JOBS,
  })
  return NextResponse.json({ ready, missing, jobs: jobs.map(clip) })
}
