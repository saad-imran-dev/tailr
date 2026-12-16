import { generateCoverLetter } from "@/lib/cover-letter"
import { guardRequest } from "@/lib/guard-request"
import { loadProfileSnapshot } from "@/lib/profile-snapshot"
import { errorLabel } from "@/lib/safe-error"
import { tailorCV } from "@/lib/tailoring"
import { NextResponse } from "next/server"

export async function POST(req: Request) {
  const refused = guardRequest(req)
  if (refused) return refused
  try {
    const body = await req.json()
    const jobDescription = (body?.jobDescription ?? "").toString().trim()
    if (!jobDescription) {
      return NextResponse.json(
        { error: "jobDescription is required" },
        { status: 400 },
      )
    }
    const snapshot = await loadProfileSnapshot()
    if (!snapshot.profile) {
      return NextResponse.json(
        { error: "No profile found. Create one on the Profile page first." },
        { status: 400 },
      )
    }
    const [tailored, coverLetter] = await Promise.all([
      tailorCV(snapshot, jobDescription),
      generateCoverLetter(snapshot, jobDescription),
    ])
    return NextResponse.json({
      profile: snapshot.profile,
      tailored,
      coverLetter,
    })
  } catch (err) {
    // A fixed message and a code: the error text can carry the model's answer
    // or your profile.
    console.error("[/api/tailor]", errorLabel(err))
    return NextResponse.json(
      { error: "The tailoring failed. Try again.", code: "tailor_failed" },
      { status: 500 },
    )
  }
}
