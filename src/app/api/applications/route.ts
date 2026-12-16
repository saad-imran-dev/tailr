import { isApplicationStatus, isPreparing } from "@/lib/apply/status"
import { guardRequest } from "@/lib/guard-request"
import { prisma } from "@/lib/prisma"
import { type NextRequest, NextResponse } from "next/server"

export const dynamic = "force-dynamic"

const MAX_ROWS = 500

// The list needs the shape of each packet, not its texts: those are read one
// packet at a time.
export async function GET(req: NextRequest) {
  const refused = guardRequest(req)
  if (refused) return refused
  const status = req.nextUrl.searchParams.get("status")
  if (status && !isApplicationStatus(status)) {
    return NextResponse.json({ error: "Unknown status" }, { status: 400 })
  }
  const applications = await prisma.application.findMany({
    where: status ? { status } : {},
    orderBy: { createdAt: "desc" },
    take: MAX_ROWS,
    include: {
      job: {
        select: {
          company: true,
          title: true,
          url: true,
          source: true,
          ats: true,
        },
      },
    },
  })

  const variantIds = [
    ...new Set(
      applications.flatMap((a) => (a.cvVariantId ? [a.cvVariantId] : [])),
    ),
  ]
  const variants = variantIds.length
    ? await prisma.cvVariant.findMany({
        where: { id: { in: variantIds } },
        select: { id: true, name: true },
      })
    : []
  const names = new Map(variants.map((v) => [v.id, v.name]))

  return NextResponse.json(
    applications.map((a) => ({
      id: a.id,
      jobId: a.jobId,
      status: a.status,
      score: a.score,
      alias: a.alias,
      appliedAt: a.appliedAt,
      firstReplyAt: a.firstReplyAt,
      createdAt: a.createdAt,
      cvVariantId: a.cvVariantId,
      variantName: a.cvVariantId ? (names.get(a.cvVariantId) ?? null) : null,
      warnings: a.warnings,
      preparing: isPreparing(a),
      hasPdf: a.pdfPath !== null,
      job: a.job,
    })),
  )
}
