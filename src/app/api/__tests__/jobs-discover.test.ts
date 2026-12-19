import { beforeEach, describe, expect, it, vi } from "vitest"

const { run, assertReady } = vi.hoisted(() => ({
  run: vi.fn(),
  assertReady: vi.fn(),
}))
vi.mock("@/lib/jobs/discover", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/jobs/discover")>()
  return { ...actual, runDiscovery: run }
})
vi.mock("@/lib/readiness", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/readiness")>()),
  assertReady,
}))

import { POST } from "@/app/api/jobs/discover/route"
import { resetRuns, runsSnapshot } from "@/lib/jobs/runs"
import { ReadinessError } from "@/lib/readiness"

const summary = {
  profiles: [
    {
      name: "italy",
      fetched: 3,
      created: 2,
      duplicates: 1,
      requalified: 0,
      filteredOut: { language: 0 },
      errors: [],
    },
  ],
}

const deferred = () => {
  let resolve!: (v: unknown) => void
  const promise = new Promise<unknown>((r) => {
    resolve = r
  })
  return { promise, resolve }
}

const settled = () =>
  vi.waitFor(() => expect(runsSnapshot().discover.running).toBe(false))

beforeEach(() => {
  vi.clearAllMocks()
  resetRuns()
  assertReady.mockResolvedValue(undefined)
})

describe("POST /api/jobs/discover", () => {
  it("answers 202 { started: true } at once and keeps the summary for the runs endpoint", async () => {
    const d = deferred()
    run.mockReturnValue(d.promise)
    const res = await POST(new Request("http://localhost/"))
    expect(res.status).toBe(202)
    expect(await res.json()).toEqual({ started: true })
    expect(runsSnapshot().discover.running).toBe(true)
    d.resolve(summary)
    await settled()
    expect(runsSnapshot().discover.lastSummary).toEqual(summary)
    expect(run).toHaveBeenCalledTimes(1)
  })

  it("redacts the error lines before they are stored and served", async () => {
    run.mockResolvedValue({
      profiles: [
        {
          ...summary.profiles[0],
          errors: [
            "jobspy: connect ECONNREFUSED 127.0.0.1:55432 postgresql://u:p@db.internal:5432/x",
            "board: fetch failed https://boards.greenhouse.io/acme?token=SECRET at /Users/saad/tailr/src/x.ts:1:1",
          ],
        },
      ],
    })
    await POST(new Request("http://localhost/"))
    await settled()
    const stored = JSON.stringify(runsSnapshot().discover.lastSummary)
    for (const leak of [
      "127.0.0.1",
      "55432",
      "postgresql",
      "SECRET",
      "greenhouse",
      "/Users",
      "x.ts",
    ]) {
      expect(stored).not.toContain(leak)
    }
    // the counts and the shape are untouched
    const { profiles } = runsSnapshot().discover.lastSummary as typeof summary
    expect(profiles[0]).toMatchObject({ name: "italy", fetched: 3, created: 2 })
    expect((profiles[0].errors as string[]).length).toBe(2)
  })

  it("answers 409 { running: true } while a run is in progress", async () => {
    const d = deferred()
    run.mockReturnValue(d.promise)
    await POST(new Request("http://localhost/"))
    const res = await POST(new Request("http://localhost/"))
    expect(res.status).toBe(409)
    expect(await res.json()).toEqual({ running: true })
    expect(run).toHaveBeenCalledTimes(1)
    d.resolve(summary)
    await settled()
  })

  it("answers 409 with { missing } before anything starts when not ready", async () => {
    assertReady.mockRejectedValue(
      new ReadinessError(["Profile", "A CV variant"]),
    )
    const res = await POST(new Request("http://localhost/"))
    expect(res.status).toBe(409)
    expect(await res.json()).toEqual({ missing: ["Profile", "A CV variant"] })
    expect(run).not.toHaveBeenCalled()
  })

  it("releases the guard after a thrown error and hides its text", async () => {
    run.mockRejectedValueOnce(
      new Error("connect ECONNREFUSED 127.0.0.1:55432 password=tailr"),
    )
    expect((await POST(new Request("http://localhost/"))).status).toBe(202)
    await settled()
    expect(JSON.stringify(runsSnapshot())).not.toMatch(/ECONNREFUSED|tailr/)
    run.mockResolvedValueOnce(summary)
    expect((await POST(new Request("http://localhost/"))).status).toBe(202)
    await settled()
  })

  it("answers 500 with a fixed message and no internals when the readiness check fails", async () => {
    assertReady.mockRejectedValue(
      new Error("connect ECONNREFUSED 127.0.0.1:55432 password=tailr"),
    )
    const res = await POST(new Request("http://localhost/"))
    expect(res.status).toBe(500)
    expect(JSON.stringify(await res.json())).not.toMatch(
      /ECONNREFUSED|55432|tailr/,
    )
  })
})
