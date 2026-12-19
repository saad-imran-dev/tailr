import { isPreparing } from "@/lib/apply/status"
import { lockPacket, recordChange } from "@/lib/apply/status-change"
import type { MailClass } from "@/lib/mail/classify"
import {
  classSource,
  effectiveStatus,
  isReply,
  planStatusChange,
} from "@/lib/mail/status"
import { prisma } from "@/lib/prisma"

export type AssignResult =
  | {
      kind: "assigned"
      // The status set now, or the one waiting for the owner's confirmation.
      status: string | null
      changed: boolean
      suggested: string | null
    }
  | { kind: "event_not_found" }
  | { kind: "application_not_found" }
  | { kind: "preparing" }
  | { kind: "already_assigned" }

const MAX_TRIES = 3

// The first reply is kept between the day the owner applied and now.
function clamp(receivedAt: Date, appliedAt: Date, now: Date): Date {
  return new Date(
    Math.min(
      Math.max(receivedAt.getTime(), appliedAt.getTime()),
      now.getTime(),
    ),
  )
}

// The owner says this mail belongs to this packet. The link is theirs
// ("manual"), the status moves only forward and never to "applied", and a
// rejection or an offer is left as a suggestion for them to accept (the app
// never decides those by itself, and an assignment is not an acceptance). A
// packet that was not applied to only gets the link.
export async function assignEvent(
  eventId: string,
  applicationId: string,
  clock: () => Date = () => new Date(),
): Promise<AssignResult> {
  return prisma.$transaction(async (tx) => {
    // The packet first (the lock order in status-change.ts), then the event.
    await lockPacket(tx, applicationId)
    const event = await tx.emailEvent.findUnique({ where: { id: eventId } })
    if (!event) return { kind: "event_not_found" } as const
    const first = await tx.application.findUnique({
      where: { id: applicationId },
      select: {
        status: true,
        appliedAt: true,
        firstReplyAt: true,
        manualStatusAt: true,
        warnings: true,
      },
    })
    if (!first) return { kind: "application_not_found" } as const
    if (isPreparing(first)) return { kind: "preparing" } as const
    if (event.applicationId !== null)
      return { kind: "already_assigned" } as const

    const claim = await tx.emailEvent.updateMany({
      where: { id: eventId, applicationId: null },
      data: { applicationId, matchedBy: "manual" },
    })
    if (claim.count === 0) return { kind: "already_assigned" } as const
    if (first.appliedAt === null) {
      return {
        kind: "assigned",
        status: null,
        changed: false,
        suggested: null,
      } as const
    }

    const cls = event.class as MailClass
    let status: string | null = null
    let suggested: string | null = null
    let current = first
    for (let attempt = 0; attempt < MAX_TRIES; attempt++) {
      // The same policy as the sync, with the owner's choice standing in for the
      // alias: a status is set only for a rule-read, clean, automatic class on a
      // packet whose status the owner has not set by hand. Anything else (a
      // model's reading, a mail with a rejection phrase next to it, a rejection,
      // an offer) becomes a pending suggestion.
      const source = classSource(event.confidence)
      const plan = planStatusChange({
        current: effectiveStatus(
          current.status,
          current.manualStatusAt !== null,
        ),
        cls,
        how: "alias",
        source,
        applied: true,
        conflict: event.conflict === true,
        manual: current.manualStatusAt !== null,
      })
      if (!plan.apply) {
        if (!plan.suggest) break
        suggested = plan.suggest
        await tx.emailEvent.update({
          where: { id: eventId },
          data: {
            effect: "suggested",
            suggestedStatus: plan.suggest,
            resolution: "pending",
          },
        })
        break
      }
      const target = plan.apply
      const { count } = await tx.application.updateMany({
        where: { id: applicationId, status: current.status },
        // Moved by a mail the owner placed: no longer their own setting.
        data: { status: target, manualStatusAt: null },
      })
      if (count === 1) {
        status = target
        await recordChange(tx, applicationId, target, "mail", eventId)
        await tx.emailEvent.update({
          where: { id: eventId },
          data: { effect: "applied" },
        })
        break
      }
      // The packet moved meanwhile: look again.
      const again = await tx.application.findUnique({
        where: { id: applicationId },
        select: {
          status: true,
          appliedAt: true,
          firstReplyAt: true,
          manualStatusAt: true,
          warnings: true,
        },
      })
      if (!again) break
      current = again
    }

    if (isReply(cls) && first.firstReplyAt === null) {
      await tx.application.updateMany({
        where: { id: applicationId, firstReplyAt: null },
        data: {
          firstReplyAt: clamp(event.receivedAt, first.appliedAt, clock()),
        },
      })
    }
    return {
      kind: "assigned",
      status,
      changed: status !== null,
      suggested,
    } as const
  })
}
