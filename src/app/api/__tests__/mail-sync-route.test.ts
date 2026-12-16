import { beforeEach, describe, expect, it, vi } from "vitest"

const { syncMailbox } = vi.hoisted(() => ({ syncMailbox: vi.fn() }))
vi.mock("@/lib/mail/sync", () => ({ syncMailbox }))

import { ACTION_HEADER, SYNC_ACTION, syncHeaders } from "@/lib/action-header"
import { MailError } from "@/lib/mail/imap"
import { POST } from "../mail/sync/route"

const SUMMARY = {
  folders: [
    {
      folder: "INBOX",
      fetched: 2,
      stored: 2,
      duplicates: 0,
      matched: 1,
      unmatched: 1,
      applied: 1,
      suggested: 0,
      lateReplies: 0,
      skipped: 0,
      warnings: [],
      complete: true,
    },
  ],
  staleMarked: 1,
}

const call = (
  headers: Record<string, string> = {},
  url = "http://localhost:3000/api/mail/sync",
) =>
  POST(
    new Request(url, {
      method: "POST",
      // The page sends the action header; the tests that leave it out say so.
      headers: { host: new URL(url).host, ...syncHeaders, ...headers },
    }),
  )

beforeEach(() => {
  vi.clearAllMocks()
  syncMailbox.mockResolvedValue(SUMMARY)
})

describe("POST /api/mail/sync: only from this machine", () => {
  it.each([
    "http://localhost:3000/api/mail/sync",
    "http://127.0.0.1:3000/api/mail/sync",
    "http://[::1]:3000/api/mail/sync",
    "http://localhost/api/mail/sync",
  ])("runs for %s and returns the counts as they are", async (url) => {
    const res = await call({}, url)
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual(SUMMARY)
    expect(syncMailbox).toHaveBeenCalledTimes(1)
    // The settings come from the server's own environment, not from the request.
    expect(syncMailbox).toHaveBeenCalledWith({ env: process.env })
  })

  it.each([
    "http://example.com/api/mail/sync",
    "http://192.168.1.20:3000/api/mail/sync",
    "http://localhost.evil.com/api/mail/sync",
    "http://127.0.0.1.evil.com:3000/api/mail/sync",
    "http://evil.com:3000/api/mail/sync",
    "http://0.0.0.0:3000/api/mail/sync",
  ])("refuses %s", async (url) => {
    const res = await call({}, url)
    expect(res.status).toBe(403)
    // The shared guard answers before the route's own check.
    expect(await res.json()).toEqual({ error: "forbidden_host" })
    expect(syncMailbox).not.toHaveBeenCalled()
  })

  it("refuses a Host header that is not local, whatever the URL says (DNS rebinding)", async () => {
    const res = await POST(
      new Request("http://localhost:3000/api/mail/sync", {
        method: "POST",
        headers: { host: "attacker.example:3000", ...syncHeaders },
      }),
    )
    expect(res.status).toBe(403)
    expect(syncMailbox).not.toHaveBeenCalled()
  })

  it("refuses a URL that is not local even when the Host header says it is", async () => {
    const res = await POST(
      new Request("http://attacker.example/api/mail/sync", {
        method: "POST",
        headers: { host: "localhost:3000", ...syncHeaders },
      }),
    )
    expect(res.status).toBe(403)
    expect(syncMailbox).not.toHaveBeenCalled()
  })

  it("Next adds x-forwarded-* to EVERY request it hands to a route, so they say nothing: they are not a reason to refuse (a real server sends them all the time)", async () => {
    const res = await call({
      "x-forwarded-for": "127.0.0.1",
      "x-forwarded-host": "localhost:3000",
      "x-forwarded-port": "3000",
      "x-forwarded-proto": "http",
    })
    expect(res.status).toBe(200)
    expect(syncMailbox).toHaveBeenCalledTimes(1)
  })

  it("refuses a form or script on another site: Origin and Sec-Fetch-Site", async () => {
    const cross: Record<string, string>[] = [
      { origin: "https://evil.example" },
      { origin: "null" },
      { origin: "http://localhost.evil.com" },
      { "sec-fetch-site": "cross-site" },
      { "sec-fetch-site": "same-site" },
    ]
    for (const h of cross) {
      expect((await call(h)).status, JSON.stringify(h)).toBe(403)
    }
    expect(syncMailbox).not.toHaveBeenCalled()
  })

  it("accepts the page's own request (same origin) and a command-line call (no Origin)", async () => {
    expect(
      (
        await call({
          origin: "http://localhost:3000",
          "sec-fetch-site": "same-origin",
        })
      ).status,
    ).toBe(200)
    expect((await call({ "sec-fetch-site": "none" })).status).toBe(200)
  })
})

