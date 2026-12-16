import { beforeEach, describe, expect, it, vi } from "vitest"

const { prismaMock, acceptSuggestion, dismissSuggestion, assignEvent } =
  vi.hoisted(() => ({
    prismaMock: {
      emailEvent: { findMany: vi.fn(), findFirst: vi.fn() },
      application: { findMany: vi.fn() },
    },
    acceptSuggestion: vi.fn(),
    dismissSuggestion: vi.fn(),
    assignEvent: vi.fn(),
  }))
vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }))
vi.mock("@/lib/mail/effects", () => ({ acceptSuggestion, dismissSuggestion }))
vi.mock("@/lib/inbox/assign", () => ({ assignEvent }))

import { ACTION_HEADER, SYNC_ACTION } from "@/lib/action-header"
import { POST as accept } from "../inbox/[id]/accept/route"
import { POST as assign } from "../inbox/[id]/assign/route"
import { POST as dismiss } from "../inbox/[id]/dismiss/route"
import { GET } from "../inbox/route"

const NOW = Date.now()
const ago = (d: number) => new Date(NOW - d * 86_400_000)
const ev = (over: Record<string, unknown> = {}) => ({
  id: "e1",
  messageId: "<secret-id@x>",
  receivedAt: ago(1),
  fromAddr: "hr@acme.example",
  subject: "Hello",
  snippet: "Some text",
  class: "other",
  confidence: 0.9,
  applicationId: "a1",
  matchedBy: "alias",
  conflict: false,
  effect: "none",
  suggestedStatus: null,
  resolution: "none",
  application: {
    status: "applied",
    appliedAt: ago(5),
    manualStatusAt: null,
    job: { company: "Acme", title: "Engineer" },
  },
  ...over,
})
const ctx = (id: string) => ({ params: Promise.resolve({ id }) })
const post = (body?: unknown) =>
  new Request("http://localhost/x", {
    method: "POST",
    headers: { [ACTION_HEADER]: SYNC_ACTION },
    body: body === undefined ? undefined : JSON.stringify(body),
  })

beforeEach(() => {
  vi.clearAllMocks()
  prismaMock.emailEvent.findMany.mockResolvedValue([])
  prismaMock.emailEvent.findFirst.mockResolvedValue(null)
  prismaMock.application.findMany.mockResolvedValue([])
})

describe("GET /api/inbox", () => {
  it("puts interview invitations in priority, events with no packet in unmatched, offers and rejections on top", async () => {
    prismaMock.emailEvent.findMany.mockResolvedValue([
      ev({ id: "inv", class: "interview_invite" }),
      ev({ id: "unm", applicationId: null, application: null }),
      ev({ id: "off", class: "offer", receivedAt: ago(2) }),
    ])
    const body = await (await GET(new Request("http://localhost/"))).json()
    expect(body.priority.map((r: { id: string }) => r.id)).toEqual(["inv"])
    expect(body.unmatched.map((r: { id: string }) => r.id)).toEqual(["unm"])
    expect(body.top.map((r: { id: string }) => r.id)).toEqual(["off"])
    expect(body.recent).toHaveLength(3)
  })

  it("asks for the newest first, then by id, a bounded number, and no mail body or address list", async () => {
    await GET(new Request("http://localhost/"))
    const arg = prismaMock.emailEvent.findMany.mock.calls[0][0]
    expect(arg.orderBy).toEqual([{ receivedAt: "desc" }, { id: "desc" }])
    expect(arg.take).toBeLessThanOrEqual(500)
  })

  it("returns only the fields the page shows: not the Message-ID", async () => {
    prismaMock.emailEvent.findMany.mockResolvedValue([
      ev({ class: "interview_invite" }),
    ])
    const text = JSON.stringify(
      await (await GET(new Request("http://localhost/"))).json(),
    )
    expect(text).not.toContain("secret-id")
    expect(text).not.toContain("messageId")
  })

  it("lists the packets to assign to, without one that is being prepared, with the company and title", async () => {
    prismaMock.application.findMany.mockResolvedValue([
      { id: "a1", warnings: [], job: { company: "Acme", title: "Engineer" } },
      {
        id: "a2",
        warnings: ["Being prepared"],
        job: { company: "Hooli", title: "Dev" },
      },
    ])
    const body = await (await GET(new Request("http://localhost/"))).json()
    expect(body.applications).toEqual([
      { id: "a1", company: "Acme", title: "Engineer" },
    ])
  })

  it("says when the latest mail was stored (there is no last-synced time), or null", async () => {
    expect(
      (await (await GET(new Request("http://localhost/"))).json()).lastStoredAt,
    ).toBeNull()
    const at = ago(1)
    prismaMock.emailEvent.findFirst.mockResolvedValue({ createdAt: at })
    expect(
      (await (await GET(new Request("http://localhost/"))).json()).lastStoredAt,
    ).toBe(at.toISOString())
  })

  it("says when only the newest events are shown: it asks for one more than it shows", async () => {
    const many = Array.from({ length: 301 }, (_, i) =>
      ev({
        id: `e${String(i).padStart(4, "0")}`,
        receivedAt: ago(1 + i / 1000),
      }),
    )
    prismaMock.emailEvent.findMany.mockResolvedValue(many)
    const body = await (await GET(new Request("http://localhost/"))).json()
    expect(prismaMock.emailEvent.findMany.mock.calls[0][0].take).toBe(301)
    expect(body.limited).toBe(true)
    expect(body.limit).toBe(300)
    expect(body.recent.length).toBeLessThanOrEqual(50)
    // Exactly 300 is not cut.
    prismaMock.emailEvent.findMany.mockResolvedValue(many.slice(0, 300))
    expect(
      (await (await GET(new Request("http://localhost/"))).json()).limited,
    ).toBe(false)
    prismaMock.emailEvent.findMany.mockResolvedValue([])
    expect(
      (await (await GET(new Request("http://localhost/"))).json()).limited,
    ).toBe(false)
  })

  it("an empty mailbox is empty groups, not an error", async () => {
    const res = await GET(new Request("http://localhost/"))
    expect(res.status).toBe(200)
    const body = await res.json()
    for (const k of [
      "top",
      "suggestions",
      "priority",
      "notApplied",
      "unmatched",
      "recent",
      "applications",
    ]) {
      expect(body[k]).toEqual([])
    }
  })

  it("is never cached", async () => {
    expect((await import("../inbox/route")).dynamic).toBe("force-dynamic")
  })
})

