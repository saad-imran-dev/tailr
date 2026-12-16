import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const { fetchTopRepos } = vi.hoisted(() => ({ fetchTopRepos: vi.fn() }))
vi.mock("@/lib/github", () => ({ fetchTopRepos }))
vi.mock("@/lib/prisma", () => ({ prisma: {} }))

import { POST } from "@/app/api/projects/import-github/route"

describe("POST /api/projects/import-github: what a failure logs", () => {
  let logged: string[]
  beforeEach(() => {
    logged = []
    vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => {
      logged.push(
        args
          .map((a) => (typeof a === "string" ? a : JSON.stringify(a)))
          .join(" "),
      )
    })
  })
  afterEach(() => vi.restoreAllMocks())

  it("logs the kind and code of the error, not its text or the object", async () => {
    fetchTopRepos.mockRejectedValue(
      Object.assign(new Error("401 Bad credentials ghp_SECRETTOKEN123"), {
        name: "HttpError",
        status: 401,
      }),
    )
    const res = await POST(
      new Request("http://localhost/api/projects/import-github", {
        method: "POST",
        body: "{}",
      }),
    )
    expect(res.status).toBe(500)
    const all = logged.join("\n")
    expect(all).toContain("HttpError 401")
    expect(all).not.toContain("ghp_SECRETTOKEN123")
    expect(all).not.toContain("Bad credentials")
  })
})
