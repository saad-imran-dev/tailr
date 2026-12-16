import type { Application } from "@prisma/client"
import { prisma } from "../prisma"
import { isPreparing } from "./status"

export type AppliedResult =
  | { kind: "marked"; application: Application }
  | { kind: "unchanged"; application: Application }
  | { kind: "not_found" }
  | { kind: "preparing" }

// Saad says he applied. The packet gets the status and the date (only the first
// time: a later call, or a packet that has moved on to an interview, keeps its
// first date) and the job gets the status "applied", in one transaction. The
// guarded update lets exactly one of two simultaneous clicks through.
export async function markApplied(
  id: string,
  clock: () => Date = () => new Date(),
): Promise<AppliedResult> {
  const application = await prisma.application.findUnique({ where: { id } })
  if (!application) return { kind: "not_found" }
  if (isPreparing(application)) return { kind: "preparing" }
  if (application.appliedAt) return { kind: "unchanged", application }

  const marked = await prisma.$transaction(async (tx) => {
    const { count } = await tx.application.updateMany({
      where: { id, appliedAt: null },
      data: { status: "applied", appliedAt: clock() },
    })
    if (count === 0) return false
    await tx.jobPosting.update({
      where: { id: application.jobId },
      data: { status: "applied" },
    })
    return true
  })
  const fresh =
    (await prisma.application.findUnique({ where: { id } })) ?? application
  return { kind: marked ? "marked" : "unchanged", application: fresh }
}
