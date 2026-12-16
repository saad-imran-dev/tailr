// The state of the background discovery and scoring runs, in memory. The server
// is one long-lived local process; the state sits on globalThis so every route
// bundle sees the same one.
export type RunKind = "discover" | "score"

type RunState = {
  running: boolean
  lastSummary: unknown
  lastFinishedAt: string | null
  // The last run threw. No error text is kept: it can name paths and hosts (the
  // server log has it).
  lastFailed: boolean
}

const blank = (): Record<RunKind, RunState> => ({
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

const g = globalThis as { __tailrRuns?: Record<RunKind, RunState> }
const runs = (): Record<RunKind, RunState> => {
  g.__tailrRuns ??= blank()
  return g.__tailrRuns
}

export const runsSnapshot = () => structuredClone(runs())

// For the tests: forget the runs of this process.
export function resetRuns() {
  g.__tailrRuns = blank()
}

// Starts the work and returns at once. False when this kind is already running.
// A run that throws releases the guard, is marked failed and clears the summary
// (old counts must never show under a failed run); a run that succeeds holds its
// summary and is not failed.
export function startRun(
  kind: RunKind,
  work: () => Promise<unknown>,
  now: () => Date = () => new Date(),
): boolean {
  const state = runs()[kind]
  if (state.running) return false
  state.running = true
  void (async () => {
    try {
      state.lastSummary = await work()
      state.lastFailed = false
    } catch {
      state.lastSummary = null
      state.lastFailed = true
    } finally {
      state.lastFinishedAt = now().toISOString()
      state.running = false
    }
  })()
  return true
}
