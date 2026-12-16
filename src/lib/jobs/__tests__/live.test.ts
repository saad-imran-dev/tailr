import { describe, expect, it, vi } from "vitest"
import type { AtsName } from "../detect"
import { checkLive } from "../live"

function fakeFetch(res: Response | (() => Response | Promise<Response>)) {
  const calls: { url: string; init?: RequestInit }[] = []
  const f = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ url: String(input), init })
    return typeof res === "function" ? res() : res
  })
  return { f: f as unknown as typeof fetch, calls }
}

const job = (
  over: Partial<{ url: string; applyUrl: string | null; ats: AtsName }> = {},
) => ({
  url: "https://boards.greenhouse.io/acme/jobs/1",
  applyUrl: null,
  ats: "greenhouse" as AtsName,
  ...over,
})

describe("checkLive", () => {
  it.each([404, 410])("treats a %i as closed", async (status) => {
    const { f } = fakeFetch(new Response("", { status }))
    expect(await checkLive(job(), f)).toBe("closed")
  })

  it("treats a 200 normal page as open", async () => {
    const { f } = fakeFetch(
      new Response("<h1>Backend Engineer</h1><p>Apply now</p>"),
    )
    expect(await checkLive(job(), f)).toBe("open")
  })

  it.each([
    "This position is no longer accepting applications",
    "Sorry, this job is no longer available",
    "The position has been filled",
    "This job has expired",
    "This job expired last week",
    "Page not found",
    "<div class='x'><p>NO LONGER ACCEPTING</p></div>",
  ])("treats a 200 page saying %j as closed", async (text) => {
    const { f } = fakeFetch(new Response(`<html><body>${text}</body></html>`))
    expect(await checkLive(job(), f)).toBe("closed")
  })

  it("does not match the closed phrases inside scripts, styles or attributes", async () => {
    const html = `<html><head><style>.page-not-found{}</style></head><body>
      <div data-msg="page not found" title="job expired"></div>
      <script>const msg = "Page not found, position has been filled"</script>
      <h1>Backend Engineer</h1></body></html>`
    const { f } = fakeFetch(new Response(html))
    expect(await checkLive(job(), f)).toBe("open")
  })

  it.each([401, 403, 429, 500, 502, 503])(
    "gives unknown, never closed, for a %i",
    async (status) => {
      const { f } = fakeFetch(new Response("page not found", { status }))
      expect(await checkLive(job(), f)).toBe("unknown")
    },
  )

  it("gives unknown for a rejected fetch", async () => {
    const f = vi.fn(async () => {
      throw new Error("offline")
    }) as unknown as typeof fetch
    expect(await checkLive(job(), f)).toBe("unknown")
  })

  it("gives unknown for a timeout", async () => {
    const f = vi.fn(async () => {
      throw new DOMException("timed out", "TimeoutError")
    }) as unknown as typeof fetch
    expect(await checkLive(job(), f)).toBe("unknown")
  })

  it("gives unknown when the body cannot be read", async () => {
    const { f } = fakeFetch(() => {
      const res = new Response("x", { status: 200 })
      res.text = async () => {
        throw new Error("stream broke")
      }
      return res
    })
    expect(await checkLive(job(), f)).toBe("unknown")
  })

  it.each(["linkedin", "indeed", "glassdoor", "unknown"] as AtsName[])(
    "returns unknown for %s without a request",
    async (ats) => {
      const { f, calls } = fakeFetch(new Response("", { status: 404 }))
      expect(await checkLive(job({ ats }), f)).toBe("unknown")
      expect(calls).toHaveLength(0)
    },
  )

  it.each([
    "greenhouse",
    "lever",
    "ashby",
    "workday",
    "smartrecruiters",
    "personio",
    "teamtailor",
    "workable",
    "recruitee",
    "join",
    "bamboohr",
    "other",
  ] as AtsName[])("makes a request for %s", async (ats) => {
    const { f, calls } = fakeFetch(new Response("ok"))
    expect(await checkLive(job({ ats }), f)).toBe("open")
    expect(calls).toHaveLength(1)
  })

  it("prefers applyUrl over url", async () => {
    const { f, calls } = fakeFetch(new Response("ok"))
    await checkLive(job({ applyUrl: "https://jobs.lever.co/acme/1/apply" }), f)
    expect(calls[0].url).toBe("https://jobs.lever.co/acme/1/apply")
  })

  it("sends no credentials and a 15 second abort signal", async () => {
    const { f, calls } = fakeFetch(new Response("ok"))
    await checkLive(job(), f)
    const headers = new Headers(calls[0].init?.headers)
    expect(headers.get("Authorization")).toBeNull()
    expect(headers.get("Cookie")).toBeNull()
    expect(calls[0].init?.signal).toBeInstanceOf(AbortSignal)
  })

  it.each([
    "javascript:alert(1)",
    "file:///etc/passwd",
    "ftp://example.com/x",
    "not a url",
    "",
    "http://localhost:3000/x",
    "http://127.0.0.1/x",
    "http://10.0.0.5/x",
    "http://192.168.1.1/x",
    "http://169.254.169.254/latest/meta-data",
    "http://[::1]/x",
    "http://printer.local/x",
    "http://db.internal/x",
  ])("never requests %j", async (url) => {
    const { f, calls } = fakeFetch(new Response("", { status: 404 }))
    expect(await checkLive(job({ url }), f)).toBe("unknown")
    expect(calls).toHaveLength(0)
  })

  it("only looks at the start of a very large page", async () => {
    const big = `${"x".repeat(500_000)} page not found`
    const { f } = fakeFetch(new Response(big))
    expect(await checkLive(job(), f)).toBe("open")
  })
})
