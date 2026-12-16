import { runDiscovery } from "@/lib/jobs/discover"
import { startRun } from "@/lib/jobs/runs"
import { ReadinessError, assertReady } from "@/lib/readiness"
import { NextResponse } from "next/server"

export const dynamic = "force-dynamic"

// Discovery can take minutes, so the run starts in the background and the page
// polls GET /api/jobs/runs. Readiness is checked first, so a profile that is
// not ready is told what is missing and nothing starts.
export async function POST() {
  try {
    await assertReady()
  } catch (err) {
    if (err instanceof ReadinessError) {
      return NextResponse.json({ missing: err.missing }, { status: 409 })
    }
    // The error text can name hosts or credentials; the page only needs to know it failed.
    return NextResponse.json(
      { error: "Discovery failed. Check the server log." },
      { status: 500 },
    )
  }
  if (!startRun("discover", () => runDiscovery())) {
    return NextResponse.json({ running: true }, { status: 409 })
  }
  return NextResponse.json({ started: true }, { status: 202 })
}
