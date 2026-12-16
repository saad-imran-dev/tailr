// Is this request from the machine Tailr runs on? Tailr has no login, so a route
// that opens the mailbox with the saved password must never answer anyone else.
// Three checks, all of which must hold:
//   - the Host header (what the browser typed) names this machine, which stops
//     a request that reaches a port that was opened to the network, and DNS
//     rebinding (an attacker's domain pointed at 127.0.0.1 still sends its own
//     name as Host);
//   - no proxy header: a proxy in front means the caller is not on this machine;
//   - Origin and Sec-Fetch-Site, when sent, say the request comes from this
//     page itself: a form or script on another website, running in the owner's
//     own browser, is refused.
const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"])
const PROXY_HEADERS = [
  "x-forwarded-for",
  "x-forwarded-host",
  "x-forwarded-proto",
  "forwarded",
  "x-real-ip",
]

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
  if (PROXY_HEADERS.some((h) => req.headers.get(h) !== null)) return false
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
