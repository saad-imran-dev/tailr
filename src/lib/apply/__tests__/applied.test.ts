import { beforeEach, describe, expect, it, vi } from "vitest"

const { prismaMock } = vi.hoisted(() => ({
  prismaMock: {
    application: { findUnique: vi.fn(), updateMany: vi.fn(), update: vi.fn() },
    jobPosting: { update: vi.fn() },
    emailEvent: { findFirst: vi.fn() },
    $transaction: vi.fn(),
  },
}))
vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }))

import { markApplied } from "../applied"
import { PREPARING_MARKER } from "../status"

const NOW = new Date("2026-12-16T12:00:00Z")
const app = (over: Record<string, unknown> = {}) => ({
  id: "a1",
  jobId: "j1",
  status: "prepared",
  appliedAt: null,
  warnings: [],
  ...over,
})

beforeEach(() => {
  vi.clearAllMocks()
  // The transaction runs its steps against the same fake.
  prismaMock.$transaction.mockImplementation(
    async (fn: (tx: typeof prismaMock) => unknown) => fn(prismaMock),
  )
  prismaMock.application.updateMany.mockResolvedValue({ count: 1 })
  prismaMock.jobPosting.update.mockResolvedValue({})
  prismaMock.emailEvent.findFirst.mockResolvedValue(null)
})

describe("markApplied", () => {
  it("sets the status and the date, and the job's status, once", async () => {
    prismaMock.application.findUnique
      .mockResolvedValueOnce(app())
      .mockResolvedValueOnce(app({ status: "applied", appliedAt: NOW }))
    const out = await markApplied("a1", () => NOW)
    expect(out).toMatchObject({ kind: "marked" })
    // The date is set first (once); the status only moves a packet that is
    // still only "prepared".
    expect(prismaMock.application.updateMany).toHaveBeenCalledWith({
      where: { id: "a1", appliedAt: null },
      data: { appliedAt: NOW },
    })
    expect(prismaMock.application.updateMany).toHaveBeenCalledWith({
      where: { id: "a1", status: "prepared" },
      data: { status: "applied" },
    })
    expect(prismaMock.jobPosting.update).toHaveBeenCalledTimes(1)
    expect(prismaMock.jobPosting.update).toHaveBeenCalledWith({
      where: { id: "j1" },
      data: { status: "applied" },
    })
  })

  it("a packet that was applied before is returned as it is: no date change, no job update", async () => {
    const first = new Date("2026-12-01T09:00:00Z")
    prismaMock.application.findUnique.mockResolvedValue(
      app({ status: "interview", appliedAt: first }),
    )
    const out = await markApplied("a1", () => NOW)
    expect(out).toMatchObject({ kind: "unchanged" })
    expect(prismaMock.application.updateMany).not.toHaveBeenCalled()
    expect(prismaMock.jobPosting.update).not.toHaveBeenCalled()
    expect(prismaMock.application.update).not.toHaveBeenCalled()
  })

  it("does not mark the status as the owner's own correction: 'Mark applied' is where mail starts from, so the first acknowledgement can still apply by itself", async () => {
    prismaMock.application.findUnique
      .mockResolvedValueOnce(app())
      .mockResolvedValueOnce(app({ status: "applied", appliedAt: NOW }))
    await markApplied("a1", () => NOW)
    for (const call of prismaMock.application.updateMany.mock.calls) {
      expect(call[0].data).not.toHaveProperty("manualStatusAt")
    }
  })

  it("picks up the first reply from a reply that was already linked (a mail that came before the click): the date of the click, no earlier", async () => {
    prismaMock.application.findUnique
      .mockResolvedValueOnce(app())
      .mockResolvedValueOnce(app({ status: "applied", appliedAt: NOW }))
    prismaMock.emailEvent.findFirst.mockResolvedValue({
      receivedAt: new Date("2026-12-10T09:00:00Z"),
    })
    await markApplied("a1", () => NOW)
    // Only a reply the alias found (not an acknowledgement, not "other"), the
    // earliest one.
    expect(prismaMock.emailEvent.findFirst).toHaveBeenCalledWith({
      where: {
        applicationId: "a1",
        // Found by the alias, or placed by the owner.
        matchedBy: { in: ["alias", "manual"] },
        class: { notIn: ["acknowledgement", "other"] },
      },
      orderBy: { receivedAt: "asc" },
      select: { receivedAt: true },
    })
    expect(prismaMock.application.updateMany).toHaveBeenCalledWith({
      where: { id: "a1", firstReplyAt: null },
      data: { firstReplyAt: NOW },
    })
  })

  it("sets no first reply when no reply is linked, and not for a packet that was applied before", async () => {
    prismaMock.application.findUnique
      .mockResolvedValueOnce(app())
      .mockResolvedValueOnce(app({ status: "applied", appliedAt: NOW }))
    await markApplied("a1", () => NOW)
    for (const call of prismaMock.application.updateMany.mock.calls) {
      expect(call[0].data).not.toHaveProperty("firstReplyAt")
    }
    vi.clearAllMocks()
    prismaMock.application.findUnique.mockResolvedValue(
      app({ status: "interview", appliedAt: new Date("2026-12-01T09:00:00Z") }),
    )
    await markApplied("a1", () => NOW)
    expect(prismaMock.emailEvent.findFirst).not.toHaveBeenCalled()
  })

  it("never moves a later status back to applied: the date is set, the status stays", async () => {
    // A packet that a suggestion moved on, or that was set by hand, before it
    // was marked applied.
    for (const status of [
      "acknowledged",
      "screen",
      "assessment",
      "interview",
      "offer",
      "rejected",
      "no_response",
      "withdrawn",
    ]) {
      prismaMock.application.updateMany.mockClear()
      prismaMock.application.findUnique.mockReset()
      prismaMock.application.findUnique.mockResolvedValue(app({ status }))
      prismaMock.application.updateMany.mockImplementation(
        async ({ where }: { where: { status?: string } }) => ({
          count:
            where.status === undefined ? 1 : where.status === status ? 1 : 0,
        }),
      )
      const out = await markApplied("a1", () => NOW)
      expect(out.kind, status).toBe("marked")
      // The second update names "prepared" only, so it cannot touch this status.
      const statusCalls = prismaMock.application.updateMany.mock.calls.filter(
        (c: unknown[]) =>
          (c[0] as { data: { status?: string } }).data.status !== undefined,
      )
      expect(statusCalls, status).toHaveLength(1)
      expect(
        (statusCalls[0][0] as { where: { status: string } }).where.status,
      ).toBe("prepared")
    }
  })

  it("two clicks at once change the job once: the guarded update lets one through", async () => {
    prismaMock.application.findUnique.mockResolvedValue(app())
    prismaMock.application.updateMany
      .mockResolvedValueOnce({ count: 1 })
      .mockResolvedValueOnce({ count: 0 })
    await Promise.all([
      markApplied("a1", () => NOW),
      markApplied("a1", () => NOW),
    ])
    expect(prismaMock.jobPosting.update).toHaveBeenCalledTimes(1)
  })

  it("answers not found and preparing without writing", async () => {
    prismaMock.application.findUnique.mockResolvedValueOnce(null)
    expect(await markApplied("a1", () => NOW)).toEqual({ kind: "not_found" })
    prismaMock.application.findUnique.mockResolvedValueOnce(
      app({ warnings: [PREPARING_MARKER] }),
    )
    expect(await markApplied("a1", () => NOW)).toEqual({ kind: "preparing" })
    expect(prismaMock.application.updateMany).not.toHaveBeenCalled()
    expect(prismaMock.jobPosting.update).not.toHaveBeenCalled()
  })
})
