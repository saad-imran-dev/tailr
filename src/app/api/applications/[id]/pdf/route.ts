import {
  RerenderError,
  type RerenderErrorCode,
  rerenderPdf,
} from "@/lib/apply/rerender"
import { guardRequest } from "@/lib/guard-request"
import { NextResponse } from "next/server"

export const dynamic = "force-dynamic"
export const runtime = "nodejs"
export const maxDuration = 60

const STATUS: Record<RerenderErrorCode, number> = {
  not_found: 404,
  preparing: 409,
  no_variant: 400,
  no_profile: 400,
  render_failed: 500,
  has_pdf: 409,
  applied: 409,
  busy: 409,
}

// What forcing would replace: the owner may decide to.
const FORCEABLE = new Set<RerenderErrorCode>(["has_pdf", "applied"])

// Makes the packet's PDF again, from what is stored.
export async function POST(
  req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const refused = guardRequest(req)
  if (refused) return refused
  const { id } = await params
  // The body is optional; only { force: true } forces.
  const body = await req.json().catch(() => null)
  const force = (body as { force?: unknown } | null)?.force === true
  try {
    return NextResponse.json(await rerenderPdf(id, { force }))
  } catch (err) {
    if (err instanceof RerenderError) {
      return NextResponse.json(
        {
          error: err.message,
          ...(err.code === "preparing" ? { preparing: true } : {}),
          ...(FORCEABLE.has(err.code) ? { needsForce: true } : {}),
        },
        { status: STATUS[err.code] },
      )
    }
    // Only the kind of failure: the message can carry connection details.
    console.error(
      "[/api/applications/pdf] failed:",
      err instanceof Error ? err.name : "unknown",
    )
    return NextResponse.json(
      { error: "Making the PDF again failed" },
      { status: 500 },
    )
  }
}
