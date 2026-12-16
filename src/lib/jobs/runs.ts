// The state of the background discovery and scoring runs, in memory. The server
// is one long-lived local process; the state sits on globalThis so every route
// bundle sees the same one.
export type RunKind = "discover" | "score"

type RunState = {
  running: boolean
  lastSummary: unknown
  lastFinishedAt: string | null
}

const blank = (): Record<RunKind, RunState> => ({
  discover: { running: false, lastSummary: null, lastFinishedAt: null },
  score: { running: false, lastSummary: null, lastFinishedAt: null },
})

const g = globalThis as { __tailrRuns?: Record<RunKind, RunState> }
const runs = (): Record<RunKind, RunState> => {
  g.__tailrRuns ??= blank()
  return g.__tailrRuns
}

export const runsSnapshot = () => structuredClone(runs())

export function resetRuns() {
  g.__tailrRuns = blank()
}

// Starts the work and returns at once. False when this kind is already running.
// A run that throws releases the guard and keeps the previous summary: the error
// text is not kept, it can name paths and hosts (the server log has it).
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
    } catch {
      // see above
    } finally {
      state.lastFinishedAt = now().toISOString()
      state.running = false
    }
  })()
  return true
}
