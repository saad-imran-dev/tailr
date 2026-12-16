import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { NextRequest } from "next/server"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const { prismaMock, resolvePacketPdf, markApplied, rerenderPdf } = vi.hoisted(
  () => ({
    prismaMock: {
      application: {
        findMany: vi.fn(),
        findUnique: vi.fn(),
        update: vi.fn(),
        updateMany: vi.fn(),
      },
      cvVariant: { findMany: vi.fn() },
      jobPosting: { update: vi.fn() },
      $queryRaw: vi.fn(),
      statusChange: {
        create: vi.fn(),
        findMany: vi.fn(),
        findFirst: vi.fn(),
        updateMany: vi.fn(),
      },
      emailEvent: {
        findMany: vi.fn(),
        updateMany: vi.fn(),
        findFirst: vi.fn(),
      },
      $transaction: vi.fn(),
    },
    resolvePacketPdf: vi.fn(),
    markApplied: vi.fn(),
    rerenderPdf: vi.fn(),
  }),
)
vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }))
vi.mock("@/lib/apply/files", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/apply/files")>()),
  resolvePacketPdf,
}))
vi.mock("@/lib/apply/applied", () => ({ markApplied }))
vi.mock("@/lib/apply/rerender", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/apply/rerender")>()),
  rerenderPdf,
}))

import { POST as applied } from "@/app/api/applications/[id]/applied/route"
import { GET as cv } from "@/app/api/applications/[id]/cv/route"
import { POST as rerender } from "@/app/api/applications/[id]/pdf/route"
import { GET as getOne, PUT as putOne } from "@/app/api/applications/[id]/route"
import { POST as bulk } from "@/app/api/applications/bulk-status/route"
import { GET as list } from "@/app/api/applications/route"
import { RerenderError } from "@/lib/apply/rerender"
import { PREPARING_MARKER } from "@/lib/apply/status"

const ctx = (id = "a1") => ({ params: Promise.resolve({ id }) })
const json = (url: string, method: string, body: unknown) =>
  new Request(url, {
    method,
    body: typeof body === "string" ? body : JSON.stringify(body),
  })

const row = (over: Record<string, unknown> = {}) => ({
  id: "a1",
  jobId: "j1",
  status: "prepared",
  score: 4.2,
  alias: "sara+a1@x.com",
  summaryText: "A summary.",
  coverLetterText: "A letter.",
  answers: [
    { key: "name", label: "Full name", value: "Sara", kind: "factual" },
  ],
  pdfPath: "saved/applications/a1/cv.pdf",
  warnings: [],
  appliedAt: null,
  firstReplyAt: null,
  createdAt: new Date("2026-12-16T10:00:00Z"),
  cvVariantId: "v1",
  searchProfileId: "sp1",
  job: {
    company: "Acme",
    title: "Backend Engineer",
    url: "https://acme.example/1",
    applyUrl: null,
    source: "indeed",
    ats: "greenhouse",
  },
  ...over,
})

beforeEach(() => {
  prismaMock.$transaction.mockImplementation(
    async (fn: (tx: typeof prismaMock) => unknown) => fn(prismaMock),
  )
  prismaMock.statusChange.create.mockResolvedValue({})
  prismaMock.statusChange.findMany.mockResolvedValue([])
  vi.clearAllMocks()
  prismaMock.$queryRaw.mockResolvedValue([])
  prismaMock.cvVariant.findMany.mockResolvedValue([
    { id: "v1", name: "Backend" },
  ])
})

