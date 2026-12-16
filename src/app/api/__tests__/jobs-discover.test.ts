import { beforeEach, describe, expect, it, vi } from "vitest"

const { run } = vi.hoisted(() => ({ run: vi.fn() }))
vi.mock("@/lib/jobs/discover", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/jobs/discover")>()
  return { ...actual, runDiscovery: run }
})

import { POST } from "@/app/api/jobs/discover/route"
import { DiscoveryBusyError } from "@/lib/jobs/discover"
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

beforeEach(() => {
  vi.clearAllMocks()
})

describe("POST /api/jobs/discover", () => {
  it("returns the summary", async () => {
    run.mockResolvedValue(summary)
    const res = await POST()
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual(summary)
    expect(run).toHaveBeenCalledTimes(1)
  })

  it("answers 409 with { missing } when the readiness gate is not ready", async () => {
    run.mockRejectedValue(new ReadinessError(["Profile", "A CV variant"]))
    const res = await POST()
    expect(res.status).toBe(409)
    expect(await res.json()).toEqual({ missing: ["Profile", "A CV variant"] })
  })

  it("answers 409 with an error when a run is already in progress", async () => {
    run.mockRejectedValue(new DiscoveryBusyError())
    const res = await POST()
    expect(res.status).toBe(409)
    const body = await res.json()
    expect(body.error).toMatch(/already in progress/)
    expect(body).not.toHaveProperty("missing")
  })

  it("answers 500 with a fixed message and no internals for any other failure", async () => {
    run.mockRejectedValue(
      new Error("connect ECONNREFUSED 127.0.0.1:55432 password=tailr"),
    )
    const res = await POST()
    expect(res.status).toBe(500)
    const text = await res.text()
    expect(text).not.toContain("ECONNREFUSED")
    expect(text).not.toContain("tailr")
    expect(JSON.parse(text).error).toMatch(/discovery failed/i)
  })
})
