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
      const body = new ReadableStream<Uint8Array>({
        pull(controller) {
          controller.error(new Error("stream broke"))
        },
      })
      return new Response(body, { status: 200 })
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

  it("falls back to url when applyUrl is an empty string", async () => {
    const { f, calls } = fakeFetch(new Response("ok"))
    await checkLive(job({ applyUrl: "" }), f)
    expect(calls[0].url).toBe(job().url)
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

// A routed fake: each URL maps to a response, anything else is a 500 so a
// stray request is visible as a failure rather than silently "open".
function routedFetch(routes: Record<string, () => Response>) {
  const calls: { url: string; init?: RequestInit }[] = []
  const f = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    calls.push({ url, init })
    return routes[url]?.() ?? new Response("unrouted", { status: 500 })
  })
  return { f: f as unknown as typeof fetch, calls }
}

const redirect =
  (to: string, status = 302) =>
  () =>
    new Response(null, { status, headers: { location: to } })

describe("checkLive redirects", () => {
  const START = "https://boards.greenhouse.io/acme/jobs/1"

  it("requests with redirect: manual", async () => {
    const { f, calls } = routedFetch({ [START]: () => new Response("ok") })
    await checkLive(job(), f)
    expect(calls[0].init?.redirect).toBe("manual")
  })

  it.each([
    "http://127.0.0.1/admin",
    "http://localhost/admin",
    "http://localhost./admin",
    "http://127.0.0.1./admin",
    "http://10.0.0.5/x",
    "http://169.254.169.254/latest/meta-data",
    "http://[::1]/x",
    "http://[::ffff:127.0.0.1]/x",
    "http://printer.local./x",
    "http://db.internal/x",
    "file:///etc/passwd",
    "http://user:pass@example.com/x",
  ])("never fetches a redirect target of %s", async (target) => {
    const { f, calls } = routedFetch({ [START]: redirect(target) })
    expect(await checkLive(job(), f)).toBe("unknown")
    expect(calls.map((c) => c.url)).toEqual([START])
  })

  it("blocks a redirect to an internal host in the middle of a chain", async () => {
    const { f, calls } = routedFetch({
      [START]: redirect("https://jobs.example.com/a"),
      "https://jobs.example.com/a": redirect("http://127.0.0.1/secret"),
    })
    expect(await checkLive(job(), f)).toBe("unknown")
    expect(calls.map((c) => c.url)).toEqual([
      START,
      "https://jobs.example.com/a",
    ])
  })

  it.each([
    "http://localhost./",
    "http://localhost.:8080/x",
    "http://127.0.0.1./x",
    "http://printer.local./x",
  ])("blocks the first URL %s", async (url) => {
    const { f, calls } = routedFetch({})
    expect(await checkLive(job({ url }), f)).toBe("unknown")
    expect(calls).toHaveLength(0)
  })

  it("gives unknown after more than 5 hops", async () => {
    const routes: Record<string, () => Response> = {}
    for (let i = 0; i < 10; i++) {
      routes[`https://jobs.example.com/${i}`] = redirect(
        `https://jobs.example.com/${i + 1}`,
      )
    }
    const { f, calls } = routedFetch(routes)
    expect(await checkLive(job({ url: "https://jobs.example.com/0" }), f)).toBe(
      "unknown",
    )
    // the first request plus 5 followed redirects, and no more
    expect(calls).toHaveLength(6)
  })

  it("gives unknown for a redirect loop", async () => {
    const { f } = routedFetch({ [START]: redirect(START) })
    expect(await checkLive(job(), f)).toBe("unknown")
  })

  it("follows exactly 5 hops to a final page", async () => {
    const routes: Record<string, () => Response> = {}
    for (let i = 0; i < 5; i++) {
      routes[`https://jobs.example.com/${i}`] = redirect(
        `https://jobs.example.com/${i + 1}`,
      )
    }
    routes["https://jobs.example.com/5"] = () =>
      new Response("", { status: 404 })
    const { f, calls } = routedFetch(routes)
    expect(await checkLive(job({ url: "https://jobs.example.com/0" }), f)).toBe(
      "closed",
    )
    expect(calls).toHaveLength(6)
  })

  it("gives closed when a public chain ends in a 404", async () => {
    const { f, calls } = routedFetch({
      [START]: redirect("https://careers.acme.com/jobs/1", 301),
      "https://careers.acme.com/jobs/1": redirect(
        "https://careers.acme.com/jobs/gone",
        307,
      ),
      "https://careers.acme.com/jobs/gone": () =>
        new Response("", { status: 404 }),
    })
    expect(await checkLive(job(), f)).toBe("closed")
    expect(calls).toHaveLength(3)
  })

  it("gives open when a public chain ends in a normal page", async () => {
    const { f } = routedFetch({
      [START]: redirect("https://careers.acme.com/jobs/1", 308),
      "https://careers.acme.com/jobs/1": () =>
        new Response("<h1>Engineer</h1>"),
    })
    expect(await checkLive(job(), f)).toBe("open")
  })

  it("resolves a relative Location against the current URL", async () => {
    const { f, calls } = routedFetch({
      [START]: redirect("/acme/jobs/1?gh_jid=1"),
      "https://boards.greenhouse.io/acme/jobs/1?gh_jid=1":
        redirect("../open/2"),
      "https://boards.greenhouse.io/acme/open/2": () => new Response("fine"),
    })
    expect(await checkLive(job(), f)).toBe("open")
    expect(calls.map((c) => c.url)).toEqual([
      START,
      "https://boards.greenhouse.io/acme/jobs/1?gh_jid=1",
      "https://boards.greenhouse.io/acme/open/2",
    ])
  })

  it("resolves a protocol-relative Location and still checks the host", async () => {
    const ok = routedFetch({
      [START]: redirect("//careers.acme.com/jobs/1"),
      "https://careers.acme.com/jobs/1": () => new Response("fine"),
    })
    expect(await checkLive(job(), ok.f)).toBe("open")
    const bad = routedFetch({ [START]: redirect("//127.0.0.1/x") })
    expect(await checkLive(job(), bad.f)).toBe("unknown")
    expect(bad.calls).toHaveLength(1)
  })

  it("gives unknown for a redirect without a Location", async () => {
    const { f } = routedFetch({
      [START]: () => new Response(null, { status: 302 }),
    })
    expect(await checkLive(job(), f)).toBe("unknown")
  })

  it("does not treat a redirect page's body or a 304 as closed", async () => {
    const { f } = routedFetch({
      [START]: () => new Response("page not found", { status: 304 }),
    })
    expect(await checkLive(job(), f)).toBe("unknown")
  })

  it("gives unknown when a later hop fails with a 403, 429 or 500", async () => {
    for (const status of [403, 429, 500]) {
      const { f } = routedFetch({
        [START]: redirect("https://careers.acme.com/jobs/1"),
        "https://careers.acme.com/jobs/1": () =>
          new Response("page not found", { status }),
      })
      expect(await checkLive(job(), f)).toBe("unknown")
    }
  })
})

