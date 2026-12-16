import { describe, expect, it } from "vitest"
import { safeErrorText } from "../safe-error"

describe("safeErrorText", () => {
  it.each([
    [
      "Invalid `prisma.jobPosting.updateMany()` invocation in /Users/saad/work/tailr/src/lib/jobs/score-runner.ts:103:7",
      "Invalid `prisma.jobPosting.updateMany()` invocation in [path]",
    ],
    [
      "ENOENT: no such file /var/log/app/out.log",
      "ENOENT: no such file [path]",
    ],
    ["failed at C:\\Users\\saad\\tailr\\src\\x.ts", "failed at [path]"],
    ["at ./src/lib/jobs/fit.ts:12:3", "at [path]"],
    ["cannot read node_modules/zod/lib/index.js", "cannot read [path]"],
    ["in score-runner.ts", "in [file]"],
  ])("removes file paths: %s", (input, output) => {
    expect(safeErrorText(input)).toBe(output)
  })

  it.each([
    [
      "Can't reach database server at `db.internal.example.com:5432`",
      "Can't reach database server at `[host]`",
    ],
    ["connect ECONNREFUSED 127.0.0.1:55432", "connect ECONNREFUSED [host]"],
    ["getaddrinfo ENOTFOUND api.anthropic.com", "getaddrinfo ENOTFOUND [host]"],
    ["connect ECONNREFUSED localhost:5432", "connect ECONNREFUSED [host]"],
    [
      "fetch failed https://boards.greenhouse.io/acme/jobs/1?x=1",
      "fetch failed [url]",
    ],
    ["host [::1]:8080 refused", "host [host] refused"],
  ])("removes hosts and urls: %s", (input, output) => {
    expect(safeErrorText(input)).toBe(output)
  })

  it.each([
    "Model output was cut off",
    "Model output failed schema validation at: requirements.0.text",
    "Model output was not valid JSON",
    "Request timed out.",
    "and/or the rest of 1.2.3",
    "Invalid `prisma.jobPosting.updateMany()` invocation",
  ])("leaves ordinary text alone: %s", (text) => {
    expect(safeErrorText(text)).toBe(text)
  })

  it("collapses whitespace and cuts to the limit after redacting", () => {
    expect(safeErrorText("a\n\n  b\t c")).toBe("a b c")
    const long = `/Users/x/y/z.ts ${"w".repeat(500)}`
    const out = safeErrorText(long, 50)
    expect(out.length).toBeLessThanOrEqual(50)
    expect(out.startsWith("[path]")).toBe(true)
  })

  it("never leaks a path or host cut at the limit", () => {
    // 150 characters of text, then a path that would be cut mid-way if cut first
    const out = safeErrorText(
      `${"x".repeat(150)} /Users/saad/secret/dir/file.ts`,
      160,
    )
    expect(out).not.toContain("/Users")
    expect(out).not.toContain("saad")
  })

  it("handles an unknown error value", () => {
    expect(safeErrorText(undefined)).toBe("unknown error")
    expect(safeErrorText(new Error("x /a/b/c.ts"))).toBe("x [path]")
  })
})
