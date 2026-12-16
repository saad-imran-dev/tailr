import {
  RerenderError,
  type RerenderErrorCode,
  rerenderPdf,
} from "@/lib/apply/rerender"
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
}

// Makes the packet's PDF again, from what is stored.
export async function POST(
  _req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params
  try {
    return NextResponse.json(await rerenderPdf(id))
  } catch (err) {
    if (err instanceof RerenderError) {
      return NextResponse.json(
        {
          error: err.message,
          ...(err.code === "preparing" ? { preparing: true } : {}),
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
