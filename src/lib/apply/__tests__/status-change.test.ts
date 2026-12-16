import { beforeEach, describe, expect, it, vi } from "vitest"

import { recordChange, recordOwnerStatus } from "../status-change"

// A fake transaction with just the tables the helper touches.
type Change = {
  id: string
  applicationId: string
  status: string
  source: string
  eventId: string | null
  reverted: boolean
}
type Ev = {
  id: string
  applicationId: string
  class: string
  matchedBy: string
  effect: string
}
const state = {
  changes: [] as Change[],
  events: [] as Ev[],
  apps: new Map<string, { firstReplyAt: Date | null }>(),
}
let n = 0
const tx = {
  statusChange: {
    create: vi.fn(
      async ({
        data,
      }: {
        data: Omit<Change, "id" | "reverted"> & { reverted?: boolean }
      }) => {
        const row = { id: `c${++n}`, reverted: false, ...data } as Change
        state.changes.push(row)
        return row
      },
    ),
    findMany: vi.fn(
      async ({
        where,
      }: {
        where: { applicationId: string; source: string; reverted: boolean }
      }) =>
        state.changes.filter(
          (c) =>
            c.applicationId === where.applicationId &&
            c.source === where.source &&
            c.reverted === where.reverted,
        ),
    ),
    updateMany: vi.fn(
      async ({
        where,
        data,
      }: { where: { id: { in: string[] } }; data: Partial<Change> }) => {
        for (const c of state.changes)
          if (where.id.in.includes(c.id)) Object.assign(c, data)
        return { count: where.id.in.length }
      },
    ),
  },
  emailEvent: {
    findMany: vi.fn(async ({ where }: { where: { id: { in: string[] } } }) =>
      state.events.filter((e) => where.id.in.includes(e.id)),
    ),
    updateMany: vi.fn(
      async ({
        where,
        data,
      }: { where: { id: { in: string[] } }; data: Partial<Ev> }) => {
        for (const e of state.events)
          if (where.id.in.includes(e.id)) Object.assign(e, data)
        return { count: where.id.in.length }
      },
    ),
    findFirst: vi.fn(
      async ({ where }: { where: { applicationId: string } }) =>
        state.events.find(
          (e) =>
            e.applicationId === where.applicationId &&
            ["alias", "manual"].includes(e.matchedBy) &&
            !["acknowledgement", "other"].includes(e.class) &&
            e.effect !== "reverted",
        ) ?? null,
    ),
  },
  application: {
    update: vi.fn(
      async ({
        where,
        data,
      }: { where: { id: string }; data: { firstReplyAt: null } }) => {
        Object.assign(state.apps.get(where.id) as object, data)
        return {}
      },
    ),
  },
}
const T = tx as never

beforeEach(() => {
  vi.clearAllMocks()
  state.changes = []
  state.events = []
  state.apps = new Map([["a1", { firstReplyAt: new Date("2026-12-01") }]])
})
const mail = (
  status: string,
  eventId: string,
  cls: string,
  effect = "applied",
) => {
  state.events.push({
    id: eventId,
    applicationId: "a1",
    class: cls,
    matchedBy: "alias",
    effect,
  })
  state.changes.push({
    id: `m-${eventId}`,
    applicationId: "a1",
    status,
    source: "mail",
    eventId,
    reverted: false,
  })
}
const alive = () =>
  state.changes.filter((c) => !c.reverted).map((c) => c.status)

describe("recordChange", () => {
  it("writes one row", async () => {
    await recordChange(T, "a1", "interview", "mail", "e1")
    expect(state.changes).toEqual([
      expect.objectContaining({
        applicationId: "a1",
        status: "interview",
        source: "mail",
        eventId: "e1",
      }),
    ])
  })
  it("an owner row has no event", async () => {
    await recordChange(T, "a1", "applied", "owner")
    expect(state.changes[0]).toMatchObject({ source: "owner", eventId: null })
  })
})

describe("recordOwnerStatus", () => {
  it("records the owner's status as a row", async () => {
    await recordOwnerStatus(T, "a1", "interview")
    expect(state.changes).toEqual([
      expect.objectContaining({
        status: "interview",
        source: "owner",
        reverted: false,
      }),
    ])
  })

  it("moving back below a status a mail applied reverts that mail row and its event, and clears firstReplyAt that came only from it", async () => {
    mail("interview", "e1", "interview_invite")
    await recordOwnerStatus(T, "a1", "applied")
    expect(state.changes.find((c) => c.id === "m-e1")?.reverted).toBe(true)
    expect(state.events[0].effect).toBe("reverted")
    expect(state.apps.get("a1")?.firstReplyAt).toBeNull()
    // The owner's own row stays.
    expect(alive()).toEqual(["applied"])
  })

  it("two mail events: only those above the new status are reverted, and firstReplyAt stays when another alias reply remains", async () => {
    mail("acknowledged", "e0", "acknowledgement")
    mail("interview", "e1", "interview_invite")
    state.events.push({
      id: "e2",
      applicationId: "a1",
      class: "rejection",
      matchedBy: "alias",
      effect: "suggested",
    })
    await recordOwnerStatus(T, "a1", "acknowledged")
    expect(alive().sort()).toEqual(["acknowledged", "acknowledged"].sort())
    expect(state.changes.find((c) => c.id === "m-e0")?.reverted).toBe(false)
    expect(state.changes.find((c) => c.id === "m-e1")?.reverted).toBe(true)
    expect(state.events.find((e) => e.id === "e0")?.effect).toBe("applied")
    expect(state.events.find((e) => e.id === "e1")?.effect).toBe("reverted")
    // The pending rejection is another alias reply: the first reply stays.
    expect(state.apps.get("a1")?.firstReplyAt).not.toBeNull()
  })

  it("reverting only an acknowledgement does not touch firstReplyAt", async () => {
    mail("acknowledged", "e0", "acknowledgement")
    await recordOwnerStatus(T, "a1", "applied")
    expect(state.events[0].effect).toBe("reverted")
    expect(state.apps.get("a1")?.firstReplyAt).not.toBeNull()
  })

  it("moving forward, or sideways, reverts nothing", async () => {
    mail("screen", "e1", "recruiter_screen")
    await recordOwnerStatus(T, "a1", "interview")
    await recordOwnerStatus(T, "a1", "assessment")
    expect(state.changes.find((c) => c.id === "m-e1")?.reverted).toBe(false)
    expect(state.apps.get("a1")?.firstReplyAt).not.toBeNull()
  })

  it("a status with no rank (no_response, withdrawn) reverts nothing", async () => {
    mail("interview", "e1", "interview_invite")
    await recordOwnerStatus(T, "a1", "no_response")
    await recordOwnerStatus(T, "a1", "withdrawn")
    expect(state.changes.find((c) => c.id === "m-e1")?.reverted).toBe(false)
  })

  it("rows already reverted, and owner rows, are not touched again", async () => {
    mail("interview", "e1", "interview_invite")
    await recordOwnerStatus(T, "a1", "applied")
    tx.statusChange.updateMany.mockClear()
    await recordOwnerStatus(T, "a1", "applied")
    expect(tx.statusChange.updateMany).not.toHaveBeenCalled()
  })

  it("an offer and a rejection (same rank) are both above an interview", async () => {
    mail("offer", "e1", "offer")
    await recordOwnerStatus(T, "a1", "interview")
    expect(state.changes.find((c) => c.id === "m-e1")?.reverted).toBe(true)
  })
})
