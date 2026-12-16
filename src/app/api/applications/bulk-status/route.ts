import { APPLICATION_STATUSES, isPreparing } from "@/lib/apply/status"
import { lockApplications, setOwnerStatus } from "@/lib/apply/status-change"
import { guardRequest } from "@/lib/guard-request"
import { prisma } from "@/lib/prisma"
import { NextResponse } from "next/server"
import { z } from "zod"

export const dynamic = "force-dynamic"

const MAX_IDS = 200

const bodySchema = z.object({
  ids: z.array(z.string().min(1)).min(1).max(MAX_IDS),
  status: z.enum(APPLICATION_STATUSES),
})

// Sets the same status on several packets. "Applied" is left out: it also sets
// the date and the job's status, which is done one packet at a time. A packet
// that is still being prepared is skipped.
export async function POST(req: Request) {
  const refused = guardRequest(req)
  if (refused) return refused
  let json: unknown
  try {
    json = await req.json()
  } catch {
    return NextResponse.json(
      { error: "A JSON body is required" },
      { status: 400 },
    )
  }
  const parsed = bodySchema.safeParse(json)
  if (!parsed.success) {
    return NextResponse.json(
      { error: `ids (1 to ${MAX_IDS}) and a known status are required` },
      { status: 400 },
    )
  }
  if (parsed.data.status === "applied") {
    return NextResponse.json(
      {
        error:
          "Use Mark applied on the packet page: it also records the date and updates the job",
      },
      { status: 400 },
    )
  }
  // One transaction: the packets are locked and read inside it, so the old
  // status each change is judged against is the one it really replaces.
  const now = new Date()
  const count = await prisma.$transaction(async (tx) => {
    const rows = await lockApplications(tx, parsed.data.ids)
    // A packet that is still being prepared is skipped.
    const targets = rows.filter((r) => !isPreparing(r))
    for (const r of targets)
      await setOwnerStatus(tx, r, parsed.data.status, now)
    return targets.length
  })
  return NextResponse.json({ updated: count })
}
