import { guardRequest } from "@/lib/guard-request"
import { NextResponse } from "next/server"
import type { NextRequest } from "next/server"

// Every request, pages and API alike: a Host that is not this machine is
// refused, and so is a change that a page on another site sent (see
// request-guard.ts for why and for the rules). The API routes check again
// themselves (guard-request.ts): a middleware can be skipped.
export function middleware(req: NextRequest) {
  return guardRequest(req) ?? NextResponse.next()
}

export const config = { matcher: "/:path*" }
