import { STATUS_RANK } from "@/lib/mail/status"
import type { Prisma } from "@prisma/client"

type Tx = Prisma.TransactionClient

// LOCK ORDER. Every writer that touches a packet and its mail events or history
// rows takes the PACKET row first (lockPacket: FOR NO KEY UPDATE, which does not
// conflict with the foreign keys of the event and history rows), then the event
// and history rows. With one order there is no deadlock (Postgres 40P01), and
// the writers run one after the other on the same packet: recordMail,
// acceptSuggestion, dismissSuggestion, assignEvent, markApplied, the owner's
// changes (setOwnerStatus, recordOwnerStatus) and bulk-status, which locks its
// packets in id order (lockApplications). A writer that breaks the order makes
// the real-database concurrency steps of scripts/e2e-check.ts fail.
export async function lockPacket(tx: Tx, applicationId: string): Promise<void> {
  await tx.$queryRaw`SELECT id FROM "Application" WHERE id = ${applicationId} FOR NO KEY UPDATE`
}

const SWAP: Record<string, string> = { offer: "rejected", rejected: "offer" }

// Does moving a packet TO `status` take back a live change to `old`? A change
// above the new status is undone (the owner moved back); an offer and a
// rejection replace each other; an owner "no_response" means no reply, so every
// change above "applied" is undone. A move to a status that is not below
// (an interview, then a rejection) takes nothing back, and "withdrawn" has no
// rank and takes nothing back: an interview before it did happen.
function supersedes(status: string, old: string): boolean {
  if (SWAP[status] === old) return true
  const oldRank = STATUS_RANK[old]
  if (oldRank === undefined) return false
  if (status === "no_response") return oldRank > (STATUS_RANK.applied as number)
  const rank = STATUS_RANK[status]
  return rank !== undefined && oldRank > rank
}

type Live = {
  id: string
  status: string
  source: string
  eventId: string | null
}

// The changes are marked reverted, their mail events too, and the first reply is
// cleared when it came only from those events.
async function revertRows(tx: Tx, applicationId: string, rows: Live[]) {
  if (rows.length === 0) return
  await tx.statusChange.updateMany({
    where: { id: { in: rows.map((r) => r.id) } },
    data: { reverted: true },
  })
  const eventIds = rows.flatMap((r) => (r.eventId ? [r.eventId] : []))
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

const liveRows = (tx: Tx, applicationId: string): Promise<Live[]> =>
  tx.statusChange.findMany({
    where: { applicationId, reverted: false },
    select: { id: true, status: true, source: true, eventId: true },
  })

// Every status a packet reached is written down with who put it there, so the
// insights can count what really happened. A mail's offer or rejection replaces
// the other one if that was live.
export async function recordChange(
  tx: Tx,
  applicationId: string,
  status: string,
  source: "owner" | "mail",
  eventId?: string,
) {
  // One live row per (status, source, event): the packet is locked by the
  // caller, so a check before the insert is enough.
  const same = await tx.statusChange.findFirst({
    where: {
      applicationId,
      status,
      source,
      eventId: eventId ?? null,
      reverted: false,
    },
    select: { id: true },
  })
  if (same) return same
  const swapped = SWAP[status]
  if (source === "mail" && swapped) {
    const live = await liveRows(tx, applicationId)
    await revertRows(
      tx,
      applicationId,
      live.filter((r) => r.status === swapped),
    )
  }
  return tx.statusChange.create({
    data: { applicationId, status, source, eventId: eventId ?? null },
  })
}

// The packets of one change, read under a row lock INSIDE the transaction: the
// old status the change is judged against cannot move under it, and 20 requests
// for the same status leave one row (the others see the status already set).
export async function lockApplications(
  tx: Tx,
  ids: string[],
): Promise<
  { id: string; status: string; warnings: string[]; appliedAt: Date | null }[]
> {
  const rows = await tx.$queryRaw<
    {
      id: string
      status: string
      warnings: string[] | null
      appliedAt: Date | null
    }[]
  >`SELECT id, status, warnings, "appliedAt" FROM "Application" WHERE id = ANY(${ids}) ORDER BY id FOR NO KEY UPDATE`
  return rows.map((r) => ({ ...r, warnings: r.warnings ?? [] }))
}

// The owner's own change of status: the packet is updated (and marked as theirs,
// so mail only suggests after it) and, when the status really changed, written
// down. `current` is what lockApplications returned.
export async function setOwnerStatus(
  tx: Tx,
  current: { id: string; status: string },
  status: string,
  now: Date = new Date(),
) {
  const row = await tx.application.update({
    where: { id: current.id },
    data: { status, manualStatusAt: now },
  })
  if (current.status !== status) {
    await recordOwnerStatus(tx, current.id, status)
  }
  return row
}

// The owner set the status by hand. It is recorded once (not again while a live
// row of theirs already says it), and every live change it takes back, theirs or
// a mail's, is reverted.
export async function recordOwnerStatus(
  tx: Tx,
  applicationId: string,
  status: string,
): Promise<void> {
  await lockPacket(tx, applicationId)
  const live = await liveRows(tx, applicationId)
  if (!live.some((r) => r.source === "owner" && r.status === status)) {
    await recordChange(tx, applicationId, status, "owner")
  }
  await revertRows(
    tx,
    applicationId,
    live.filter((r) => supersedes(status, r.status)),
  )
}
