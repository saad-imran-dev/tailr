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

export async function GET(req: NextRequest) {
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
  const q = params.get("q")?.trim()
  const jobs = await prisma.jobPosting.findMany({
    where: {
      status,
      ...(profileId ? { searchProfileId: profileId } : {}),
      ...(minScore !== null ? { score: { score: { gte: minScore } } } : {}),
      ...(q
        ? {
            OR: [
              { title: { contains: q, mode: "insensitive" as const } },
              { company: { contains: q, mode: "insensitive" as const } },
              { location: { contains: q, mode: "insensitive" as const } },
            ],
          }
        : {}),
    },
    include: { score: true },
    orderBy: [{ score: { score: "desc" } }, { fetchedAt: "desc" }],
    take: MAX_JOBS,
  })
  return NextResponse.json({ ready, missing, jobs })
}
