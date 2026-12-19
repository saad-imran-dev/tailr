import { NextRequest } from "next/server"
import { beforeEach, describe, expect, it, vi } from "vitest"

const { prismaMock, readiness, assertReady, run } = vi.hoisted(() => ({
  prismaMock: {
    jobPosting: { findMany: vi.fn(), updateMany: vi.fn(), count: vi.fn() },
  },
  readiness: vi.fn(),
  assertReady: vi.fn(),
  run: vi.fn(),
}))
vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }))
vi.mock("@/lib/readiness", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/readiness")>()),
  profileReadiness: readiness,
  assertReady,
}))
vi.mock("@/lib/jobs/score-runner", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/jobs/score-runner")>()),
  scoreNewJobs: run,
}))

import { POST as dismiss } from "@/app/api/jobs/[id]/dismiss/route"
import { GET } from "@/app/api/jobs/route"
import { GET as runs } from "@/app/api/jobs/runs/route"
import { POST as score } from "@/app/api/jobs/score/route"
import { resetRuns, runsSnapshot } from "@/lib/jobs/runs"
import { ReadinessError } from "@/lib/readiness"

const get = (qs = "") =>
  GET(
    new NextRequest(`http://localhost/api/jobs${qs}`, {
      headers: { host: "localhost" },
    }),
  )
const args = () => prismaMock.jobPosting.findMany.mock.calls[0][0]
const where = () => args().where

beforeEach(() => {
  vi.clearAllMocks()
  resetRuns()
  readiness.mockResolvedValue({ ready: true, missing: [] })
  assertReady.mockResolvedValue(undefined)
  prismaMock.jobPosting.findMany.mockResolvedValue([])
})

