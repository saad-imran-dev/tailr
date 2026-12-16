import { readFileSync, readdirSync } from "node:fs"
import path from "node:path"
import { describe, expect, it, vi } from "vitest"

// Any use of the database means the guard did not stop the request.
vi.mock("@/lib/prisma", () => ({
  prisma: new Proxy(
    {},
    {
      get() {
        throw new Error("the database was touched")
      },
    },
  ),
}))

import { GET as listPackets } from "../applications/route"
import { POST as accept } from "../inbox/[id]/accept/route"
import { POST as discover } from "../jobs/discover/route"
import { POST as syncMail } from "../mail/sync/route"
import { GET as listSearchProfiles } from "../search-profiles/route"
import { POST as addSkill } from "../skills/route"

const walk = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const full = path.join(dir, e.name)
    if (e.isDirectory()) return walk(full)
    return e.name === "route.ts" ? [full] : []
  })

// A tripwire for future routes, not a security boundary: a new route that does
// not call guardRequest fails here until it does. (The middleware runs first,
// but a middleware can be skipped, as CVE-2025-29927 showed.)
describe("every route guards itself", () => {
  const files = walk("src/app")
  const handler =
    /export async function (GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\(/g

  it("finds the routes", () => {
    expect(files.length).toBeGreaterThanOrEqual(40)
  })

  it("every route.ts calls guardRequest once per handler", () => {
    const bad = files.filter((f) => {
      const src = readFileSync(f, "utf8")
      const handlers = (src.match(handler) ?? []).length
      const calls = (src.match(/guardRequest\(/g) ?? []).length
      return !src.includes("@/lib/guard-request") || calls < handlers
    })
    expect(bad).toEqual([])
  })
})

const ctx = { params: Promise.resolve({ id: "x" }) }
const foreignHost = (method: string, headers: Record<string, string> = {}) =>
  new Request("http://evil.example/api/x", {
    method,
    headers: { host: "evil.example", ...headers },
  })
const foreignOrigin = (method: string) =>
  new Request("http://localhost:3000/api/x", {
    method,
    headers: {
      host: "localhost:3000",
      origin: "https://evil.example",
      "content-type": "text/plain",
      "x-tailr-action": "sync",
    },
    body: method === "GET" ? undefined : "{}",
  })

describe("handlers called directly (no middleware): a foreign Host or Origin gets a 403 and no data", () => {
  const handlers: [string, (req: Request) => Promise<Response>, string][] = [
    ["packets list", (r) => listPackets(r as never), "GET"],
    ["inbox accept", (r) => accept(r, ctx), "POST"],
    ["profile skills", (r) => addSkill(r), "POST"],
    ["search profiles", (r) => listSearchProfiles(r), "GET"],
    ["discover", (r) => discover(r), "POST"],
    ["mail sync", (r) => syncMail(r), "POST"],
  ]

  for (const [name, call, method] of handlers) {
    it(`${name}: a foreign Host is 403`, async () => {
      const res = await call(foreignHost(method))
      expect(res.status).toBe(403)
      expect(await res.json()).toEqual({ error: "forbidden_host" })
    })
  }

  for (const [name, call, method] of handlers.filter((h) => h[2] === "POST")) {
    it(`${name}: a foreign Origin on a write is 403`, async () => {
      const res = await call(foreignOrigin(method))
      expect(res.status).toBe(403)
      expect(await res.json()).toEqual({ error: "forbidden_origin" })
    })
  }

  it("Sec-Fetch-Site cross-site on a write is 403", async () => {
    const res = await addSkill(
      new Request("http://localhost:3000/api/skills", {
        method: "POST",
        headers: { host: "localhost:3000", "sec-fetch-site": "cross-site" },
        body: "{}",
      }),
    )
    expect(res.status).toBe(403)
  })
})
