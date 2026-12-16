import { beforeEach, describe, expect, it, vi } from "vitest"

const { prismaMock } = vi.hoisted(() => ({
  prismaMock: {
    application: { findMany: vi.fn() },
    cvVariant: { findMany: vi.fn() },
    searchProfile: { findMany: vi.fn() },
  },
}))
vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }))

import { GET } from "../insights/route"

const T0 = new Date("2026-11-01T09:00:00Z")
const row = (over: Record<string, unknown> = {}) => ({
  status: "applied",
  score: 4.1,
  appliedAt: T0,
  firstReplyAt: new Date(T0.getTime() + 2 * 86_400_000),
  cvVariantId: "v1",
  searchProfileId: "p1",
  statusChanges: [{ status: "interview", source: "mail", reverted: false }],
  job: { source: "greenhouse", ats: "greenhouse", location: "Rome, Italy" },
  events: [
    {
      receivedAt: new Date(T0.getTime() + 2 * 86_400_000),
      matchedBy: "alias",
      class: "interview_invite",
      effect: "applied",
      resolution: "none",
    },
  ],
  ...over,
})
const get = (qs = "") =>
  GET(new Request(`http://localhost/api/insights${qs}`) as never)

beforeEach(() => {
  vi.clearAllMocks()
  prismaMock.application.findMany.mockResolvedValue([])
  prismaMock.cvVariant.findMany.mockResolvedValue([
    { id: "v1", name: "Backend" },
  ])
  prismaMock.searchProfile.findMany.mockResolvedValue([
    { id: "p1", name: "Remote", jobTypes: ["full_time"] },
  ])
})

describe("GET /api/insights", () => {
  it("returns the overall row and every dimension", async () => {
    prismaMock.application.findMany.mockResolvedValue([row(), row()])
    const res = await get()
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.overall).toMatchObject({
      applied: 2,
      replied: 2,
      interviews: 2,
      lowSample: true,
    })
    expect(Object.keys(body.dimensions)).toEqual([
      "cvVariant",
      "searchProfile",
      "source",
      "ats",
      "tier",
      "country",
      "jobType",
    ])
    expect(body.dimensions.cvVariant[0]).toMatchObject({
      key: "Backend",
      applied: 2,
      medianDaysToFirstReply: 2,
    })
    expect(body.dimensions.country[0].key).toBe("IT")
    expect(body.dimensions.tier[0].key).toBe(">=4")
    expect(body.dimensions.jobType[0].key).toBe("full_time")
    expect(body.minApplications).toBe(20)
  })

  it("one dimension on request, and an unknown one is 400", async () => {
    prismaMock.application.findMany.mockResolvedValue([row()])
    const body = await (await get("?dimension=ats")).json()
    expect(Object.keys(body.dimensions)).toEqual(["ats"])
    const bad = await get("?dimension=password")
    expect(bad.status).toBe(400)
    expect(await bad.json()).toEqual({ error: "unknown_dimension" })
  })

  it("reads only applied packets, bounded, and selects no mail text, address or id of a mail", async () => {
    await get()
    const arg = prismaMock.application.findMany.mock.calls[0][0]
    expect(arg.where).toEqual({ appliedAt: { not: null } })
    expect(arg.take).toBeLessThanOrEqual(10_000)
    const selected = JSON.stringify(arg.select)
    expect(selected).toContain("statusChanges")
    expect(selected).not.toMatch(
      /snippet|subject|fromAddr|messageId|summaryText|coverLetter|alias/,
    )
  })

  it("no applications: zeros and empty tables, no error, no NaN", async () => {
    const res = await get()
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.overall).toMatchObject({
      applied: 0,
      replied: 0,
      medianDaysToFirstReply: null,
    })
    for (const rows of Object.values(body.dimensions)) expect(rows).toEqual([])
    expect(JSON.stringify(body)).not.toMatch(/NaN|Infinity/)
  })

  it("a failure is a bare code", async () => {
    prismaMock.application.findMany.mockRejectedValue(
      new Error("db password=hunter2"),
    )
    const res = await get()
    expect(res.status).toBe(500)
    expect(await res.text()).toBe(JSON.stringify({ error: "failed" }))
  })

  it("is never cached", async () => {
    expect((await import("../insights/route")).dynamic).toBe("force-dynamic")
  })
})
