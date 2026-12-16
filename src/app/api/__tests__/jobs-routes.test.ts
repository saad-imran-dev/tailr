import { NextRequest } from "next/server"
import { beforeEach, describe, expect, it, vi } from "vitest"

const { prismaMock, readiness, run } = vi.hoisted(() => ({
  prismaMock: {
    jobPosting: { findMany: vi.fn(), updateMany: vi.fn(), count: vi.fn() },
  },
  readiness: vi.fn(),
  run: vi.fn(),
}))
vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }))
vi.mock("@/lib/readiness", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/readiness")>()),
  profileReadiness: readiness,
}))
vi.mock("@/lib/jobs/score-runner", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/jobs/score-runner")>()),
  runScoring: run,
}))

import { POST as dismiss } from "@/app/api/jobs/[id]/dismiss/route"
import { GET } from "@/app/api/jobs/route"
import { POST as score } from "@/app/api/jobs/score/route"
import { ScoreBusyError } from "@/lib/jobs/score-runner"
import { ReadinessError } from "@/lib/readiness"

const get = (qs = "") => GET(new NextRequest(`http://localhost/api/jobs${qs}`))
const where = () => prismaMock.jobPosting.findMany.mock.calls[0][0].where

beforeEach(() => {
  vi.clearAllMocks()
  readiness.mockResolvedValue({ ready: true, missing: [] })
  prismaMock.jobPosting.findMany.mockResolvedValue([])
})

describe("GET /api/jobs", () => {
  it("defaults to shortlisted jobs and returns the readiness with them", async () => {
    const jobs = [{ id: "j1", status: "shortlisted", score: { score: 4 } }]
    prismaMock.jobPosting.findMany.mockResolvedValue(jobs)
    const res = await get()
    expect(await res.json()).toEqual({ ready: true, missing: [], jobs })
    expect(where()).toEqual({ status: "shortlisted" })
    expect(prismaMock.jobPosting.findMany.mock.calls[0][0].include).toEqual({
      score: true,
    })
  })

  it("returns no jobs, and does not query, when the profile is not ready", async () => {
    readiness.mockResolvedValue({ ready: false, missing: ["Profile"] })
    const res = await get()
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({
      ready: false,
      missing: ["Profile"],
      jobs: [],
    })
    expect(prismaMock.jobPosting.findMany).not.toHaveBeenCalled()
  })

  it("filters by status", async () => {
    await get("?status=scored")
    expect(where()).toEqual({ status: "scored" })
  })

  it("filters by profileId", async () => {
    await get("?profileId=p1")
    expect(where()).toEqual({ status: "shortlisted", searchProfileId: "p1" })
  })

  it("filters by minScore on the score row", async () => {
    await get("?minScore=3.5")
    expect(where()).toEqual({
      status: "shortlisted",
      score: { score: { gte: 3.5 } },
    })
  })

  it("filters by q on title, company and location, ignoring case", async () => {
    await get("?q=Node")
    expect(where()).toEqual({
      status: "shortlisted",
      OR: [
        { title: { contains: "Node", mode: "insensitive" } },
        { company: { contains: "Node", mode: "insensitive" } },
        { location: { contains: "Node", mode: "insensitive" } },
      ],
    })
  })

  it("combines every filter", async () => {
    await get("?status=scored&profileId=p1&minScore=2&q=x")
    expect(where()).toMatchObject({
      status: "scored",
      searchProfileId: "p1",
      score: { score: { gte: 2 } },
    })
    expect(where().OR).toHaveLength(3)
  })

  it("orders by score, then newest, and bounds the result", async () => {
    await get()
    const args = prismaMock.jobPosting.findMany.mock.calls[0][0]
    expect(args.orderBy).toEqual([
      { score: { score: "desc" } },
      { fetchedAt: "desc" },
    ])
    expect(args.take).toBe(200)
  })

  it.each(["?status=bogus", "?minScore=abc", "?minScore=9", "?minScore=-1"])(
    "answers 400 for %s",
    async (qs) => {
      const res = await get(qs)
      expect(res.status).toBe(400)
      expect(prismaMock.jobPosting.findMany).not.toHaveBeenCalled()
    },
  )
})

describe("POST /api/jobs/score", () => {
  it("returns the summary", async () => {
    const summary = {
      scored: 2,
      shortlisted: 1,
      closed: 0,
      shortDescriptions: 0,
      errors: [],
    }
    run.mockResolvedValue(summary)
    const res = await score()
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual(summary)
  })

  it("answers 409 with { missing } when not ready", async () => {
    run.mockRejectedValue(new ReadinessError(["Profile", "A CV variant"]))
    const res = await score()
    expect(res.status).toBe(409)
    expect(await res.json()).toEqual({ missing: ["Profile", "A CV variant"] })
  })

  it("answers 409 with an error when a run is already in progress", async () => {
    run.mockRejectedValue(new ScoreBusyError())
    const res = await score()
    expect(res.status).toBe(409)
    const body = await res.json()
    expect(body.error).toMatch(/already in progress/)
    expect(body).not.toHaveProperty("missing")
  })

  it("answers 500 with a fixed message and no internals", async () => {
    run.mockRejectedValue(new Error("connect ECONNREFUSED password=tailr"))
    const res = await score()
    expect(res.status).toBe(500)
    expect(JSON.stringify(await res.json())).not.toMatch(/ECONNREFUSED|tailr/)
  })
})

describe("POST /api/jobs/[id]/dismiss", () => {
  const call = (id: string) =>
    dismiss(new Request("http://localhost/x", { method: "POST" }), {
      params: Promise.resolve({ id }),
    })

  it("sets the status to dismissed", async () => {
    prismaMock.jobPosting.updateMany.mockResolvedValue({ count: 1 })
    const res = await call("j1")
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ id: "j1", status: "dismissed" })
    expect(prismaMock.jobPosting.updateMany).toHaveBeenCalledWith({
      where: { id: "j1", status: { not: "applied" } },
      data: { status: "dismissed" },
    })
  })

  it("answers 404 for an unknown job", async () => {
    prismaMock.jobPosting.updateMany.mockResolvedValue({ count: 0 })
    prismaMock.jobPosting.count.mockResolvedValue(0)
    expect((await call("nope")).status).toBe(404)
  })

  it("answers 409 for a job that was applied to, and leaves it", async () => {
    prismaMock.jobPosting.updateMany.mockResolvedValue({ count: 0 })
    prismaMock.jobPosting.count.mockResolvedValue(1)
    const res = await call("j1")
    expect(res.status).toBe(409)
    expect((await res.json()).error).toMatch(/applied/)
  })
})