describe("POST /api/inbox/[id]/accept", () => {
  it.each([
    [
      { kind: "accepted", status: "rejected", changed: true },
      200,
      { status: "rejected", changed: true },
    ],
    [
      { kind: "accepted", status: "rejected", changed: false },
      200,
      { status: "rejected", changed: false, alreadyResolved: true },
    ],
    [
      { kind: "already_resolved", resolution: "dismissed" },
      200,
      { alreadyResolved: true },
    ],
    [{ kind: "not_found" }, 404, { error: "not_found" }],
    [{ kind: "no_suggestion" }, 409, { error: "no_suggestion" }],
    [{ kind: "not_forward" }, 409, { error: "not_forward" }],
    [{ kind: "busy" }, 409, { error: "busy" }],
  ])("%j is %i", async (result, status, body) => {
    acceptSuggestion.mockResolvedValue(result)
    const res = await accept(post(), ctx("e1"))
    expect(res.status).toBe(status)
    expect(await res.json()).toEqual(body)
  })

  it("an id that is not a plain id is 404 and nothing is called", async () => {
    for (const id of ["", "a/b", "../x", "A B", "x".repeat(80), "e1;drop"]) {
      expect((await accept(post(), ctx(id))).status, id).toBe(404)
    }
    expect(acceptSuggestion).not.toHaveBeenCalled()
  })

  it("a failure is a bare code: no text of the error", async () => {
    acceptSuggestion.mockRejectedValue(new Error("db password=hunter2"))
    const res = await accept(post(), ctx("e1"))
    expect(res.status).toBe(500)
    expect(await res.text()).toBe(JSON.stringify({ error: "failed" }))
  })
})

describe("POST /api/inbox/[id]/dismiss", () => {
  it.each([
    [{ kind: "dismissed" }, 200, { dismissed: true }],
    [
      { kind: "already_resolved", resolution: "accepted" },
      200,
      { alreadyResolved: true },
    ],
    [{ kind: "not_found" }, 404, { error: "not_found" }],
    [{ kind: "no_suggestion" }, 409, { error: "no_suggestion" }],
    [{ kind: "not_forward" }, 409, { error: "not_forward" }],
    [{ kind: "busy" }, 409, { error: "busy" }],
  ])("%j is %i", async (result, status, body) => {
    dismissSuggestion.mockResolvedValue(result)
    const res = await dismiss(post(), ctx("e1"))
    expect(res.status).toBe(status)
    expect(await res.json()).toEqual(body)
  })

  it("a bad id is 404 and a failure is a bare code", async () => {
    expect((await dismiss(post(), ctx("../x"))).status).toBe(404)
    dismissSuggestion.mockRejectedValue(new Error("secret"))
    const res = await dismiss(post(), ctx("e1"))
    expect(res.status).toBe(500)
    expect(await res.text()).toBe(JSON.stringify({ error: "failed" }))
  })
})

