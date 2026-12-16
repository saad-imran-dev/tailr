import { decideRequest } from "@/lib/request-guard"
import { NextResponse } from "next/server"
import type { NextRequest } from "next/server"

// Every request, pages and API alike: a Host that is not this machine is
// refused, and so is a change that a page on another site sent (see
// request-guard.ts for why and for the rules).
export function middleware(req: NextRequest) {
  const decision = decideRequest({
    method: req.method,
    host: req.headers.get("host"),
    origin: req.headers.get("origin"),
    secFetchSite: req.headers.get("sec-fetch-site"),
    extraHosts: process.env.TAILR_ALLOWED_HOSTS,
  })
  if (decision.ok) return NextResponse.next()
  return NextResponse.json({ error: decision.error }, { status: 403 })
}

export const config = { matcher: "/:path*" }
