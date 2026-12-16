// Who may talk to this server. Tailr has no login and listens on 127.0.0.1 only,
// which keeps other devices out. It does not keep out a web page in the owner's
// own browser: such a page can send a form or a script request to localhost
// (cross-site writes), and a page on a name that is made to point at 127.0.0.1
// (DNS rebinding) can read the answers. This is the pure decision, used by
// middleware.ts for every request; nothing here touches the network or Node, so
// it also runs in the edge runtime.

const LOCAL_HOSTS = ["localhost", "127.0.0.1", "[::1]"]
const WRITE_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"])

export type RequestFacts = {
  method: string
  host: string | null
  origin: string | null
  secFetchSite: string | null
  // TAILR_ALLOWED_HOSTS: extra host names, comma separated.
  extraHosts?: string | undefined
}

export type Decision = { ok: true } | { ok: false; error: string }

// "name" or "name:port"; nothing else (no credentials, no path, no trailing dot).
const HOST_PATTERN =
  /^(\[[0-9a-f:]+\]|[a-z0-9]([a-z0-9.-]*[a-z0-9])?)(:\d{1,5})?$/

function splitHost(raw: string): { name: string; port: string } | null {
  // One plain host: no comma (a duplicated header joined), no white space.
  if (/[,\s]/.test(raw)) return null
  const lower = raw.toLowerCase()
  const m = HOST_PATTERN.exec(lower)
  if (!m) return null
  return { name: m[1], port: m[3] ? m[3].slice(1) : "" }
}

export function allowedHostNames(extraHosts?: string): Set<string> {
  const names = new Set(LOCAL_HOSTS)
  for (const part of (extraHosts ?? "").split(",")) {
    const parsed = splitHost(part.trim())
    if (parsed) names.add(parsed.name)
  }
  return names
}

export function decideRequest(facts: RequestFacts): Decision {
  const host = facts.host === null ? null : splitHost(facts.host)
  if (!host || !allowedHostNames(facts.extraHosts).has(host.name)) {
    return { ok: false, error: "forbidden_host" }
  }
  if (!WRITE_METHODS.has(facts.method.toUpperCase())) return { ok: true }

  // A change comes from this app's own pages, or from a command of the owner's
  // (which sends neither header). A page on another site always sends one.
  if (facts.origin !== null) {
    let origin: URL
    try {
      origin = new URL(facts.origin)
    } catch {
      return { ok: false, error: "forbidden_origin" }
    }
    if (
      (origin.protocol !== "http:" && origin.protocol !== "https:") ||
      origin.host.toLowerCase() !== (facts.host as string).toLowerCase()
    ) {
      return { ok: false, error: "forbidden_origin" }
    }
  }
  if (
    facts.secFetchSite !== null &&
    facts.secFetchSite !== "same-origin" &&
    facts.secFetchSite !== "none"
  ) {
    return { ok: false, error: "forbidden_origin" }
  }
  return { ok: true }
}
