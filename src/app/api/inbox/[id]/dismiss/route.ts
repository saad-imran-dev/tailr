import { guardRequest } from "@/lib/guard-request"
import { inboxGuard } from "@/lib/inbox/guard"
import { isPlainId } from "@/lib/inbox/ids"
import { dismissSuggestion } from "@/lib/mail/effects"
import { NextResponse } from "next/server"

export const dynamic = "force-dynamic"

type Ctx = { params: Promise<{ id: string }> }

// The owner turns a pending suggestion down. Doing it again changes nothing.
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
    const out = await dismissSuggestion(id)
    switch (out.kind) {
      case "dismissed":
        return NextResponse.json({ dismissed: true })
      case "already_resolved":
        return NextResponse.json({ alreadyResolved: true })
      case "not_found":
        return NextResponse.json({ error: "not_found" }, { status: 404 })
      case "not_forward":
        return NextResponse.json({ error: "not_forward" }, { status: 409 })
      case "busy":
        return NextResponse.json({ error: "busy" }, { status: 409 })
      default:
        return NextResponse.json({ error: "no_suggestion" }, { status: 409 })
    }
  } catch {
    return NextResponse.json({ error: "failed" }, { status: 500 })
  }
}
