import { beforeEach, describe, expect, it, vi } from "vitest"

const { prismaMock } = vi.hoisted(() => ({
  prismaMock: {
    emailEvent: { findUnique: vi.fn(), updateMany: vi.fn(), update: vi.fn() },
    application: { findUnique: vi.fn(), updateMany: vi.fn() },
    $transaction: vi.fn(),
  },
}))
vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }))

import { assignEvent } from "../assign"

const NOW = new Date("2026-12-16T12:00:00Z")
const day = (n: number) => new Date(NOW.getTime() - n * 86_400_000)
const event = (over: Record<string, unknown> = {}) => ({
  id: "e1",
  applicationId: null,
  class: "interview_invite",
  receivedAt: day(2),
  ...over,
})
const app = (over: Record<string, unknown> = {}) => ({
  id: "a1",
  status: "applied",
  appliedAt: day(10),
  firstReplyAt: null,
  manualStatusAt: null,
  warnings: [],
  ...over,
})

beforeEach(() => {
  vi.clearAllMocks()
  prismaMock.$transaction.mockImplementation(
    async (fn: (tx: typeof prismaMock) => unknown) => fn(prismaMock),
  )
  prismaMock.emailEvent.findUnique.mockResolvedValue(event())
  prismaMock.application.findUnique.mockResolvedValue(app())
  prismaMock.emailEvent.updateMany.mockResolvedValue({ count: 1 })
  prismaMock.application.updateMany.mockResolvedValue({ count: 1 })
  prismaMock.emailEvent.update.mockResolvedValue({})
})

const run = () => assignEvent("e1", "a1", () => NOW)

