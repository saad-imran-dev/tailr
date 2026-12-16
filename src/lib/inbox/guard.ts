import { SYNC_ACTION, hasAction } from "@/lib/action-header"
import { isLocalRequest } from "@/lib/local-request"
import { NextResponse } from "next/server"

// The routes that change a packet from the inbox take the same guard as the sync
// route: the action header (this app's page sets it) and a local request. Null
// means go on.
export function inboxGuard(req: Request): NextResponse | null {
  if (!hasAction(req, SYNC_ACTION)) {
    return NextResponse.json(
      { error: "action_header_required" },
      { status: 403 },
    )
  }
  if (!isLocalRequest(req)) {
    return NextResponse.json({ error: "local_only" }, { status: 403 })
  }
  return null
}
