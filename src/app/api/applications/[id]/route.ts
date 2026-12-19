import { markApplied } from "@/lib/apply/applied"
import { isApplicationStatus, isPreparing } from "@/lib/apply/status"
import { lockApplications, setOwnerStatus } from "@/lib/apply/status-change"
import { guardRequest } from "@/lib/guard-request"
import { prisma } from "@/lib/prisma"
import { NextResponse } from "next/server"

export const dynamic = "force-dynamic"

type Ctx = { params: Promise<{ id: string }> }

export async function GET(_req: Request, { params }: Ctx) {
  const refused = guardRequest(_req)
  if (refused) return refused
  const { id } = await params
  const application = await prisma.application.findUnique({
    where: { id },
    include: {
      job: {
        select: {
          company: true,
          title: true,
          url: true,
          applyUrl: true,
          source: true,
          ats: true,
          location: true,
        },
      },
    },
  })
  if (!application) {
    return NextResponse.json(
      { error: "Application not found" },
      { status: 404 },
    )
  }
  const variant = application.cvVariantId
    ? await prisma.cvVariant.findMany({
        where: { id: application.cvVariantId },
        select: { id: true, name: true },
      })
    : []
  return NextResponse.json({
    ...application,
    variantName: variant[0]?.name ?? null,
    preparing: isPreparing(application),
    hasPdf: application.pdfPath !== null,
  })
}

export async function PUT(req: Request, { params }: Ctx) {
  const refused = guardRequest(req)
  if (refused) return refused
  const { id } = await params
  let body: unknown
  try {
    body = await req.json()
  } catch {
    return NextResponse.json(
      { error: "A JSON body is required" },
      { status: 400 },
    )
  }
  const status = (body as { status?: unknown } | null)?.status
  if (!isApplicationStatus(status)) {
    return NextResponse.json({ error: "Unknown status" }, { status: 400 })
  }

  // "Applied" also sets the date and the job's status: the same rule as the
  // button, so the two cannot disagree.
  if (status === "applied") {
    const result = await markApplied(id)
    if (result.kind === "not_found") {
      return NextResponse.json(
        { error: "Application not found" },
        { status: 404 },
      )
    }
    if (result.kind === "preparing") {
      return NextResponse.json(
        { error: "This packet is still being prepared", preparing: true },
        { status: 409 },
      )
    }
    // A packet that was applied to before keeps its date. If mail (or anything
    // else) moved it on, this is the owner's way back to "applied": the status
    // is set, and marked as theirs so mail only suggests after it.
    if (
      result.kind === "unchanged" &&
      result.application.status !== "applied"
    ) {
      const back = await prisma.$transaction(async (tx) => {
        const [cur] = await lockApplications(tx, [id])
        return cur ? setOwnerStatus(tx, cur, "applied") : null
      })
      if (!back) {
        return NextResponse.json(
          { error: "Application not found" },
          { status: 404 },
        )
      }
      return NextResponse.json({ ...back, alreadyApplied: false })
    }
    // Already "applied": nothing changed, and the page is told so.
    return NextResponse.json({
      ...result.application,
      alreadyApplied: result.kind === "unchanged",
    })
  }

  const existing = await prisma.application.findUnique({ where: { id } })
  if (!existing) {
    return NextResponse.json(
      { error: "Application not found" },
      { status: 404 },
    )
  }
  if (isPreparing(existing)) {
    return NextResponse.json(
      { error: "This packet is still being prepared", preparing: true },
      { status: 409 },
    )
  }
  // The old status is read again inside the transaction, under a lock.
  const updated = await prisma.$transaction(async (tx) => {
    const [cur] = await lockApplications(tx, [id])
    return cur ? setOwnerStatus(tx, cur, status) : null
  })
  if (!updated) {
    return NextResponse.json(
      { error: "Application not found" },
      { status: 404 },
    )
  }
  return NextResponse.json(updated)
}
