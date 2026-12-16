import { execFileSync } from "node:child_process"
import { readFileSync, readdirSync } from "node:fs"
import path from "node:path"
import { describe, expect, it } from "vitest"

// Vitest does not run Next's compiler, so a change that breaks the production
// build can pass every test (it did: a static react-dom/server import reached
// an API route). These checks catch the known causes early; `npm run
// check:build` is the real proof.

const walk = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const full = path.join(dir, e.name)
    if (e.isDirectory()) return e.name === "__tests__" ? [] : walk(full)
    return /\.(ts|tsx)$/.test(e.name) ? [full] : []
  })

describe("the server component graph", () => {
  it("has no static import of react-dom/server in application code", () => {
    const offenders = walk("src").filter((file) =>
      /(?:from|import)\s*\(?\s*["']react-dom\/server(?:\.\w+)?["']/.test(
        readFileSync(file, "utf8"),
      ),
    )
    expect(offenders).toEqual([])
  })

  it("renders with the same React build that Next bundles", () => {
    const next = readFileSync(
      "node_modules/next/dist/compiled/react-dom/cjs/react-dom.development.js",
      "utf8",
    )
    const bundled = /version = "([^"]+)"/.exec(next)?.[1]
    const installed = JSON.parse(
      readFileSync("node_modules/react-dom/package.json", "utf8"),
    ).version
    expect(bundled).toBeTruthy()
    // Next bundles a canary of the React release that the stable package is cut
    // from (19.2.0-canary-... next to 19.2.x), so the release line must match.
    const line = (v: string) => v.split(".").slice(0, 2).join(".")
    expect(line(installed)).toBe(line(bundled as string))
  })

  it("lets a plain tsx script import packet.ts (no JSX, no Chromium at import time)", () => {
    const out = execFileSync(
      "npx",
      [
        "tsx",
        "-e",
        "import('./src/lib/apply/packet.ts').then((m) => console.log(typeof (m.prepareApplication ?? m.default?.prepareApplication)))",
      ],
      { encoding: "utf8", timeout: 60_000, stdio: ["ignore", "pipe", "pipe"] },
    )
    expect(out.trim()).toBe("function")
  }, 90_000)
})
