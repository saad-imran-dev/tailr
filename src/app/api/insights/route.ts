import { guardRequest } from "@/lib/guard-request"
import {
  INSIGHT_DIMENSIONS,
  type InsightDimension,
  MIN_APPLICATIONS,
  computeInsights,
  overallInsights,
  toInsightApp,
} from "@/lib/insights"
import { prisma } from "@/lib/prisma"
import { NextResponse } from "next/server"

export const dynamic = "force-dynamic"

const MAX_APPLICATIONS = 5000

// What the applications say, counted: only the shapes the counting needs (no mail
// text, no address, no packet text). With ?dimension= one dimension, otherwise all.
export async function GET(req: Request) {
  const refused = guardRequest(req)
  if (refused) return refused
  const wanted = new URL(req.url).searchParams.get("dimension")
  if (
    wanted !== null &&
    !(INSIGHT_DIMENSIONS as readonly string[]).includes(wanted)
  ) {
    return NextResponse.json({ error: "unknown_dimension" }, { status: 400 })
  }
  try {
    const [rows, variants, profiles] = await Promise.all([
      prisma.application.findMany({
        where: { appliedAt: { not: null } },
        orderBy: { appliedAt: "desc" },
        take: MAX_APPLICATIONS,
        select: {
          status: true,
          score: true,
          appliedAt: true,
          firstReplyAt: true,
          cvVariantId: true,
          searchProfileId: true,
          job: { select: { source: true, ats: true, location: true } },
          statusChanges: {
            select: { status: true, source: true, reverted: true },
          },
          events: {
            select: {
              receivedAt: true,
              matchedBy: true,
              class: true,
              effect: true,
              resolution: true,
            },
          },
        },
      }),
      prisma.cvVariant.findMany({ select: { id: true, name: true } }),
      prisma.searchProfile.findMany({
        select: { id: true, name: true, jobTypes: true },
      }),
    ])
    const names = {
      variants: new Map(variants.map((v) => [v.id, v.name])),
      profiles: new Map(
        profiles.map((p) => [p.id, { name: p.name, jobTypes: p.jobTypes }]),
      ),
    }
    const apps = rows.map((r) => toInsightApp(r, names))
    const dims = (
      wanted ? [wanted] : [...INSIGHT_DIMENSIONS]
    ) as InsightDimension[]
    return NextResponse.json({
      overall: overallInsights(apps),
      dimensions: Object.fromEntries(
        dims.map((d) => [d, computeInsights(apps, d)]),
      ),
      minApplications: MIN_APPLICATIONS,
    })
  } catch {
    return NextResponse.json({ error: "failed" }, { status: 500 })
  }
}
