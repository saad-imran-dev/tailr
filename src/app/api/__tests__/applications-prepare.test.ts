import { beforeEach, describe, expect, it, vi } from "vitest"

const { prepareApplication, profileReadiness } = vi.hoisted(() => ({
  prepareApplication: vi.fn(),
  profileReadiness: vi.fn(),
}))
vi.mock("@/lib/readiness", () => ({ profileReadiness }))
vi.mock("@/lib/apply/packet", async () => {
  const actual =
    await vi.importActual<typeof import("@/lib/apply/packet")>(
      "@/lib/apply/packet",
    )
  return { ...actual, prepareApplication }
})

import { PacketError } from "@/lib/apply/packet"
import { POST } from "../applications/prepare/route"

const post = (body: unknown) =>
  POST(
    new Request("http://localhost/api/applications/prepare", {
      method: "POST",
      body: typeof body === "string" ? body : JSON.stringify(body),
    }),
  )

beforeEach(() => {
  vi.clearAllMocks()
  profileReadiness.mockResolvedValue({ ready: true, missing: [] })
})

describe("POST /api/applications/prepare", () => {
  it("returns the application", async () => {
    prepareApplication.mockResolvedValue({
      id: "a1",
      jobId: "j1",
      alias: "x+a1@y.com",
      warnings: [],
    })
    const res = await post({ jobId: "j1", cvVariantId: "v1" })
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({
      id: "a1",
      jobId: "j1",
      alias: "x+a1@y.com",
      warnings: [],
    })
    expect(prepareApplication).toHaveBeenCalledWith("j1", { cvVariantId: "v1" })
  })

  it("answers 202 {preparing: true} for a packet that another request is still writing", async () => {
    prepareApplication.mockResolvedValue({
      id: "a1",
      warnings: ["Being prepared"],
    })
    const res = await post({ jobId: "j1" })
    expect(res.status).toBe(202)
    expect(await res.json()).toEqual({ preparing: true, applicationId: "a1" })
  })

  it("answers 200 with the application once the marker is gone", async () => {
    prepareApplication.mockResolvedValue({ id: "a1", warnings: ["Style: x"] })
    expect((await post({ jobId: "j1" })).status).toBe(200)
  })

  it("passes no variant when none is given", async () => {
    prepareApplication.mockResolvedValue({ id: "a1", warnings: [] })
    await post({ jobId: "j1" })
    expect(prepareApplication).toHaveBeenCalledWith("j1", {
      cvVariantId: undefined,
    })
  })

  it("answers 400 for a body without a job id, or that is not JSON", async () => {
    for (const body of [{}, { jobId: "" }, { jobId: 5 }, "not json"]) {
      const res = await post(body)
      expect(res.status).toBe(400)
    }
    expect(prepareApplication).not.toHaveBeenCalled()
  })

  it("answers 409 with what is missing when the profile is not ready, and prepares nothing", async () => {
    profileReadiness.mockResolvedValue({
      ready: false,
      missing: ["A CV variant"],
    })
    const res = await post({ jobId: "j1" })
    expect(res.status).toBe(409)
    expect(await res.json()).toEqual({ missing: ["A CV variant"] })
    expect(prepareApplication).not.toHaveBeenCalled()
  })

  it("maps the packet errors to statuses: no score 400, no job 404, no variant 400", async () => {
    for (const [code, status] of [
      ["no_score", 400],
      ["no_job", 404],
      ["no_variant", 400],
      ["no_profile", 400],
    ] as const) {
      prepareApplication.mockRejectedValueOnce(
        new PacketError(code, `message for ${code}`),
      )
      const res = await post({ jobId: "j1" })
      expect(res.status, code).toBe(status)
      expect((await res.json()).error).toBe(`message for ${code}`)
    }
  })

  it("answers 500 with a message naming APPLICATION_MAILBOX when it is unset", async () => {
    prepareApplication.mockRejectedValueOnce(
      new PacketError(
        "no_mailbox",
        "APPLICATION_MAILBOX is not set: add it to .env",
      ),
    )
    const res = await post({ jobId: "j1" })
    expect(res.status).toBe(500)
    expect((await res.json()).error).toMatch(/APPLICATION_MAILBOX/)
  })

  it("answers 500 with a fixed message, not the error text, for anything else", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {})
    prepareApplication.mockRejectedValueOnce(
      new Error("secret connection string postgres://u:p@h/db"),
    )
    const res = await post({ jobId: "j1" })
    expect(res.status).toBe(500)
    expect(JSON.stringify(await res.json())).not.toContain("secret")
  })
})
