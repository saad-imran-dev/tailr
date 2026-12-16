import { beforeEach, describe, expect, it, vi } from "vitest"
import { resetRuns, runsSnapshot, startRun } from "../runs"

const NOW = new Date("2026-12-16T12:00:00Z")
const deferred = <T>() => {
  let resolve!: (v: T) => void
  let reject!: (e: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

beforeEach(() => resetRuns())

describe("background runs", () => {
  it("starts idle", () => {
    expect(runsSnapshot()).toEqual({
      discover: { running: false, lastSummary: null, lastFinishedAt: null },
      score: { running: false, lastSummary: null, lastFinishedAt: null },
    })
  })

  it("is running while the work runs, then holds the summary and the time", async () => {
    const d = deferred<{ scored: number }>()
    expect(
      startRun(
        "score",
        () => d.promise,
        () => NOW,
      ),
    ).toBe(true)
    expect(runsSnapshot().score).toEqual({
      running: true,
      lastSummary: null,
      lastFinishedAt: null,
    })
    d.resolve({ scored: 3 })
    await vi.waitFor(() => expect(runsSnapshot().score.running).toBe(false))
    expect(runsSnapshot().score).toEqual({
      running: false,
      lastSummary: { scored: 3 },
      lastFinishedAt: NOW.toISOString(),
    })
  })

  it("refuses a second start while running, and the two kinds are independent", async () => {
    const d = deferred<unknown>()
    expect(startRun("score", () => d.promise)).toBe(true)
    const second = vi.fn(async () => 1)
    expect(startRun("score", second)).toBe(false)
    expect(second).not.toHaveBeenCalled()
    expect(startRun("discover", async () => ({ profiles: [] }))).toBe(true)
    d.resolve(null)
    await vi.waitFor(() => expect(runsSnapshot().score.running).toBe(false))
  })

  it("releases the guard after a thrown error and keeps the old summary", async () => {
    startRun("score", async () => ({ scored: 1 }))
    await vi.waitFor(() => expect(runsSnapshot().score.running).toBe(false))
    startRun("score", async () => {
      throw new Error("boom /Users/x/secret.ts")
    })
    await vi.waitFor(() => expect(runsSnapshot().score.running).toBe(false))
    const after = runsSnapshot().score
    expect(after.lastSummary).toEqual({ scored: 1 })
    expect(JSON.stringify(runsSnapshot())).not.toContain("secret")
    // and a new run can start
    expect(startRun("score", async () => ({ scored: 2 }))).toBe(true)
    await vi.waitFor(() =>
      expect(runsSnapshot().score.lastSummary).toEqual({ scored: 2 }),
    )
  })

  it("releases the guard when the work throws before returning a promise", async () => {
    expect(
      startRun("discover", () => {
        throw new Error("sync")
      }),
    ).toBe(true)
    await vi.waitFor(() => expect(runsSnapshot().discover.running).toBe(false))
    expect(startRun("discover", async () => 1)).toBe(true)
  })

  it("marks the finish time even when the run failed", async () => {
    startRun(
      "score",
      async () => {
        throw new Error("x")
      },
      () => NOW,
    )
    await vi.waitFor(() => expect(runsSnapshot().score.running).toBe(false))
    expect(runsSnapshot().score.lastFinishedAt).toBe(NOW.toISOString())
  })
})
