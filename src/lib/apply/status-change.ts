import { STATUS_RANK } from "@/lib/mail/status"
import type { Prisma } from "@prisma/client"

type Tx = Prisma.TransactionClient

// Every status a packet reached is written down with who put it there, so the
// insights can count what really happened: what mail changed, what the owner
// accepted, and what the owner set by hand.
export function recordChange(
  tx: Tx,
  applicationId: string,
  status: string,
  source: "owner" | "mail",
  eventId?: string,
) {
  return tx.statusChange.create({
    data: { applicationId, status, source, eventId: eventId ?? null },
  })
}

// The owner set the status by hand. It is recorded; and when it is BELOW a status
// that a mail applied, that mail was wrong (a spoof, a misread): its rows and
// events are marked reverted, and the first reply is cleared if it came only from
// those mails.
export async function recordOwnerStatus(
  tx: Tx,
  applicationId: string,
  status: string,
): Promise<void> {
  await recordChange(tx, applicationId, status, "owner")
  const rank = STATUS_RANK[status]
  if (rank === undefined) return

  const rows = await tx.statusChange.findMany({
    where: { applicationId, source: "mail", reverted: false },
    select: { id: true, status: true, eventId: true },
  })
  const above = rows.filter((r) => (STATUS_RANK[r.status] ?? -1) > rank)
  if (above.length === 0) return
  await tx.statusChange.updateMany({
    where: { id: { in: above.map((r) => r.id) } },
    data: { reverted: true },
  })
  const eventIds = above.flatMap((r) => (r.eventId ? [r.eventId] : []))
  if (eventIds.length === 0) return
  const events = await tx.emailEvent.findMany({
    where: { id: { in: eventIds } },
    select: { id: true, class: true },
  })
  await tx.emailEvent.updateMany({
    where: { id: { in: eventIds } },
    data: { effect: "reverted" },
  })
  const wasReply = events.some(
    (e) => e.class !== "acknowledgement" && e.class !== "other",
  )
  if (!wasReply) return
  // Another reply by the alias (or one the owner placed) keeps the first reply.
  const other = await tx.emailEvent.findFirst({
    where: {
      applicationId,
      matchedBy: { in: ["alias", "manual"] },
      class: { notIn: ["acknowledgement", "other"] },
      effect: { not: "reverted" },
    },
    select: { id: true },
  })
  if (!other) {
    await tx.application.update({
      where: { id: applicationId },
      data: { firstReplyAt: null },
    })
  }
}
