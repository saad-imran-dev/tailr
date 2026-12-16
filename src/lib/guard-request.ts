import { decideRequest } from "@/lib/request-guard"
import { NextResponse } from "next/server"

// The check of src/middleware.ts, callable from a route handler: every route
// under src/app/api calls it first, so the protection does not depend on the
// middleware having run (it can be skipped, as CVE-2025-29927 showed). Null
// means go on; otherwise the fixed 403 to return. A Request with no Host header
// (a handler called directly, as the tests do) is judged by the host of its URL.
export function guardRequest(req: Request): NextResponse | null {
  const decision = decideRequest({
    method: req.method,
    host: req.headers.get("host") ?? new URL(req.url).host,
    origin: req.headers.get("origin"),
    secFetchSite: req.headers.get("sec-fetch-site"),
    extraHosts: process.env.TAILR_ALLOWED_HOSTS,
  })
  if (decision.ok) return null
  return NextResponse.json({ error: decision.error }, { status: 403 })
}