describe("GET /api/applications", () => {
  it("lists the packets with the job's fields and the variant's name, newest first, without the long texts", async () => {
    prismaMock.application.findMany.mockResolvedValue([row()])
    const res = await list(
      new NextRequest("http://localhost/api/applications", {
        headers: { host: "localhost" },
      }),
    )
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body).toHaveLength(1)
    expect(body[0]).toMatchObject({
      id: "a1",
      status: "prepared",
      score: 4.2,
      variantName: "Backend",
      preparing: false,
      hasPdf: true,
      job: {
        company: "Acme",
        title: "Backend Engineer",
        url: "https://acme.example/1",
        source: "indeed",
        ats: "greenhouse",
      },
    })
    expect(body[0]).not.toHaveProperty("summaryText")
    expect(body[0]).not.toHaveProperty("coverLetterText")
    expect(body[0]).not.toHaveProperty("answers")
    const args = prismaMock.application.findMany.mock.calls[0][0]
    expect(args.orderBy).toEqual({ createdAt: "desc" })
    expect(args.where).toEqual({})
    expect(args.take).toBeLessThanOrEqual(500)
  })

  it("filters by status and refuses an unknown one", async () => {
    prismaMock.application.findMany.mockResolvedValue([])
    await list(
      new NextRequest("http://localhost/api/applications?status=interview", {
        headers: { host: "localhost" },
      }),
    )
    expect(prismaMock.application.findMany.mock.calls[0][0].where).toEqual({
      status: "interview",
    })
    const bad = await list(
      new NextRequest("http://localhost/api/applications?status=bogus", {
        headers: { host: "localhost" },
      }),
    )
    expect(bad.status).toBe(400)
    expect(prismaMock.application.findMany).toHaveBeenCalledTimes(1)
  })

  it("marks a packet that is being prepared", async () => {
    prismaMock.application.findMany.mockResolvedValue([
      row({ warnings: [PREPARING_MARKER], pdfPath: null }),
    ])
    const body = await (
      await list(
        new NextRequest("http://localhost/api/applications", {
          headers: { host: "localhost" },
        }),
      )
    ).json()
    expect(body[0].preparing).toBe(true)
    expect(body[0].hasPdf).toBe(false)
  })
})

describe("GET /api/applications/[id]", () => {
  it("returns the packet with its texts, answers, job and variant name", async () => {
    prismaMock.application.findUnique.mockResolvedValue(row())
    const res = await getOne(new Request("http://localhost"), ctx())
    const body = await res.json()
    expect(res.status).toBe(200)
    expect(body).toMatchObject({
      id: "a1",
      summaryText: "A summary.",
      coverLetterText: "A letter.",
      alias: "sara+a1@x.com",
      variantName: "Backend",
      preparing: false,
    })
    expect(body.job.company).toBe("Acme")
  })

  it("answers 404 for a packet that does not exist", async () => {
    prismaMock.application.findUnique.mockResolvedValue(null)
    expect(
      (await getOne(new Request("http://localhost"), ctx("nope"))).status,
    ).toBe(404)
  })
})

// What the row lock reads inside the transaction: the packets as they are now.
const locked = (
  ...rows: { id: string; status: string; warnings?: string[] }[]
) =>
  prismaMock.$queryRaw.mockResolvedValue(
    rows.map((r) => ({ warnings: [], appliedAt: null, ...r })),
  )