describe("checkLive host guard", () => {
  const START = "https://boards.greenhouse.io/acme/jobs/1"

  it.each([
    "http://x.local/",
    "http://x.internal/",
    "http://x.intranet/",
    "http://x.private/",
    "http://x.svc/",
    "http://api.default.svc/",
    "http://x.lan/",
    "http://x.home/",
    "http://x.corp/",
    "http://router.home.arpa/",
    "http://fritz.box/",
    "http://printer.test/",
    "http://x.docker/",
    "http://x.example/",
    "http://x.invalid/",
    "http://api.x.cluster/",
    "http://x.svc./",
    "http://wiki/",
    "http://intranet/",
    "http://2130706433/",
    "http://0x7f.0.0.1/",
    "http://0.0.0.0/",
    "http://127.1/",
    "http://[fc00::1]/",
    "http://[fe80::1]/",
    "ftp://example.com/file",
  ])("never requests the first URL %s", async (url) => {
    const { f, calls } = fakeFetch(new Response("", { status: 404 }))
    expect(await checkLive(job({ url }), f)).toBe("unknown")
    expect(calls).toHaveLength(0)
  })

  it.each([
    "http://x.intranet/",
    "http://x.private/",
    "http://x.svc/",
    "http://x.lan/",
    "http://x.home/",
    "http://x.corp/",
    "http://2130706433/",
    "http://0x7f.0.0.1/",
    "http://0.0.0.0/",
    "http://[fc00::1]/",
    "http://[fe80::1]/",
    "ftp://example.com/file",
  ])("never follows a redirect to %s", async (target) => {
    const { f, calls } = routedFetch({ [START]: redirect(target) })
    expect(await checkLive(job(), f)).toBe("unknown")
    expect(calls.map((c) => c.url)).toEqual([START])
  })

  it("gives unknown for a Location that does not parse", async () => {
    const { f, calls } = routedFetch({ [START]: redirect("http://[::1") })
    expect(await checkLive(job(), f)).toBe("unknown")
    expect(calls).toHaveLength(1)
  })

  it("still fetches ordinary public hosts", async () => {
    for (const url of [
      "https://jobs.example.com/1",
      "https://careers.acme.co.uk/1",
      "https://acme.wd3.myworkdayjobs.com/en/x",
      "https://private-equity-jobs.example.com/1",
      "https://svc.example.com/1",
    ]) {
      const { f, calls } = fakeFetch(new Response("fine"))
      expect(await checkLive(job({ url }), f)).toBe("open")
      expect(calls).toHaveLength(1)
    }
  })
})

describe("checkLive body reading", () => {
  // A body that never ends: each pull is 64 KB of text, and the stream records
  // how much was pulled and whether the reader was cancelled.
  const endless = (opening = "") => {
    const state = { pulls: 0, cancelled: false }
    const chunk = new TextEncoder().encode("a".repeat(65_536))
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        state.pulls++
        controller.enqueue(
          state.pulls === 1 && opening
            ? new TextEncoder().encode(opening)
            : chunk,
        )
      },
      cancel() {
        state.cancelled = true
      },
    })
    return { state, res: new Response(body, { status: 200 }) }
  }

  it("stops reading after the character cap and cancels the stream", async () => {
    const { state, res } = endless()
    const { f } = fakeFetch(res)
    expect(await checkLive(job(), f)).toBe("open")
    // 300,000 characters is under 5 chunks of 64 KB; allow a little read-ahead
    expect(state.pulls).toBeLessThan(10)
    expect(state.cancelled).toBe(true)
  })

  it("still finds a closed notice near the top of an endless page", async () => {
    const { state, res } = endless("<p>This position has been filled.</p>")
    const { f } = fakeFetch(res)
    expect(await checkLive(job(), f)).toBe("closed")
    expect(state.pulls).toBeLessThan(10)
    expect(state.cancelled).toBe(true)
  })

  it("reads a body that is split mid-character", async () => {
    const bytes = new TextEncoder().encode("<p>Job expired: caf\u00e9</p>")
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(bytes.slice(0, 22)) // ends inside the two bytes of "é"
        controller.enqueue(bytes.slice(22))
        controller.close()
      },
    })
    const { f } = fakeFetch(new Response(body, { status: 200 }))
    expect(await checkLive(job(), f)).toBe("closed")
  })

  it("treats an empty body as open", async () => {
    const { f } = fakeFetch(new Response(null, { status: 200 }))
    expect(await checkLive(job(), f)).toBe("open")
  })
})
