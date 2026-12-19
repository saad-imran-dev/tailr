import { readFileSync } from "node:fs"
import { createRequire } from "node:module"
import path from "node:path"
import { describe, expect, it } from "vitest"

// What next.config.ts promises, checked against Next's own dev-server code (the
// function its router calls for /_next/* requests and websocket upgrades), so no
// dev server has to be started.
const config = readFileSync("next.config.ts", "utf8")
const origins = (/allowedDevOrigins:\s*\[(.*)\],/.exec(config)?.[1] ?? "")
  .split(",")
  .map((x) => x.trim().replace(/^"|"$/g, ""))
  .filter(Boolean)
const require = createRequire(import.meta.url)
const { blockCrossSite } = require(
  path.resolve(
    "node_modules/next/dist/server/lib/router-utils/block-cross-site.js",
  ),
) as {
  blockCrossSite: (
    req: { url: string; headers: Record<string, string> },
    res: { statusCode?: number; end: (s?: string) => void },
    allowed: string[] | undefined,
    hostname?: string,
  ) => boolean
}
const hmr = (headers: Record<string, string>) =>
  blockCrossSite(
    { url: "/_next/webpack-hmr", headers },
    { end() {} },
    origins,
    "127.0.0.1",
  )

describe("next.config: the dev server's websocket and the workspace root", () => {
  it("lists only the local names", () => {
    expect(origins).toEqual(["localhost", "127.0.0.1", "[::1]"])
  })

  it("blocks the hot-reload websocket for a page on another site (a rebinding name too)", () => {
    expect(hmr({ origin: "https://evil.example" })).toBe(true)
    expect(hmr({ origin: "http://127.0.0.1.evil.com:3000" })).toBe(true)
    expect(hmr({ origin: "http://localhost.evil.com" })).toBe(true)
    expect(
      hmr({ "sec-fetch-mode": "no-cors", "sec-fetch-site": "cross-site" }),
    ).toBe(true)
  })

  it("lets this app's own pages open it", () => {
    expect(hmr({ origin: "http://localhost:3000" })).toBe(false)
    expect(hmr({ origin: "http://127.0.0.1:3000" })).toBe(false)
  })

  it("sets the tracing root to this repository", () => {
    expect(config).toContain("outputFileTracingRoot")
  })
})
