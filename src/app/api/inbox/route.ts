import { isPreparing } from "@/lib/apply/status"
import { guardRequest } from "@/lib/guard-request"
import { groupEvents, toEventRow } from "@/lib/inbox/view"
import { prisma } from "@/lib/prisma"
import { NextResponse } from "next/server"

export const dynamic = "force-dynamic"

// The latest events the groups are made from, and the packets to choose from.
const MAX_EVENTS = 300
const MAX_PACKETS = 500

// The inbox: what mail said, in groups, with the packet each belongs to. Only
// the fields the page shows are returned (no Message-ID, no addresses to, no
// body: none of those is stored beyond the 300-character snippet).
export async function GET(req: Request) {
  const refused = guardRequest(req)
  if (refused) return refused
  const [events, applications, latest] = await Promise.all([
    prisma.emailEvent.findMany({
      orderBy: [{ receivedAt: "desc" }, { id: "desc" }],
      // One more than is shown, to know whether the list was cut.
      take: MAX_EVENTS + 1,
      include: {
        application: {
          select: {
            status: true,
            appliedAt: true,
            manualStatusAt: true,
            job: { select: { company: true, title: true } },
          },
        },
      },
    }),
    prisma.application.findMany({
      orderBy: { createdAt: "desc" },
      take: MAX_PACKETS,
      select: {
        id: true,
        warnings: true,
        job: { select: { company: true, title: true } },
      },
    }),
    prisma.emailEvent.findFirst({
      orderBy: { createdAt: "desc" },
      select: { createdAt: true },
    }),
  ])
  const limited = events.length > MAX_EVENTS
  const now = Date.now()
  const groups = groupEvents(
    events.slice(0, MAX_EVENTS).map((e) => toEventRow(e, now)),
    now,
  )
  return NextResponse.json({
    ...groups,
    limited,
    limit: MAX_EVENTS,
    applications: applications
      .filter((a) => !isPreparing(a))
      .map((a) => ({
        id: a.id,
        company: a.job.company,
        title: a.job.title,
      })),
    // When the newest stored mail was stored: nothing keeps a last-synced time.
    lastStoredAt: latest ? latest.createdAt.toISOString() : null,
  })
}
