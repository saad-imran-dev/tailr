import { guardRequest } from "@/lib/guard-request"
import { assignEvent } from "@/lib/inbox/assign"
import { inboxGuard } from "@/lib/inbox/guard"
import { isPlainId } from "@/lib/inbox/ids"
import { NextResponse } from "next/server"

export const dynamic = "force-dynamic"

type Ctx = { params: Promise<{ id: string }> }

// The owner says a mail with no packet belongs to one. The status moves only
// forward and never to "applied"; a rejection or an offer stays a suggestion.
export async function POST(req: Request, { params }: Ctx) {
  const blocked = guardRequest(req)
  if (blocked) return blocked
  const refused = inboxGuard(req)
  if (refused) return refused
  const { id } = await params
  if (!isPlainId(id)) {
    return NextResponse.json({ error: "not_found" }, { status: 404 })
  }
  let body: unknown
  try {
    body = await req.json()
  } catch {
    return NextResponse.json({ error: "bad_request" }, { status: 400 })
  }
  const applicationId = (body as { applicationId?: unknown } | null)
    ?.applicationId
  if (!isPlainId(applicationId)) {
    return NextResponse.json({ error: "bad_request" }, { status: 400 })
  }
  try {
    const out = await assignEvent(id, applicationId)
    switch (out.kind) {
      case "assigned":
        return NextResponse.json({
          status: out.status,
          changed: out.changed,
          suggested: out.suggested,
        })
      case "event_not_found":
      case "application_not_found":
        return NextResponse.json({ error: out.kind }, { status: 404 })
      default:
        return NextResponse.json({ error: out.kind }, { status: 409 })
    }
  } catch {
    return NextResponse.json({ error: "failed" }, { status: 500 })
  }
}
