import { guardRequest } from "@/lib/guard-request"
import { inboxGuard } from "@/lib/inbox/guard"
import { isPlainId } from "@/lib/inbox/ids"
import { acceptSuggestion } from "@/lib/mail/effects"
import { NextResponse } from "next/server"

export const dynamic = "force-dynamic"

type Ctx = { params: Promise<{ id: string }> }

// The owner accepts a pending suggestion. It is judged against the packet's
// status now (forward only, never "applied"): a suggestion that is no longer
// forward is a 409 and nothing changes.
export async function POST(req: Request, { params }: Ctx) {
  const blocked = guardRequest(req)
  if (blocked) return blocked
  const refused = inboxGuard(req)
  if (refused) return refused
  const { id } = await params
  if (!isPlainId(id)) {
    return NextResponse.json({ error: "not_found" }, { status: 404 })
  }
  try {
    const out = await acceptSuggestion(id)
    switch (out.kind) {
      case "accepted":
        return NextResponse.json(
          out.changed
            ? { status: out.status, changed: true }
            : { status: out.status, changed: false, alreadyResolved: true },
        )
      case "already_resolved":
        return NextResponse.json({ alreadyResolved: true })
      case "not_found":
        return NextResponse.json({ error: "not_found" }, { status: 404 })
      case "no_suggestion":
        return NextResponse.json({ error: "no_suggestion" }, { status: 409 })
      case "not_forward":
        return NextResponse.json({ error: "not_forward" }, { status: 409 })
      default:
        return NextResponse.json({ error: "busy" }, { status: 409 })
    }
  } catch {
    // Never the text of the error.
    return NextResponse.json({ error: "failed" }, { status: 500 })
  }
}