describe("PUT /api/applications/[id]", () => {
  it("answers 400 for a status outside the list, and changes nothing", async () => {
    const res = await putOne(
      json("http://localhost", "PUT", { status: "bogus" }),
      ctx(),
    )
    expect(res.status).toBe(400)
    expect(prismaMock.application.update).not.toHaveBeenCalled()
    expect(
      (await putOne(json("http://localhost", "PUT", {}), ctx())).status,
    ).toBe(400)
    expect(
      (await putOne(json("http://localhost", "PUT", "not json"), ctx())).status,
    ).toBe(400)
  })

  it("sets a valid status", async () => {
    prismaMock.application.findUnique.mockResolvedValue(row())
    locked({ id: "a1", status: "applied" })
    prismaMock.application.update.mockResolvedValue(
      row({ status: "interview" }),
    )
    const res = await putOne(
      json("http://localhost", "PUT", { status: "interview" }),
      ctx(),
    )
    expect(res.status).toBe(200)
    expect(prismaMock.application.update).toHaveBeenCalledWith({
      where: { id: "a1" },
      // The owner's own change: mail only suggests after it (manualStatusAt).
      data: { status: "interview", manualStatusAt: expect.any(Date) },
    })
    // Written down as the owner's own status.
    expect(prismaMock.statusChange.create).toHaveBeenCalledWith({
      data: {
        applicationId: "a1",
        status: "interview",
        source: "owner",
        eventId: null,
      },
    })
  })

  it("setting the status it already has writes no history", async () => {
    prismaMock.application.findUnique.mockResolvedValue(
      row({ status: "interview" }),
    )
    locked({ id: "a1", status: "interview" })
    prismaMock.application.update.mockResolvedValue(
      row({ status: "interview" }),
    )
    await putOne(
      json("http://localhost", "PUT", { status: "interview" }),
      ctx(),
    )
    expect(prismaMock.statusChange.create).not.toHaveBeenCalled()
  })

  it("moving back below a status a mail applied reverts that mail's change", async () => {
    prismaMock.application.findUnique.mockResolvedValue(
      row({ status: "interview" }),
    )
    locked({ id: "a1", status: "interview" })
    prismaMock.application.update.mockResolvedValue(
      row({ status: "acknowledged" }),
    )
    prismaMock.statusChange.findMany.mockResolvedValue([
      { id: "c1", status: "interview", source: "mail", eventId: "e1" },
    ])
    prismaMock.emailEvent.findMany.mockResolvedValue([
      { id: "e1", class: "interview_invite" },
    ])
    prismaMock.emailEvent.findFirst.mockResolvedValue(null)
    await putOne(
      json("http://localhost", "PUT", { status: "acknowledged" }),
      ctx(),
    )
    expect(prismaMock.statusChange.updateMany).toHaveBeenCalledWith({
      where: { id: { in: ["c1"] } },
      data: { reverted: true },
    })
    expect(prismaMock.emailEvent.updateMany).toHaveBeenCalledWith({
      where: { id: { in: ["e1"] } },
      data: { effect: "reverted" },
    })
    // The first reply came only from it: cleared.
    expect(prismaMock.application.update).toHaveBeenCalledWith({
      where: { id: "a1" },
      data: { firstReplyAt: null },
    })
  })

  it("answers 404, and 409 for a packet that is being prepared", async () => {
    prismaMock.application.findUnique.mockResolvedValueOnce(null)
    expect(
      (
        await putOne(
          json("http://localhost", "PUT", { status: "offer" }),
          ctx(),
        )
      ).status,
    ).toBe(404)
    prismaMock.application.findUnique.mockResolvedValueOnce(
      row({ warnings: [PREPARING_MARKER] }),
    )
    const res = await putOne(
      json("http://localhost", "PUT", { status: "offer" }),
      ctx(),
    )
    expect(res.status).toBe(409)
    expect(prismaMock.application.update).not.toHaveBeenCalled()
  })

  it("sends 'applied' through the same rule as the button (the date, the job)", async () => {
    markApplied.mockResolvedValue({
      kind: "marked",
      application: row({ status: "applied" }),
    })
    const res = await putOne(
      json("http://localhost", "PUT", { status: "applied" }),
      ctx(),
    )
    expect(res.status).toBe(200)
    expect(markApplied).toHaveBeenCalledWith("a1")
    expect(prismaMock.application.update).not.toHaveBeenCalled()
    expect((await res.json()).alreadyApplied).toBe(false)
  })

  it("a packet that was applied to and has moved on can be put back to 'applied' by the owner: the status and the manual mark are set, the date is not touched", async () => {
    markApplied.mockResolvedValue({
      kind: "unchanged",
      application: row({
        status: "interview",
        appliedAt: new Date("2026-12-01"),
      }),
    })
    locked({ id: "a1", status: "interview" })
    prismaMock.application.update.mockResolvedValue(
      row({ status: "applied", appliedAt: new Date("2026-12-01") }),
    )
    const res = await putOne(
      json("http://localhost", "PUT", { status: "applied" }),
      ctx(),
    )
    expect(res.status).toBe(200)
    expect(prismaMock.application.update).toHaveBeenCalledWith({
      where: { id: "a1" },
      data: { status: "applied", manualStatusAt: expect.any(Date) },
    })
    const body = await res.json()
    expect(body.status).toBe("applied")
    // Something changed, so the page must not say that nothing did.
    expect(body.alreadyApplied).toBe(false)
    expect(prismaMock.statusChange.create).toHaveBeenCalledWith({
      data: {
        applicationId: "a1",
        status: "applied",
        source: "owner",
        eventId: null,
      },
    })
  })

  it("says so, with a 200, when the packet is already 'applied': nothing changed", async () => {
    markApplied.mockResolvedValue({
      kind: "unchanged",
      application: row({
        status: "applied",
        appliedAt: new Date("2026-12-01"),
      }),
    })
    const res = await putOne(
      json("http://localhost", "PUT", { status: "applied" }),
      ctx(),
    )
    expect(res.status).toBe(200)
    expect(prismaMock.application.update).not.toHaveBeenCalled()
    const body = await res.json()
    expect(body.alreadyApplied).toBe(true)
    expect(body.status).toBe("applied")
  })
})