describe("POST /api/inbox/[id]/assign", () => {
  it("assigns, and returns what changed", async () => {
    assignEvent.mockResolvedValue({
      kind: "assigned",
      status: "interview",
      changed: true,
      suggested: null,
    })
    const res = await assign(post({ applicationId: "a1" }), ctx("e1"))
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({
      status: "interview",
      changed: true,
      suggested: null,
    })
    expect(assignEvent).toHaveBeenCalledWith("e1", "a1")
  })

  it.each([
    [{ kind: "event_not_found" }, 404, "event_not_found"],
    [{ kind: "application_not_found" }, 404, "application_not_found"],
    [{ kind: "preparing" }, 409, "preparing"],
    [{ kind: "already_assigned" }, 409, "already_assigned"],
  ])("%j is %i", async (result, status, code) => {
    assignEvent.mockResolvedValue(result)
    const res = await assign(post({ applicationId: "a1" }), ctx("e1"))
    expect(res.status).toBe(status)
    expect(await res.json()).toEqual({ error: code })
  })

  it("a body that is not {applicationId: plain id} is 400 and nothing is called", async () => {
    for (const body of [
      undefined,
      {},
      { applicationId: 5 },
      { applicationId: "" },
      { applicationId: "../x" },
      { applicationId: "a".repeat(80) },
      "text",
      null,
    ]) {
      const res = await assign(post(body), ctx("e1"))
      expect(res.status, JSON.stringify(body)).toBe(400)
    }
    const bad = await assign(
      new Request("http://localhost/x", {
        method: "POST",
        headers: { [ACTION_HEADER]: SYNC_ACTION },
        body: "{not json",
      }),
      ctx("e1"),
    )
    expect(bad.status).toBe(400)
    expect(assignEvent).not.toHaveBeenCalled()
  })

  it("a bad event id is 404, and a failure is a bare code", async () => {
    expect(
      (await assign(post({ applicationId: "a1" }), ctx("../x"))).status,
    ).toBe(404)
    assignEvent.mockRejectedValue(new Error("secret"))
    const res = await assign(post({ applicationId: "a1" }), ctx("e1"))
    expect(res.status).toBe(500)
    expect(await res.text()).toBe(JSON.stringify({ error: "failed" }))
  })
})

describe("the state-changing inbox routes take the sync route's guard", () => {
  const routes = [
    ["accept", accept, undefined],
    ["dismiss", dismiss, undefined],
    ["assign", assign, { applicationId: "a1" }],
  ] as const
  for (const [name, route, body] of routes) {
    const make = (
      headers: Record<string, string>,
      url = "http://localhost/x",
    ) =>
      new Request(url, {
        method: "POST",
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
      })

    it(`${name}: no action header is 403 and changes nothing`, async () => {
      const res = await route(make({}), ctx("e1"))
      expect(res.status).toBe(403)
      expect((await res.json()).error).toBe("action_header_required")
      expect(acceptSuggestion).not.toHaveBeenCalled()
      expect(dismissSuggestion).not.toHaveBeenCalled()
      expect(assignEvent).not.toHaveBeenCalled()
    })

    it(`${name}: a foreign Origin is 403 even with the header`, async () => {
      const res = await route(
        make({ [ACTION_HEADER]: SYNC_ACTION, origin: "https://evil.example" }),
        ctx("e1"),
      )
      expect(res.status).toBe(403)
      expect((await res.json()).error).toBe("forbidden_origin")
      expect(acceptSuggestion).not.toHaveBeenCalled()
      expect(dismissSuggestion).not.toHaveBeenCalled()
      expect(assignEvent).not.toHaveBeenCalled()
    })

    it(`${name}: a foreign host is 403`, async () => {
      const res = await route(
        make({ [ACTION_HEADER]: SYNC_ACTION }, "http://evil.example/x"),
        ctx("e1"),
      )
      expect(res.status).toBe(403)
    })
  }
})
