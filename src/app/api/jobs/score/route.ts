import { guardRequest } from "@/lib/guard-request"
import { startRun } from "@/lib/jobs/runs"
import { scoreNewJobs } from "@/lib/jobs/score-runner"
import { ReadinessError, assertReady } from "@/lib/readiness"
import { NextResponse } from "next/server"

export const dynamic = "force-dynamic"

// Scoring can take minutes, so the run starts in the background and the page
// polls GET /api/jobs/runs. Readiness is checked first, so a profile that is
// not ready is told what is missing and nothing starts.
export async function POST(req: Request) {
  const refused = guardRequest(req)
  if (refused) return refused
  try {
    await assertReady()
  } catch (err) {
    if (err instanceof ReadinessError) {
      return NextResponse.json({ missing: err.missing }, { status: 409 })
    }
    // The error text can name hosts or credentials; the page only needs to know it failed.
    return NextResponse.json(
      { error: "Scoring failed. Check the server log." },
      { status: 500 },
    )
  }
  if (!startRun("score", () => scoreNewJobs())) {
    return NextResponse.json({ running: true }, { status: 409 })
  }
  return NextResponse.json({ started: true }, { status: 202 })
}
