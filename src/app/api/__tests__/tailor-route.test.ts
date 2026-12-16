import { sampleSnapshot, validTailoredCV } from "@/__fixtures__/profile"
import { beforeEach, describe, expect, it, vi } from "vitest"

const { loadProfileSnapshot, tailorCV, generateCoverLetter } = vi.hoisted(
  () => ({
    loadProfileSnapshot: vi.fn(),
    tailorCV: vi.fn(),
    generateCoverLetter: vi.fn(),
  }),
)

vi.mock("@/lib/profile-snapshot", () => ({ loadProfileSnapshot }))
vi.mock("@/lib/tailoring", () => ({ tailorCV }))
vi.mock("@/lib/cover-letter", () => ({ generateCoverLetter }))

import { POST } from "@/app/api/tailor/route"

function postRequest(body: unknown) {
  return new Request("http://localhost/api/tailor", {
    method: "POST",
    body: JSON.stringify(body),
  })
}

beforeEach(() => {
  vi.clearAllMocks()
})

describe("POST /api/tailor", () => {
  it("returns 400 when jobDescription is missing", async () => {
    const res = await POST(postRequest({}))
    expect(res.status).toBe(400)
    expect(await res.json()).toEqual({ error: "jobDescription is required" })
    expect(loadProfileSnapshot).not.toHaveBeenCalled()
  })

  it("returns 400 when jobDescription is only whitespace", async () => {
    const res = await POST(postRequest({ jobDescription: "   " }))
    expect(res.status).toBe(400)
  })

  it("returns 400 when no profile exists", async () => {
    loadProfileSnapshot.mockResolvedValue({ ...sampleSnapshot, profile: null })
    const res = await POST(postRequest({ jobDescription: "job" }))
    expect(res.status).toBe(400)
    expect((await res.json()).error).toContain("No profile found")
    expect(tailorCV).not.toHaveBeenCalled()
  })

  it("returns the tailored CV, cover letter, and profile on success", async () => {
    loadProfileSnapshot.mockResolvedValue(sampleSnapshot)
    tailorCV.mockResolvedValue(validTailoredCV)
    generateCoverLetter.mockResolvedValue("Dear hiring manager")

    const res = await POST(postRequest({ jobDescription: "Senior TS role" }))
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({
      profile: sampleSnapshot.profile,
      tailored: validTailoredCV,
      coverLetter: "Dear hiring manager",
    })
    expect(tailorCV).toHaveBeenCalledWith(sampleSnapshot, "Senior TS role")
    expect(generateCoverLetter).toHaveBeenCalledWith(
      sampleSnapshot,
      "Senior TS role",
    )
  })

  it("trims the job description before passing it on", async () => {
    loadProfileSnapshot.mockResolvedValue(sampleSnapshot)
    tailorCV.mockResolvedValue(validTailoredCV)
    generateCoverLetter.mockResolvedValue("letter")
    await POST(postRequest({ jobDescription: "  spaced job  " }))
    expect(tailorCV).toHaveBeenCalledWith(sampleSnapshot, "spaced job")
  })

  it("returns 500 with a fixed message and a code, never the Gemini error text, when generation fails", async () => {
    loadProfileSnapshot.mockResolvedValue(sampleSnapshot)
    tailorCV.mockRejectedValue(new Error("Gemini API error: boom"))
    generateCoverLetter.mockResolvedValue("letter")

    const res = await POST(postRequest({ jobDescription: "job" }))
    expect(res.status).toBe(500)
    expect(await res.json()).toEqual({
      error: "The tailoring failed. Try again.",
      code: "tailor_failed",
    })
  })
})
