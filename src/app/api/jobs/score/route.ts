import { ScoreBusyError, runScoring } from "@/lib/jobs/score-runner"
import { ReadinessError } from "@/lib/readiness"
import { NextResponse } from "next/server"

export const dynamic = "force-dynamic"

export async function POST() {
  try {
    return NextResponse.json(await runScoring())
  } catch (err) {
    if (err instanceof ReadinessError) {
      return NextResponse.json({ missing: err.missing }, { status: 409 })
    }
    if (err instanceof ScoreBusyError) {
      return NextResponse.json({ error: err.message }, { status: 409 })
    }
    // The error text can name hosts or credentials; the page only needs to know it failed.
    return NextResponse.json(
      { error: "Scoring failed. Check the server log." },
      { status: 500 },
    )
  }
}
