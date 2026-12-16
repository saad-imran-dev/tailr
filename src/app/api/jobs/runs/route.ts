import { guardRequest } from "@/lib/guard-request"
import { runsSnapshot } from "@/lib/jobs/runs"
import { NextResponse } from "next/server"

export const dynamic = "force-dynamic"

export async function GET(req: Request) {
  const refused = guardRequest(req)
  if (refused) return refused
  return NextResponse.json(runsSnapshot())
}
