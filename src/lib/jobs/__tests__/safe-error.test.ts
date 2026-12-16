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
    [
      "Can't reach database server at postgresql://user:pass@db.internal:5432/tailr",
      "Can't reach database server at [url]",
    ],
    ["redis://:secret@cache:6379/0 refused", "[url] refused"],
    ["amqp://guest:guest@mq.example.com:5672 closed", "[url] closed"],
    ["cannot open file:///etc/passwd", "cannot open [url]"],
    [
      "connect mongodb+srv://u:p@cluster0.abc.mongodb.net/db failed",
      "connect [url] failed",
    ],
    ["got ssh://git@github.com/x/y.git", "got [url]"],
  ])(
    "redacts any scheme:// token whole, credentials included: %s",
    (input, output) => {
      const out = safeErrorText(input)
      expect(out).toBe(output)
      expect(out).not.toMatch(/user|pass|secret|guest|tailr|cache|cluster/)
    },
  )

  it.each([
    [
      "Can't reach database server at `db.neon.tech:5432`",
      "Can't reach database server at `[host]`",
    ],
    ["connect ECONNREFUSED mydb-host:5432", "connect ECONNREFUSED [host]"],
    [
      "Can't reach database server at db:5432",
      "Can't reach database server at [host]",
    ],
    ["timeout talking to 10.0.0.12:6379", "timeout talking to [host]"],
    ["refused by 192.168.1.5", "refused by [host]"],
    ["error at db.example.nl:5432", "error at [host]"],
  ])(
    "redacts host:port and IPv4 outside the domain list: %s",
    (input, output) => {
      expect(safeErrorText(input)).toBe(output)
    },
  )

  it.each([
    [
      "Invalid invocation in /Users/saad/work/tailr/src/x.ts:12:3",
      "Invalid invocation in [path]",
    ],
    ["cannot read /var/lib/postgresql/data/base/1", "cannot read [path]"],
    ["open C:\\Users\\saad\\AppData\\x.log failed", "open [path] failed"],
    ["see /etc/hosts", "see [path]"],
  ])("redacts a Unix or Windows path: %s", (input, output) => {
    expect(safeErrorText(input)).toBe(output)
  })

  it("does not redact ordinary words that merely contain a colon and a number", () => {
    for (const text of [
      "Scoring failed for job j1: retry 3 of 5",
      "step 2: done",
      "requirements.0.text",
    ]) {
      expect(safeErrorText(text)).toBe(text)
    }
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