describe("GET /api/jobs", () => {
  it("defaults to shortlisted jobs and returns the readiness with them", async () => {
    const jobs = [
      {
        id: "j1",
        status: "shortlisted",
        description: "short text",
        score: { score: 4 },
      },
    ]
    prismaMock.jobPosting.findMany.mockResolvedValue(jobs)
    const res = await get()
    expect(await res.json()).toEqual({
      ready: true,
      missing: [],
      jobs: [{ ...jobs[0], descriptionTruncated: false }],
    })
    expect(where()).toEqual({ status: "shortlisted" })
    expect(args().include).toEqual({ score: true })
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
    expect(where().OR).toEqual([
      { title: { contains: "Node", mode: "insensitive" } },
      { company: { contains: "Node", mode: "insensitive" } },
      { location: { contains: "Node", mode: "insensitive" } },
    ])
  })

  it("escapes % and _ (and the backslash) in q so they are not wildcards", async () => {
    await get(`?q=${encodeURIComponent("50%_off\\x")}`)
    expect(where().OR[0]).toEqual({
      title: { contains: "50\\%\\_off\\\\x", mode: "insensitive" },
    })
  })

  it("cuts q to 100 characters", async () => {
    await get(`?q=${"a".repeat(150)}`)
    expect(where().OR[0].title.contains).toBe("a".repeat(100))
  })

  it("ignores an empty or blank q", async () => {
    await get("?q=%20%20")
    expect(where()).toEqual({ status: "shortlisted" })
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

  it("orders shortlisted jobs by score descending, then newest first", async () => {
    await get()
    expect(args().orderBy).toEqual([
      { score: { score: "desc" } },
      { fetchedAt: "desc" },
      { id: "asc" },
    ])
  })

  it.each(["scored", "new", "dismissed", "applied", "filtered_out"])(
    "orders %s jobs newest first (a score order would put the unscored first)",
    async (status) => {
      await get(`?status=${status}`)
      expect(args().orderBy).toEqual([{ fetchedAt: "desc" }, { id: "asc" }])
    },
  )

  it("bounds the result", async () => {
    await get()
    expect(args().take).toBe(200)
  })

  it("truncates descriptions to 600 characters and says so", async () => {
    prismaMock.jobPosting.findMany.mockResolvedValue([
      { id: "a", description: "x".repeat(601) },
      { id: "b", description: "y".repeat(600) },
      { id: "c", description: "z" },
    ])
    const { jobs } = await (await get()).json()
    expect(
      jobs.map((j: any) => [j.description.length, j.descriptionTruncated]),
    ).toEqual([
      [600, true],
      [600, false],
      [1, false],
    ])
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

const deferred = () => {
  let resolve!: (v: unknown) => void
  const promise = new Promise<unknown>((r) => {
    resolve = r
  })
  return { promise, resolve }
}

const settled = () =>
  vi.waitFor(() => expect(runsSnapshot().score.running).toBe(false))

describe("POST /api/jobs/score", () => {
  const summary = {
    scored: 2,
    shortlisted: 1,
    closed: 0,
    shortDescriptions: 0,
    noCoreItems: 0,
    errors: [],
  }

  it("answers 202 { started: true } at once and runs in the background", async () => {
    const d = deferred()
    run.mockReturnValue(d.promise)
    const res = await score(new Request("http://localhost/"))
    expect(res.status).toBe(202)
    expect(await res.json()).toEqual({ started: true })
    expect(run).toHaveBeenCalledTimes(1)
    expect(runsSnapshot().score.running).toBe(true)
    d.resolve(summary)
    await settled()
    expect(runsSnapshot().score.lastSummary).toEqual(summary)
  })

  it("serves the calibration counters through the runs endpoint, additively", async () => {
    const withCounters = {
      ...summary,
      partialRequirements: 7,
      unjudgedRequirements: 2,
      shortlistedAbove4: 1,
    }
    run.mockResolvedValueOnce(withCounters)
    await score(new Request("http://localhost/"))
    await settled()
    const body = await (await runs(new Request("http://localhost/"))).json()
    expect(body.score.lastSummary).toEqual(withCounters)
    expect(Object.keys(body.score).sort()).toEqual(
      ["lastFailed", "lastFinishedAt", "lastSummary", "running"].sort(),
    )
  })

  it("answers 409 { running: true } while a run is in progress, without starting another", async () => {
    const d = deferred()
    run.mockReturnValue(d.promise)
    await score(new Request("http://localhost/"))
    const res = await score(new Request("http://localhost/"))
    expect(res.status).toBe(409)
    expect(await res.json()).toEqual({ running: true })
    expect(run).toHaveBeenCalledTimes(1)
    d.resolve(summary)
    await settled()
  })

  it("answers 409 { missing } before anything starts when not ready", async () => {
    assertReady.mockRejectedValue(
      new ReadinessError(["Profile", "A CV variant"]),
    )
    const res = await score(new Request("http://localhost/"))
    expect(res.status).toBe(409)
    expect(await res.json()).toEqual({ missing: ["Profile", "A CV variant"] })
    expect(run).not.toHaveBeenCalled()
    expect(runsSnapshot().score.running).toBe(false)
  })

  it("releases the guard when the run throws, so the next start works", async () => {
    run.mockRejectedValueOnce(new Error("connect ECONNREFUSED password=tailr"))
    expect((await score(new Request("http://localhost/"))).status).toBe(202)
    await settled()
    expect(JSON.stringify(runsSnapshot())).not.toMatch(/ECONNREFUSED|tailr/)
    run.mockResolvedValueOnce(summary)
    expect((await score(new Request("http://localhost/"))).status).toBe(202)
    await settled()
    expect(runsSnapshot().score.lastSummary).toEqual(summary)
  })

  it("answers 500 with a fixed message when the readiness check itself fails", async () => {
    assertReady.mockRejectedValue(
      new Error("connect ECONNREFUSED password=tailr"),
    )
    const res = await score(new Request("http://localhost/"))
    expect(res.status).toBe(500)
    expect(JSON.stringify(await res.json())).not.toMatch(/ECONNREFUSED|tailr/)
    expect(run).not.toHaveBeenCalled()
  })
})

describe("GET /api/jobs/runs", () => {
  it("shows idle, then running, then the summary", async () => {
    const idle = {
      running: false,
      lastSummary: null,
      lastFinishedAt: null,
      lastFailed: false,
    }
    expect(await (await runs(new Request("http://localhost/"))).json()).toEqual(
      { discover: idle, score: idle },
    )
    const d = deferred()
    run.mockReturnValue(d.promise)
    await score(new Request("http://localhost/"))
    const during = await (await runs(new Request("http://localhost/"))).json()
    expect(during.score).toEqual({
      running: true,
      lastSummary: null,
      lastFinishedAt: null,
      lastFailed: false,
    })
    d.resolve({ scored: 5 })
    await settled()
    const after = await (await runs(new Request("http://localhost/"))).json()
    expect(after.score).toMatchObject({
      running: false,
      lastSummary: { scored: 5 },
    })
    expect(typeof after.score.lastFinishedAt).toBe("string")
    expect(after.discover.running).toBe(false)
  })

  it("shows a failed run as lastFailed, with no summary and no error text", async () => {
    run.mockRejectedValueOnce(new Error("connect ECONNREFUSED password=tailr"))
    await score(new Request("http://localhost/"))
    await settled()
    const body = await (await runs(new Request("http://localhost/"))).json()
    expect(body.score).toMatchObject({
      running: false,
      lastSummary: null,
      lastFailed: true,
    })
    expect(typeof body.score.lastFinishedAt).toBe("string")
    expect(JSON.stringify(body)).not.toMatch(/ECONNREFUSED|tailr/)
  })

  it("never serves old counts under a failed run", async () => {
    run.mockResolvedValueOnce({ scored: 9 })
    await score(new Request("http://localhost/"))
    await settled()
    run.mockRejectedValueOnce(new Error("boom"))
    await score(new Request("http://localhost/"))
    await settled()
    const body = await (await runs(new Request("http://localhost/"))).json()
    expect(body.score.lastFailed).toBe(true)
    expect(body.score.lastSummary).toBeNull()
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
