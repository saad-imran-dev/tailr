import { readFileSync, readdirSync } from "node:fs"
import path from "node:path"
import { afterAll, describe, expect, it, vi } from "vitest"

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

import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { isRouteFile, scanRoute } from "../../../test-support/route-scan"

const walk = (dir: string, keep: (name: string) => boolean): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const full = path.join(dir, e.name)
    if (e.isDirectory())
      return e.name === "node_modules" ? [] : walk(full, keep)
    return keep(e.name) ? [full] : []
  })

// A tripwire for accidental additions, not a security boundary: it fails when a
// new route handler is added without guardRequest as its first statement. The
// middleware runs first, but a middleware can be skipped (CVE-2025-29927), so
// each handler checks for itself.
describe("every route guards itself", () => {
  const files = walk("src/app", isRouteFile)

  it("finds the routes", () => {
    expect(files.length).toBeGreaterThanOrEqual(40)
  })

  it("in every route file, guardRequest is the first statement of every handler", () => {
    const bad = files.flatMap((f) =>
      scanRoute(readFileSync(f, "utf8")).map((why) => `${f}: ${why}`),
    )
    expect(bad).toEqual([])
  })

  it("there are no server actions ('use server'); one would need a guard decision note", () => {
    const withAction = walk("src", (n) =>
      /\.(ts|tsx|js|jsx|mjs)$/.test(n),
    ).filter(
      (f) =>
        !f.includes("__tests__") &&
        /^\s*["']use server["']/m.test(readFileSync(f, "utf8")),
    )
    const undecided = withAction.filter(
      (f) => !/guard decision:/.test(readFileSync(f, "utf8")),
    )
    expect(undecided).toEqual([])
    // None exist today: say so, so that adding the first one is noticed.
    expect(withAction).toEqual([])
  })
})

describe("the tripwire catches what it is for (violations planted in a temp directory)", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "tailr-tripwire-"))
  afterAll(() => rmSync(dir, { recursive: true, force: true }))
  const scanText = (name: string, text: string) => {
    const f = path.join(dir, name)
    writeFileSync(f, text)
    return scanRoute(readFileSync(f, "utf8"))
  }
  const head = 'import { guardRequest } from "@/lib/guard-request"\n'
  const guard =
    "  const refused = guardRequest(req)\n  if (refused) return refused\n"

  const good: [string, string][] = [
    [
      "async function",
      `${head}export async function GET(req: Request) {\n${guard}  return Response.json({})\n}`,
    ],
    [
      "sync function",
      `${head}export function GET(req: Request) {\n${guard}  return Response.json({})\n}`,
    ],
    [
      "const arrow",
      `${head}export const POST = async (req: Request) => {\n${guard}  return Response.json({})\n}`,
    ],
    [
      "const function",
      `${head}export const PUT = async function (req: Request) {\n${guard}  return Response.json({})\n}`,
    ],
    [
      "a bare call",
      `${head}export async function DELETE(req: Request) {\n  guardRequest(req)\n  return Response.json({})\n}`,
    ],
    [
      "two handlers, each guarded",
      `${head}export async function GET(req: Request) {\n${guard}  return Response.json({})\n}\nexport async function POST(req: Request) {\n${guard}  return Response.json({})\n}`,
    ],
  ]
  for (const [name, text] of good) {
    it(`accepts: ${name}`, () => {
      expect(scanText("route.ts", text)).toEqual([])
    })
  }

  const bad: [string, string, string][] = [
    [
      "no guard at all",
      "route.ts",
      `${head}export async function GET(req: Request) {\n  return Response.json({})\n}`,
    ],
    [
      "a sync function without it",
      "route.ts",
      `${head}export function GET(req: Request) {\n  return Response.json({})\n}`,
    ],
    [
      "a const arrow without it",
      "route.ts",
      `${head}export const POST = async (req: Request) => {\n  return Response.json({})\n}`,
    ],
    [
      "a const function without it",
      "route.ts",
      `${head}export const POST = async function (req: Request) {\n  return Response.json({})\n}`,
    ],
    [
      "an arrow with an expression body",
      "route.ts",
      `${head}export const GET = () => Response.json({})`,
    ],
    ["a re-export", "route.ts", `${head}export { GET } from "../other/route"`],
    ["export *", "route.ts", `${head}export * from "../other/route"`],
    [
      "an export list",
      "route.ts",
      `${head}async function GET(req: Request) {\n${guard}  return Response.json({})\n}\nexport { GET }`,
    ],
    [
      "a call after an await",
      "route.ts",
      `${head}export async function POST(req: Request) {\n  await Promise.resolve()\n${guard}}`,
    ],
    [
      "a call after the body is read",
      "route.ts",
      `${head}export async function POST(req: Request) {\n  const body = await req.json()\n${guard}  return Response.json(body)\n}`,
    ],
    [
      "a call after any other statement",
      "route.ts",
      `${head}export async function GET(req: Request) {\n  const x = 1\n${guard}  return Response.json({ x })\n}`,
    ],
    [
      "a call only in a comment",
      "route.ts",
      `${head}export async function GET(req: Request) {\n  // guardRequest(req)\n  return Response.json({})\n}`,
    ],
    [
      "a call only in a block comment",
      "route.ts",
      `${head}export async function GET(req: Request) {\n  /* guardRequest(req) */\n  return Response.json({})\n}`,
    ],
    [
      "a call only in a string",
      "route.ts",
      `${head}export async function GET(req: Request) {\n  const s = "guardRequest(req)"\n  return Response.json({ s })\n}`,
    ],
    [
      "a guarded handler hiding an unguarded one",
      "route.ts",
      `${head}export async function GET(req: Request) {\n${guard}  return Response.json({})\n}\nexport async function POST(req: Request) {\n  return Response.json({})\n}`,
    ],
    [
      "no recognised shape at all",
      "route.ts",
      `${head}export default function handler() {}`,
    ],
    [
      "an unknown wrapper",
      "route.ts",
      `${head}export const GET = withAuth(async () => Response.json({}))`,
    ],
    [
      "a route.tsx",
      "route.tsx",
      `${head}export async function GET(req: Request) {\n  return Response.json({})\n}`,
    ],
    [
      "a route.js",
      "route.js",
      "export async function GET(req) {\n  return Response.json({})\n}",
    ],
    [
      "a route.mjs",
      "route.mjs",
      "export const GET = async (req) => {\n  return Response.json({})\n}",
    ],
  ]
  for (const [name, file, text] of bad) {
    it(`fails: ${name}`, () => {
      expect(scanText(file, text)).not.toEqual([])
    })
  }

  it("route.tsx, route.js and route.mjs are route files too", () => {
    for (const n of [
      "route.ts",
      "route.tsx",
      "route.js",
      "route.mjs",
      "route.jsx",
    ]) {
      expect(isRouteFile(n)).toBe(true)
    }
    expect(isRouteFile("routes.ts")).toBe(false)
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
