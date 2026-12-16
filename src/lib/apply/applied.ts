import type { Application } from "@prisma/client"
import { prisma } from "../prisma"
import { isPreparing } from "./status"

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
    const at = clock()
    const { count } = await tx.application.updateMany({
      where: { id, appliedAt: null },
      data: { appliedAt: at },
    })
    if (count === 0) return false
    // Only a packet that is still "prepared" becomes "applied". One that mail or
    // the owner has already moved on keeps its later status: the date is the
    // fact that is new.
    await tx.application.updateMany({
      where: { id, status: "prepared" },
      data: { status: "applied" },
    })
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
    return true
  })
  const fresh =
    (await prisma.application.findUnique({ where: { id } })) ?? application
  return { kind: marked ? "marked" : "unchanged", application: fresh }
}