describe("POST /api/applications/[id]/applied", () => {
  it("answers with the packet after marking it", async () => {
    markApplied.mockResolvedValue({
      kind: "marked",
      application: row({ status: "applied", appliedAt: new Date() }),
    })
    const res = await applied(
      new Request("http://localhost", { method: "POST" }),
      ctx(),
    )
    expect(res.status).toBe(200)
    expect((await res.json()).status).toBe("applied")
  })

  it("answers the same, unchanged, the second time", async () => {
    markApplied.mockResolvedValue({
      kind: "unchanged",
      application: row({
        status: "applied",
        appliedAt: new Date("2026-12-01"),
      }),
    })
    const res = await applied(
      new Request("http://localhost", { method: "POST" }),
      ctx(),
    )
    expect(res.status).toBe(200)
  })

  it("answers 404 and 409 (being prepared)", async () => {
    markApplied.mockResolvedValueOnce({ kind: "not_found" })
    expect(
      (
        await applied(
          new Request("http://localhost", { method: "POST" }),
          ctx(),
        )
      ).status,
    ).toBe(404)
    markApplied.mockResolvedValueOnce({ kind: "preparing" })
    const res = await applied(
      new Request("http://localhost", { method: "POST" }),
      ctx(),
    )
    expect(res.status).toBe(409)
    expect((await res.json()).preparing).toBe(true)
  })
})

describe("POST /api/applications/bulk-status", () => {
  const post = (body: unknown) => bulk(json("http://localhost", "POST", body))

  it("updates only the given ids, never a packet that is being prepared, and writes one history row per packet that changed", async () => {
    locked(
      { id: "a1", status: "interview" },
      { id: "a2", status: "no_response" },
      { id: "a3", status: "applied", warnings: [PREPARING_MARKER] },
    )
    prismaMock.application.update.mockResolvedValue({})
    const res = await post({ ids: ["a1", "a2", "a3"], status: "no_response" })
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ updated: 2 })
    const updated = prismaMock.application.update.mock.calls.map(
      (c) => c[0].where.id,
    )
    expect(updated).toEqual(["a1", "a2"])
    expect(prismaMock.application.update).toHaveBeenCalledWith({
      where: { id: "a1" },
      data: { status: "no_response", manualStatusAt: expect.any(Date) },
    })
    // Only a1 changed status: one row.
    expect(prismaMock.statusChange.create).toHaveBeenCalledTimes(1)
    expect(prismaMock.statusChange.create).toHaveBeenCalledWith({
      data: {
        applicationId: "a1",
        status: "no_response",
        source: "owner",
        eventId: null,
      },
    })
  })

  it("a packet that was NULL-warnings-safe: a row with no warnings list is still updated", async () => {
    locked({ id: "a1", status: "applied" })
    prismaMock.application.update.mockResolvedValue({})
    expect(await (await post({ ids: ["a1"], status: "offer" })).json()).toEqual(
      { updated: 1 },
    )
  })

  it("rejects a status outside the list, an empty or oversized list, bad ids and 'applied'", async () => {
    for (const body of [
      { ids: ["a1"], status: "bogus" },
      { ids: [], status: "offer" },
      { ids: Array.from({ length: 201 }, (_, i) => `id${i}`), status: "offer" },
      { ids: [""], status: "offer" },
      { ids: [5], status: "offer" },
      { status: "offer" },
      { ids: ["a1"], status: "applied" },
      "not json",
    ]) {
      expect((await post(body)).status, JSON.stringify(body)).toBe(400)
    }
    expect(prismaMock.application.updateMany).not.toHaveBeenCalled()
  })

  it("says why 'applied' is not allowed in bulk", async () => {
    const res = await post({ ids: ["a1"], status: "applied" })
    expect((await res.json()).error).toMatch(/Mark applied/)
  })
})