describe("POST /api/mail/sync: what it says", () => {
  it("another run going is 409 sync_busy", async () => {
    syncMailbox.mockRejectedValue(
      new MailError("sync_busy", "Another mail sync is running"),
    )
    const res = await call()
    expect(res.status).toBe(409)
    expect(await res.json()).toEqual({
      error: "sync_busy",
      message: "Another mail sync is running",
    })
  })

  it("a missing setting is 400, with the coded message that names the variable", async () => {
    syncMailbox.mockRejectedValue(
      new MailError(
        "imap_env_missing",
        'Set IMAP_PASSWORD in .env (see the README, "Mail tracking")',
      ),
    )
    const res = await call()
    expect(res.status).toBe(400)
    expect(await res.json()).toMatchObject({
      error: "imap_env_missing",
      message: expect.stringContaining("IMAP_PASSWORD"),
    })
  })

  it("a connection or login failure is 502 with the code only", async () => {
    for (const code of [
      "imap_auth_failed",
      "imap_connect_failed",
      "imap_timeout",
    ]) {
      syncMailbox.mockRejectedValue(new MailError(code))
      const res = await call()
      expect(res.status, code).toBe(502)
      expect(await res.json()).toEqual({ error: code, message: code })
    }
  })

  it("any other error is a bare sync_failed: none of its text, and nothing is logged", async () => {
    const spies = (["log", "error", "warn", "info"] as const).map((m) =>
      vi.spyOn(console, m).mockImplementation(() => {}),
    )
    syncMailbox.mockRejectedValue(
      new Error("LOGIN failed for saad@example.com pw=hunter2"),
    )
    const res = await call()
    expect(res.status).toBe(500)
    const text = await res.text()
    expect(text).toBe(JSON.stringify({ error: "sync_failed" }))
    for (const s of spies)
      expect(JSON.stringify(s.mock.calls)).not.toContain("hunter2")
    vi.restoreAllMocks()
  })

  it("is never cached", async () => {
    const route = await import("../mail/sync/route")
    expect(route.dynamic).toBe("force-dynamic")
  })
})

describe("POST /api/mail/sync: the action header", () => {
  const bare = (
    headers: Record<string, string>,
    url = "http://localhost:3000/api/mail/sync",
  ) =>
    POST(
      new Request(url, {
        method: "POST",
        headers: { host: new URL(url).host, ...headers },
      }),
    )

  it("the header name and value come from one shared module", () => {
    expect(ACTION_HEADER).toBe("x-tailr-action")
    expect(SYNC_ACTION).toBe("sync")
    expect(syncHeaders).toEqual({ "x-tailr-action": "sync" })
  })

  it("a request without it is a coded 403 and nothing runs", async () => {
    const res = await bare({})
    expect(res.status).toBe(403)
    expect(await res.json()).toEqual({ error: "action_header_required" })
    expect(syncMailbox).not.toHaveBeenCalled()
  })

  it("a wrong or empty value is refused the same way", async () => {
    for (const v of ["", "Sync", "SYNC", "mail", "1", "sync,sync"]) {
      const res = await bare({ [ACTION_HEADER]: v })
      expect(res.status, JSON.stringify(v)).toBe(403)
      expect(await res.json()).toEqual({ error: "action_header_required" })
    }
    expect(syncMailbox).not.toHaveBeenCalled()
  })

  it("the shared guard is checked first: a request from elsewhere is told about where it came from", async () => {
    const res = await bare({}, "http://example.com/api/mail/sync")
    expect(res.status).toBe(403)
    expect(await res.json()).toEqual({ error: "forbidden_host" })
  })

  it("with the header, a foreign Origin is still refused (a cross-site page cannot send the header without a preflight, and the Origin says it is not this page)", async () => {
    const res = await bare({
      [ACTION_HEADER]: SYNC_ACTION,
      origin: "https://evil.example",
    })
    expect(res.status).toBe(403)
    expect(await res.json()).toEqual({ error: "forbidden_origin" })
    expect(syncMailbox).not.toHaveBeenCalled()
  })

  it("with the header and a local request it runs, and the answer is counts and codes only", async () => {
    const res = await bare({ [ACTION_HEADER]: SYNC_ACTION })
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual(SUMMARY)
  })
})
