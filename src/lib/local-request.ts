// Is this request from this machine's own page or tools? Tailr has no login, so
// a route that opens the mailbox with the saved password must not answer a web
// page on another site. What this checks, and what it cannot:
//   - The server itself listens on 127.0.0.1 only (the dev and start scripts
//     pass -H 127.0.0.1): that is what keeps other machines out. Headers cannot
//     say where a caller is: Next adds x-forwarded-* to every request it hands to
//     a route, and keeps one a client sent, so they are not looked at here.
//   - The Host header names this machine (stops DNS rebinding, where another
//     name points at 127.0.0.1) and so does the URL.
//   - Origin and Sec-Fetch-Site, when sent, say the request comes from this page
//     itself: a form or script on another website, running in the owner's own
//     browser, is refused.
// The route also needs the x-tailr-action header (see action-header.ts).
const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"])

function hostnameOf(hostWithPort: string): string {
  try {
    return new URL(`http://${hostWithPort}`).hostname.toLowerCase()
  } catch {
    return ""
  }
}

export function isLocalRequest(req: Request): boolean {
  const host = req.headers.get("host")
  const named = host ?? new URL(req.url).host
  if (!LOCAL_HOSTS.has(hostnameOf(named))) return false
  if (!LOCAL_HOSTS.has(new URL(req.url).hostname.toLowerCase())) return false
  const origin = req.headers.get("origin")
  if (origin !== null) {
    let originHost = ""
    try {
      originHost = new URL(origin).hostname.toLowerCase()
    } catch {
      return false
    }
    if (!LOCAL_HOSTS.has(originHost)) return false
  }
  const site = req.headers.get("sec-fetch-site")
  if (site !== null && site !== "same-origin" && site !== "none") return false
  return true
}