describe("GET /api/applications/[id]/cv", () => {
  let dir: string
  beforeEach(async () => {
    dir = await mkdtemp(path.join(tmpdir(), "tailr-cv-route-"))
  })
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true })
  })

  it("answers 404 when pdfPath is null, without looking for a file", async () => {
    prismaMock.application.findUnique.mockResolvedValue(row({ pdfPath: null }))
    const res = await cv(new Request("http://localhost"), ctx())
    expect(res.status).toBe(404)
    expect(resolvePacketPdf).not.toHaveBeenCalled()
  })

  it("answers 404 when the path is refused or the file is gone", async () => {
    prismaMock.application.findUnique.mockResolvedValue(row())
    resolvePacketPdf.mockResolvedValue(null)
    expect((await cv(new Request("http://localhost"), ctx())).status).toBe(404)
  })

  it("answers 404 for a packet that does not exist or is being prepared", async () => {
    prismaMock.application.findUnique.mockResolvedValueOnce(null)
    expect((await cv(new Request("http://localhost"), ctx())).status).toBe(404)
    prismaMock.application.findUnique.mockResolvedValueOnce(
      row({ warnings: [PREPARING_MARKER] }),
    )
    expect((await cv(new Request("http://localhost"), ctx())).status).toBe(404)
    expect(resolvePacketPdf).not.toHaveBeenCalled()
  })

  it("streams the PDF as a PDF, inline, never as a page", async () => {
    const file = path.join(dir, "cv.pdf")
    await writeFile(file, "%PDF-1.4 hello")
    prismaMock.application.findUnique.mockResolvedValue(row())
    resolvePacketPdf.mockResolvedValue(file)
    const res = await cv(new Request("http://localhost"), ctx())
    expect(res.status).toBe(200)
    expect(res.headers.get("content-type")).toBe("application/pdf")
    expect(res.headers.get("content-disposition")).toMatch(
      /^inline; filename="cv-a1\.pdf"$/,
    )
    expect(res.headers.get("x-content-type-options")).toBe("nosniff")
    expect(await res.text()).toBe("%PDF-1.4 hello")
    expect(resolvePacketPdf).toHaveBeenCalledWith({
      id: "a1",
      pdfPath: "saved/applications/a1/cv.pdf",
    })
  })
})

describe("POST /api/applications/[id]/pdf (render again)", () => {
  it("answers with the packet after a new PDF", async () => {
    rerenderPdf.mockResolvedValue(row())
    const res = await rerender(
      new Request("http://localhost", { method: "POST" }),
      ctx(),
    )
    expect(res.status).toBe(200)
    expect((await res.json()).id).toBe("a1")
  })

  it.each([
    ["not_found", 404],
    ["preparing", 409],
    ["no_variant", 400],
    ["no_profile", 400],
    ["render_failed", 500],
  ] as const)("maps %s to %i with a plain message", async (code, status) => {
    rerenderPdf.mockRejectedValueOnce(
      new RerenderError(code, `message for ${code}`),
    )
    const res = await rerender(
      new Request("http://localhost", { method: "POST" }),
      ctx(),
    )
    expect(res.status).toBe(status)
    expect((await res.json()).error).toBe(`message for ${code}`)
  })

  it.each([
    ["has_pdf", true],
    ["applied", true],
    ["busy", false],
  ] as const)(
    "answers 409 for %s, and says whether forcing would help",
    async (code, needsForce) => {
      rerenderPdf.mockRejectedValueOnce(
        new RerenderError(code, `message for ${code}`),
      )
      const res = await rerender(
        new Request("http://localhost", { method: "POST" }),
        ctx(),
      )
      expect(res.status).toBe(409)
      const body = await res.json()
      expect(body.error).toBe(`message for ${code}`)
      expect(body.needsForce === true).toBe(needsForce)
    },
  )

  it("passes force only when the body says exactly force: true", async () => {
    rerenderPdf.mockResolvedValue(row())
    const send = (body: unknown) =>
      rerender(
        new Request("http://localhost", {
          method: "POST",
          body: typeof body === "string" ? body : JSON.stringify(body),
        }),
        ctx(),
      )
    await send({ force: true })
    expect(rerenderPdf).toHaveBeenLastCalledWith("a1", { force: true })
    for (const body of [
      { force: "true" },
      { force: 1 },
      {},
      "not json",
      null,
    ]) {
      await send(body)
      expect(rerenderPdf).toHaveBeenLastCalledWith("a1", { force: false })
    }
    await rerender(new Request("http://localhost", { method: "POST" }), ctx())
    expect(rerenderPdf).toHaveBeenLastCalledWith("a1", { force: false })
  })

  it("answers a fixed message for anything else, never the error text", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {})
    rerenderPdf.mockRejectedValueOnce(new Error("secret postgres://u:p@h/db"))
    const res = await rerender(
      new Request("http://localhost", { method: "POST" }),
      ctx(),
    )
    expect(res.status).toBe(500)
    expect(JSON.stringify(await res.json())).not.toContain("secret")
  })
})
