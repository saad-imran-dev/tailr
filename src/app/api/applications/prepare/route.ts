import {
  PacketError,
  type PacketErrorCode,
  isPreparing,
  prepareApplication,
} from "@/lib/apply/packet"
import { guardRequest } from "@/lib/guard-request"
import { profileReadiness } from "@/lib/readiness"
import { NextResponse } from "next/server"
import { z } from "zod"

export const runtime = "nodejs"
export const maxDuration = 120

const bodySchema = z.object({
  jobId: z.string().min(1),
  cvVariantId: z.string().min(1).optional(),
})

const STATUS: Record<PacketErrorCode, number> = {
  no_job: 404,
  no_score: 400,
  no_profile: 400,
  no_variant: 400,
  no_mailbox: 500,
  bad_mailbox: 500,
  bad_id: 500,
}

export async function POST(req: Request) {
  const refused = guardRequest(req)
  if (refused) return refused
  let json: unknown
  try {
    json = await req.json()
  } catch {
    return NextResponse.json(
      { error: "A JSON body is required" },
      { status: 400 },
    )
  }
  const parsed = bodySchema.safeParse(json)
  if (!parsed.success) {
    return NextResponse.json({ error: "jobId is required" }, { status: 400 })
  }

  const { ready, missing } = await profileReadiness()
  if (!ready) return NextResponse.json({ missing }, { status: 409 })

  try {
    const application = await prepareApplication(parsed.data.jobId, {
      cvVariantId: parsed.data.cvVariantId,
    })
    // Another request is still writing this packet: nothing to show yet.
    if (isPreparing(application)) {
      return NextResponse.json(
        { preparing: true, applicationId: application.id },
        { status: 202 },
      )
    }
    return NextResponse.json(application)
  } catch (err) {
    if (err instanceof PacketError) {
      return NextResponse.json(
        { error: err.message },
        { status: STATUS[err.code] },
      )
    }
    // Only the kind of failure: the message can carry connection details.
    console.error(
      "[/api/applications/prepare] failed:",
      err instanceof Error ? err.name : "unknown",
    )
    return NextResponse.json(
      { error: "Preparing the application failed" },
      { status: 500 },
    )
  }
}
