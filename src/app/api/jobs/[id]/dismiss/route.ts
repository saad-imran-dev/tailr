import { guardRequest } from "@/lib/guard-request"
import { prisma } from "@/lib/prisma"
import { NextResponse } from "next/server"

export const dynamic = "force-dynamic"

export async function POST(
  _req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const refused = guardRequest(_req)
  if (refused) return refused
  const { id } = await params
  // A job that was applied to is a record of what was sent: never dismissed.
  const { count } = await prisma.jobPosting.updateMany({
    where: { id, status: { not: "applied" } },
    data: { status: "dismissed" },
  })
  if (count === 0) {
    const exists = (await prisma.jobPosting.count({ where: { id } })) > 0
    return exists
      ? NextResponse.json(
          { error: "A job that was applied to cannot be dismissed" },
          { status: 409 },
        )
      : NextResponse.json({ error: "Job not found" }, { status: 404 })
  }
  return NextResponse.json({ id, status: "dismissed" })
}
