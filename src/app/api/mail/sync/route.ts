import { SYNC_ACTION, hasAction } from "@/lib/action-header"
import { guardRequest } from "@/lib/guard-request"
import { isLocalRequest } from "@/lib/local-request"
import { MailError } from "@/lib/mail/imap"
import { syncMailbox } from "@/lib/mail/sync"
import { NextResponse } from "next/server"

export const dynamic = "force-dynamic"

// Reads the mailbox once and returns counts, never mail text. Only from this
// machine (see isLocalRequest): the route opens the mailbox with the saved
// password. A failure is a code and a fixed message; nothing the server or a
// mail said is passed on.
export async function POST(req: Request) {
  const refused = guardRequest(req)
  if (refused) return refused
  // First of all: only a request that carries the action header (the page, or a
  // command of the owner's) goes any further.
  if (!hasAction(req, SYNC_ACTION)) {
    return NextResponse.json(
      { error: "action_header_required" },
      { status: 403 },
    )
  }
  if (!isLocalRequest(req)) {
    return NextResponse.json({ error: "local_only" }, { status: 403 })
  }
  try {
    return NextResponse.json(await syncMailbox({ env: process.env }))
  } catch (err) {
    if (!(err instanceof MailError)) {
      return NextResponse.json({ error: "sync_failed" }, { status: 500 })
    }
    const status =
      err.code === "sync_busy"
        ? 409
        : /^(imap_env_|mailbox_env_|imap_folder_not_allowed)/.test(err.code)
          ? 400
          : 502
    return NextResponse.json(
      { error: err.code, message: err.message },
      { status },
    )
  }
}
