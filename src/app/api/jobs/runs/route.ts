import { runsSnapshot } from "@/lib/jobs/runs"
import { NextResponse } from "next/server"

export const dynamic = "force-dynamic"

export async function GET() {
  return NextResponse.json(runsSnapshot())
}
