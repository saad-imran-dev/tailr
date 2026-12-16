import type { AtsName } from "./detect"
import { REQUEST_TIMEOUT_MS, USER_AGENT, htmlToText } from "./sources/ats"

// Boards where a plain GET says nothing reliable (login walls, bot blocking).
const NEVER_FETCHED = new Set<AtsName>([
  "linkedin",
  "indeed",
  "glassdoor",
  "unknown",
])

const CLOSED_RE =
  /no longer (accepting|available)|position has been filled|job (has )?expired|page not found/i

// Read at most this much of a page; a closed notice is near the top.
const MAX_BODY_CHARS = 300_000

const MAX_REDIRECTS = 5
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308])

// The URL comes from third-party job data, so only public http(s) hosts are
// fetched: no other schemes, credentials, IP literals, localhost or
// single-label and local-network names. Every redirect target goes through
// this same check before it is requested.
function isPublicHttpUrl(raw: string): boolean {
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    return false
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return false
  if (url.username || url.password) return false
  // "localhost." and "127.0.0.1." are the same hosts as without the dot.
  const host = url.hostname.toLowerCase().replace(/\.+$/, "")
  if (!host.includes(".")) return false // also rejects "localhost" and IPv6 ("[::1]")
  if (/^\d+(\.\d+){3}$/.test(host)) return false // IPv4 literal (URL normalises numeric forms)
  return !/\.(localhost|local|internal|intranet|private|svc|localdomain|lan|home|corp|arpa|box|test|docker|example|invalid|cluster)$/.test(
    host,
  )
}

// Read the body as a stream and stop at the cap, so a huge or endless page is
// never held in memory; the rest of the stream is cancelled.
async function readCapped(res: Response, maxChars: number): Promise<string> {
  if (!res.body) return ""
  const reader = res.body.getReader()
  const decoder = new TextDecoder()
  let text = ""
  try {
    while (text.length < maxChars) {
      const { done, value } = await reader.read()
      if (done) break
      text += decoder.decode(value, { stream: true })
    }
  } finally {
    await reader.cancel().catch(() => {})
  }
  return text.slice(0, maxChars)
}

// Anything uncertain is "unknown": a network error, a block (403, 429), a
// server error or too many redirects must never read as "closed", or a live
// job would be dropped.
export async function checkLive(
  job: { url: string; applyUrl: string | null; ats: AtsName },
  f: typeof fetch = fetch,
): Promise<"open" | "closed" | "unknown"> {
  if (NEVER_FETCHED.has(job.ats)) return "unknown"

  // One overall deadline for the whole redirect chain.
  const signal = AbortSignal.timeout(REQUEST_TIMEOUT_MS)
  let current = job.applyUrl || job.url

  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    if (!isPublicHttpUrl(current)) return "unknown"

    let res: Response
    try {
      res = await f(current, {
        headers: { "User-Agent": USER_AGENT, Accept: "text/html,*/*" },
        signal,
        redirect: "manual",
      })
    } catch {
      return "unknown"
    }

    if (REDIRECT_STATUSES.has(res.status)) {
      const location = res.headers.get("location")
      await res.body?.cancel().catch(() => {})
      if (!location) return "unknown"
      try {
        current = new URL(location, current).toString()
      } catch {
        return "unknown"
      }
      continue
    }

    if (res.status === 404 || res.status === 410) return "closed"
    if (!res.ok) return "unknown"

    let body: string
    try {
      body = await readCapped(res, MAX_BODY_CHARS)
    } catch {
      return "unknown"
    }
    // Visible text only: closed phrases inside scripts, styles or attributes
    // (an SPA's "page not found" route, say) do not mean the job is closed.
    return CLOSED_RE.test(htmlToText(body)) ? "closed" : "open"
  }
  return "unknown" // more than MAX_REDIRECTS redirects
}
