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
      discover: {
        running: false,
        lastSummary: null,
        lastFinishedAt: null,
        lastFailed: false,
      },
      score: {
        running: false,
        lastSummary: null,
        lastFinishedAt: null,
        lastFailed: false,
      },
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
      lastFailed: false,
    })
    d.resolve({ scored: 3 })
    await vi.waitFor(() => expect(runsSnapshot().score.running).toBe(false))
    expect(runsSnapshot().score).toEqual({
      running: false,
      lastSummary: { scored: 3 },
      lastFinishedAt: NOW.toISOString(),
      lastFailed: false,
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

  it("a thrown error releases the guard, marks the run failed and clears the old summary", async () => {
    startRun("score", async () => ({ scored: 1 }))
    await vi.waitFor(() => expect(runsSnapshot().score.running).toBe(false))
    startRun(
      "score",
      async () => {
        throw new Error("boom /Users/x/secret.ts")
      },
      () => NOW,
    )
    await vi.waitFor(() => expect(runsSnapshot().score.running).toBe(false))
    // never old counts under a failed run, and no error text
    expect(runsSnapshot().score).toEqual({
      running: false,
      lastSummary: null,
      lastFinishedAt: NOW.toISOString(),
      lastFailed: true,
    })
    expect(JSON.stringify(runsSnapshot())).not.toContain("secret")
  })

  it("a success after a failure clears the failed flag and holds the new summary", async () => {
    startRun("score", async () => {
      throw new Error("x")
    })
    await vi.waitFor(() => expect(runsSnapshot().score.lastFailed).toBe(true))
    expect(startRun("score", async () => ({ scored: 2 }))).toBe(true)
    await vi.waitFor(() =>
      expect(runsSnapshot().score).toMatchObject({
        running: false,
        lastFailed: false,
        lastSummary: { scored: 2 },
      }),
    )
  })

  it("a failure in one kind does not touch the other", async () => {
    startRun("discover", async () => ({ profiles: [] }))
    await vi.waitFor(() => expect(runsSnapshot().discover.running).toBe(false))
    startRun("score", async () => {
      throw new Error("x")
    })
    await vi.waitFor(() => expect(runsSnapshot().score.running).toBe(false))
    expect(runsSnapshot().discover).toMatchObject({
      lastFailed: false,
      lastSummary: { profiles: [] },
    })
  })

  it("is not marked failed while a new run is going after a failed one", async () => {
    startRun("score", async () => {
      throw new Error("x")
    })
    await vi.waitFor(() => expect(runsSnapshot().score.lastFailed).toBe(true))
    const d = deferred<unknown>()
    startRun("score", () => d.promise)
    expect(runsSnapshot().score.running).toBe(true)
    d.resolve({ scored: 1 })
    await vi.waitFor(() => expect(runsSnapshot().score.running).toBe(false))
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