describe("assignEvent", () => {
  it("links the event to the packet as the owner's own choice, sets the status forward and the first reply", async () => {
    const out = await run()
    expect(out).toEqual({
      kind: "assigned",
      status: "interview",
      changed: true,
      suggested: null,
    })
    expect(prismaMock.emailEvent.updateMany).toHaveBeenCalledWith({
      where: { id: "e1", applicationId: null },
      data: { applicationId: "a1", matchedBy: "manual" },
    })
    expect(prismaMock.application.updateMany).toHaveBeenCalledWith({
      where: { id: "a1", status: "applied" },
      data: { status: "interview", manualStatusAt: null },
    })
    expect(prismaMock.application.updateMany).toHaveBeenCalledWith({
      where: { id: "a1", firstReplyAt: null },
      data: { firstReplyAt: day(2) },
    })
    expect(prismaMock.emailEvent.update).toHaveBeenCalledWith({
      where: { id: "e1" },
      data: { effect: "applied" },
    })
  })

  it("an unknown event or packet is coded, and nothing is written", async () => {
    prismaMock.emailEvent.findUnique.mockResolvedValue(null)
    expect(await run()).toEqual({ kind: "event_not_found" })
    prismaMock.emailEvent.findUnique.mockResolvedValue(event())
    prismaMock.application.findUnique.mockResolvedValue(null)
    expect(await run()).toEqual({ kind: "application_not_found" })
    expect(prismaMock.emailEvent.updateMany).not.toHaveBeenCalled()
    expect(prismaMock.application.updateMany).not.toHaveBeenCalled()
  })

  it("a packet being prepared is refused", async () => {
    prismaMock.application.findUnique.mockResolvedValue(
      app({ warnings: ["Being prepared"] }),
    )
    expect(await run()).toEqual({ kind: "preparing" })
    expect(prismaMock.emailEvent.updateMany).not.toHaveBeenCalled()
  })

  it("an event that already has a packet is not moved to another", async () => {
    prismaMock.emailEvent.findUnique.mockResolvedValue(
      event({ applicationId: "other" }),
    )
    expect(await run()).toEqual({ kind: "already_assigned" })
    expect(prismaMock.emailEvent.updateMany).not.toHaveBeenCalled()
  })

  it("two assigns at once: the one that loses the claim changes nothing", async () => {
    prismaMock.emailEvent.updateMany.mockResolvedValue({ count: 0 })
    expect(await run()).toEqual({ kind: "already_assigned" })
    expect(prismaMock.application.updateMany).not.toHaveBeenCalled()
  })

  it("never goes backward and never sets 'applied'", async () => {
    prismaMock.application.findUnique.mockResolvedValue(
      app({ status: "interview" }),
    )
    prismaMock.emailEvent.findUnique.mockResolvedValue(
      event({ class: "acknowledgement" }),
    )
    const out = await run()
    expect(out).toMatchObject({ kind: "assigned", changed: false })
    for (const c of prismaMock.application.updateMany.mock.calls) {
      expect(c[0].data.status).toBeUndefined()
    }
    prismaMock.application.findUnique.mockResolvedValue(
      app({ status: "prepared", appliedAt: null }),
    )
    prismaMock.emailEvent.findUnique.mockResolvedValue(
      event({ class: "other" }),
    )
    await run()
    for (const c of prismaMock.application.updateMany.mock.calls) {
      expect(c[0].data.status).not.toBe("applied")
    }
  })

  it("a rejection or an offer is only a suggestion the owner then accepts, even when assigned by hand", async () => {
    for (const [cls, target] of [
      ["rejection", "rejected"],
      ["offer", "offer"],
    ] as const) {
      vi.clearAllMocks()
      prismaMock.emailEvent.findUnique.mockResolvedValue(event({ class: cls }))
      prismaMock.application.findUnique.mockResolvedValue(app())
      prismaMock.emailEvent.updateMany.mockResolvedValue({ count: 1 })
      prismaMock.application.updateMany.mockResolvedValue({ count: 1 })
      const out = await run()
      expect(out).toEqual({
        kind: "assigned",
        status: null,
        changed: false,
        suggested: target,
      })
      expect(prismaMock.emailEvent.update).toHaveBeenCalledWith({
        where: { id: "e1" },
        data: {
          effect: "suggested",
          suggestedStatus: target,
          resolution: "pending",
        },
      })
      for (const c of prismaMock.application.updateMany.mock.calls) {
        expect(c[0].data.status).toBeUndefined()
      }
    }
  })

  it("a packet that was never applied to only gets the link: no status, no first reply", async () => {
    prismaMock.application.findUnique.mockResolvedValue(
      app({ status: "prepared", appliedAt: null }),
    )
    const out = await run()
    expect(out).toEqual({
      kind: "assigned",
      status: null,
      changed: false,
      suggested: null,
    })
    expect(prismaMock.application.updateMany).not.toHaveBeenCalled()
  })

  it("the first reply is kept between the applied date and now", async () => {
    prismaMock.emailEvent.findUnique.mockResolvedValue(
      event({ receivedAt: day(400) }),
    )
    await run()
    expect(prismaMock.application.updateMany).toHaveBeenCalledWith({
      where: { id: "a1", firstReplyAt: null },
      data: { firstReplyAt: day(10) },
    })
    vi.clearAllMocks()
    prismaMock.emailEvent.findUnique.mockResolvedValue(
      event({ receivedAt: new Date("2031-01-01T00:00:00Z") }),
    )
    prismaMock.application.findUnique.mockResolvedValue(app())
    prismaMock.emailEvent.updateMany.mockResolvedValue({ count: 1 })
    prismaMock.application.updateMany.mockResolvedValue({ count: 1 })
    await run()
    expect(prismaMock.application.updateMany).toHaveBeenCalledWith({
      where: { id: "a1", firstReplyAt: null },
      data: { firstReplyAt: NOW },
    })
  })

  it("an acknowledgement is not a reply", async () => {
    prismaMock.emailEvent.findUnique.mockResolvedValue(
      event({ class: "acknowledgement" }),
    )
    await run()
    for (const c of prismaMock.application.updateMany.mock.calls) {
      expect(c[0].data).not.toHaveProperty("firstReplyAt")
    }
  })

  it("a lost race on the status is judged again from the new status", async () => {
    prismaMock.application.updateMany.mockResolvedValueOnce({ count: 0 })
    prismaMock.application.findUnique
      .mockResolvedValueOnce(app())
      .mockResolvedValueOnce(app({ status: "screen" }))
      .mockResolvedValue(app({ status: "screen" }))
    const out = await run()
    expect(out).toMatchObject({
      kind: "assigned",
      status: "interview",
      changed: true,
    })
  })

  it("an automatic no_response is judged as applied; the owner's own is final", async () => {
    prismaMock.application.findUnique.mockResolvedValue(
      app({ status: "no_response" }),
    )
    expect(await run()).toMatchObject({ status: "interview", changed: true })
    vi.clearAllMocks()
    prismaMock.emailEvent.findUnique.mockResolvedValue(event())
    prismaMock.application.findUnique.mockResolvedValue(
      app({ status: "no_response", manualStatusAt: day(1) }),
    )
    prismaMock.emailEvent.updateMany.mockResolvedValue({ count: 1 })
    prismaMock.application.updateMany.mockResolvedValue({ count: 1 })
    expect(await run()).toMatchObject({ status: null, changed: false })
  })
})
