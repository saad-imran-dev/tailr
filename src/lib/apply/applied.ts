import type { Application } from "@prisma/client"
import type { MailClass } from "../mail/classify"
import { effectiveStatus, nextStatus } from "../mail/status"
import { prisma } from "../prisma"
import { isPreparing } from "./status"
import { lockPacket, recordChange } from "./status-change"

export type AppliedResult =
  | { kind: "marked"; application: Application }
  | { kind: "unchanged"; application: Application }
  | { kind: "not_found" }
  | { kind: "preparing" }

// Saad says he applied. The packet gets the date, only the first time (a later
// call, or a packet that has moved on to an interview, keeps its first date),
// and the status "applied" only while it is still just prepared: a later status
// is never moved back. The job gets the status "applied". All of it happens in
// one transaction, and the guarded update lets exactly one of two simultaneous
// clicks through.
export async function markApplied(
  id: string,
  clock: () => Date = () => new Date(),
): Promise<AppliedResult> {
  const application = await prisma.application.findUnique({ where: { id } })
  if (!application) return { kind: "not_found" }
  if (isPreparing(application)) return { kind: "preparing" }
  if (application.appliedAt) return { kind: "unchanged", application }

  const marked = await prisma.$transaction(async (tx) => {
    // The packet first (the lock order in status-change.ts).
    await lockPacket(tx, id)
    const at = clock()
    const { count } = await tx.application.updateMany({
      where: { id, appliedAt: null },
      data: { appliedAt: at },
    })
    if (count === 0) return false
    // Only a packet that is still "prepared" becomes "applied". One that mail or
    // the owner has already moved on keeps its later status: the date is the
    // fact that is new.
    const moved = await tx.application.updateMany({
      where: { id, status: "prepared" },
      data: { status: "applied" },
    })
    // Written down, so the history says when the owner applied.
    if (moved.count === 1) await recordChange(tx, id, "applied", "owner")
    await tx.jobPosting.update({
      where: { id: application.jobId },
      data: { status: "applied" },
    })
    // A reply the alias found before the owner marked the packet applied was
    // not counted (nothing moves a packet that was not applied to). It is a
    // reply all the same: the first reply is dated the day applied is recorded,
    // never before it.
    const reply = await tx.emailEvent.findFirst({
      where: {
        applicationId: id,
        // Found by the alias, or placed by the owner.
        matchedBy: { in: ["alias", "manual"] },
        class: { notIn: ["acknowledgement", "other"] },
      },
      orderBy: { receivedAt: "asc" },
      select: { receivedAt: true },
    })
    if (reply) {
      await tx.application.updateMany({
        where: { id, firstReplyAt: null },
        data: { firstReplyAt: at },
      })
    }
    // A reply by the alias that came before the click did nothing (nothing moves
    // a packet that was not applied to). Now that it is applied, each such reply
    // becomes a pending suggestion, if the status it asks for is ahead of the
    // packet's: the owner decides, as with any other suggestion.
    const before = await tx.emailEvent.findMany({
      where: {
        applicationId: id,
        matchedBy: "alias",
        effect: "none",
        receivedAt: { lt: at },
        class: { notIn: ["acknowledgement", "other"] },
      },
      select: { id: true, class: true },
    })
    const current = effectiveStatus(
      moved.count === 1 ? "applied" : application.status,
      application.manualStatusAt !== null,
    )
    for (const e of before) {
      const target = nextStatus(current, e.class as MailClass)
      if (target === current) continue
      await tx.emailEvent.update({
        where: { id: e.id },
        data: {
          effect: "suggested",
          resolution: "pending",
          suggestedStatus: target,
        },
      })
    }
    return true
  })
  const fresh =
    (await prisma.application.findUnique({ where: { id } })) ?? application
  return { kind: marked ? "marked" : "unchanged", application: fresh }
}
