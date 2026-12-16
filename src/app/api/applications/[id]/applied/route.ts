import { markApplied } from "@/lib/apply/applied"
import { guardRequest } from "@/lib/guard-request"
import { NextResponse } from "next/server"

export const dynamic = "force-dynamic"

export async function POST(
  _req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const refused = guardRequest(_req)
  if (refused) return refused
  const { id } = await params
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
  // "marked" the first time, "unchanged" after: the same answer.
  return NextResponse.json(result.application)
}
