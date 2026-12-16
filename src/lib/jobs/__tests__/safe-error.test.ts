import { describe, expect, it } from "vitest"
import { redactErrorLines, safeErrorText } from "../safe-error"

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

describe("safeErrorText caps its input before any pattern runs", () => {
  it("cuts a long message and marks it", () => {
    const out = safeErrorText(`${"word ".repeat(1000)}`, 160)
    expect(out.length).toBeLessThanOrEqual(160)
    expect(out.endsWith(" [truncated]")).toBe(true)
  })

  it("marks only when it cut: 2000 characters pass whole, 2001 are cut", () => {
    expect(safeErrorText("a".repeat(2000), 5000)).not.toContain("[truncated]")
    expect(safeErrorText("a".repeat(2001), 5000)).toContain("[truncated]")
  })

  it("keeps the marker inside the maximum, whatever the maximum", () => {
    for (const max of [30, 60, 160, 300]) {
      const out = safeErrorText("x ".repeat(5000), max)
      expect(out.length).toBeLessThanOrEqual(max)
      expect(out.endsWith("[truncated]")).toBe(true)
    }
  })

  it("never shows half a path where the input was cut", () => {
    const out = safeErrorText(
      `${"w ".repeat(990)} /Users/saad/secret/dir/file.ts`,
      5000,
    )
    expect(out).not.toContain("saad")
    expect(out).not.toContain("/Users")
  })

  it("finishes 1 MB of dotted text, and 1 MB of host:port tokens, in well under 5 seconds each", () => {
    // Loose limit, as in the flake fix: the unbounded patterns took many minutes
    // on this input, so 5 s still fails on a real regression.
    for (const text of [
      "a.".repeat(500_000),
      "db-host:5432 ".repeat(80_000),
      "a.b.c.d:".repeat(130_000),
    ]) {
      const started = performance.now()
      const out = safeErrorText(text)
      expect(performance.now() - started).toBeLessThan(5000)
      expect(out.length).toBeLessThanOrEqual(160)
    }
  })

  it("redactErrorLines is bounded the same way", () => {
    const started = performance.now()
    const out = redactErrorLines({ errors: ["a.".repeat(500_000)] })
    expect(performance.now() - started).toBeLessThan(5000)
    expect(out.errors[0].length).toBeLessThanOrEqual(300)
  })
})

describe("secrets in error text", () => {
  it("redacts a Bearer token, alone or after Authorization", () => {
    expect(safeErrorText("Authorization: Bearer abc123def456")).toBe(
      "Authorization: [secret]",
    )
    expect(safeErrorText("sent Bearer abc.def-ghi_jkl then failed")).toBe(
      "sent Bearer [secret] then failed",
    )
    expect(safeErrorText("Authorization: Basic dXNlcjpwYXNz")).toBe(
      "Authorization: [secret]",
    )
  })

  it.each([
    ["token=abc123", "token=[secret]"],
    ["access_key=AKIAXYZ123", "access_key=[secret]"],
    ["password=hunter2", "password=[secret]"],
    ["api_key: sk-live-9", "api_key: [secret]"],
    ["secret = s3cr3t", "secret = [secret]"],
    ["X-Auth-Token: abcdef", "X-Auth-Token: [secret]"],
    ['{"password":"hunter2","user":"x"}', '{"password":[secret],"user":"x"}'],
    ["client_secret='abc def'", "client_secret=[secret]"],
  ])("redacts the value of %s", (input, output) => {
    const out = safeErrorText(input)
    expect(out).toBe(output)
    expect(out).not.toMatch(/abc123|AKIA|hunter2|sk-live|s3cr3t|abcdef|abc def/)
  })

  it("redacts every secret in one message and keeps the other words", () => {
    expect(
      safeErrorText(
        "login failed token=abc123 access_key=AKIAXYZ password=hunter2 for user bob",
      ),
    ).toBe(
      "login failed token=[secret] access_key=[secret] password=[secret] for user bob",
    )
  })

  it("leaves ordinary text with no separator alone", () => {
    for (const text of [
      "Argument `key` is missing",
      "invalid token type",
      "the password was wrong",
    ]) {
      expect(safeErrorText(text)).toBe(text)
    }
  })
})

describe("status codes and other word:number pairs stay readable", () => {
  it.each([
    "HTTP error:404 status:503 code:429",
    "status: 503",
    "status:503",
    "errno:111 exit:1 line:42 retry:3",
    "statusCode:500 error_code:12",
  ])("keeps: %s", (text) => {
    expect(safeErrorText(text)).toBe(text)
  })

  it("still redacts a real host:port next to them", () => {
    expect(safeErrorText("status:503 from db:5432")).toBe(
      "status:503 from [host]",
    )
    expect(safeErrorText("code:429 at mydb-host:5432")).toBe(
      "code:429 at [host]",
    )
  })
})

describe("addresses and paths the first version missed", () => {
  it.each([
    ["connect ECONNREFUSED ::1:5432", "connect ECONNREFUSED [host]"],
    ["connect ECONNREFUSED ::1", "connect ECONNREFUSED [host]"],
    ["at 2606:4700::6810:84e5:443", "at [host]"],
    ["to fe80::1ff:fe23:4567:890a failed", "to [host] failed"],
    ["1:2:3:4:5:6:7:8", "[host]"],
  ])("redacts a bracket-less IPv6 address: %s", (input, output) => {
    expect(safeErrorText(input)).toBe(output)
  })

  it("leaves times, scope operators and ratios alone", () => {
    for (const text of [
      "at 12:30:45 today",
      "std::string failed",
      "ratio 3:2",
    ]) {
      expect(safeErrorText(text)).toBe(text)
    }
  })

  it.each([
    ["open \\\\server\\share\\x.log failed", "open [path] failed"],
    ["open \\\\server\\share\\My Docs\\x.log failed", "open [path] failed"],
    ["open \\\\10.0.0.5\\c$\\dir\\x.log", "open [path]"],
  ])("redacts a UNC path whole: %s", (input, output) => {
    expect(safeErrorText(input)).toBe(output)
  })

  it.each([
    ["open C:\\Users\\John Smith\\app\\x.ts failed", "open [path] failed"],
    ["cannot read C:\\Program Files\\My App\\data\\x.db", "cannot read [path]"],
    ["cannot read /Users/John Smith/app/x.ts", "cannot read [path]"],
    ["cannot read /home/jane doe/My Files/x.log now", "cannot read [path] now"],
  ])("redacts a path with spaces whole: %s", (input, output) => {
    expect(safeErrorText(input)).toBe(output)
  })

  it("does not join two paths or swallow the words between them", () => {
    expect(safeErrorText("see /etc/hosts and /var/log/x")).toBe(
      "see [path] and [path]",
    )
    expect(safeErrorText("and/or the rest")).toBe("and/or the rest")
  })
})

describe("a secret key name ends at the keyword (F10)", () => {
  it.each([
    "max_tokens: 4096 > 4000, which is the maximum",
    "prompt tokens: 5000",
    "Unknown keyword: foo",
    "invalid primary key: id",
    "keyboard: us layout",
    "tokens=5 keys=3",
    "monkey=1 turkey: 2",
    "completion_tokens: 120 total_tokens: 4096",
    "the secrets: none",
    "passwords: 3 failed",
  ])("keeps the counts and words readable: %s", (text) => {
    expect(safeErrorText(text)).toBe(text)
  })

  it.each([
    ["api_key=abc123", "api_key=[secret]"],
    ["access_token: tok-9", "access_token: [secret]"],
    ["client_secret=s3cr3t", "client_secret=[secret]"],
    ["password=hunter2", "password=[secret]"],
    ["token=abc", "token=[secret]"],
    ["secret: x1", "secret: [secret]"],
    ["x-api-key: k-123", "x-api-key: [secret]"],
    ["apiKey=zzz", "apiKey=[secret]"],
    ["API_KEY=zzz", "API_KEY=[secret]"],
    ["access_key=AKIAXYZ", "access_key=[secret]"],
    ["secret_key: abc", "secret_key: [secret]"],
    ["stripeKey=sk_abc", "stripeKey=[secret]"],
    ["openaiKey: sk-1", "openaiKey: [secret]"],
    ["monkey=sk_abc", "monkey=sk_abc"],
    ["Authorization: Bearer abc123def", "Authorization: [secret]"],
    ["refresh_token='a b c'", "refresh_token=[secret]"],
    ['{"password":"hunter2","user":"x"}', '{"password":[secret],"user":"x"}'],
  ])("still redacts %s", (input, output) => {
    expect(safeErrorText(input)).toBe(output)
  })

  it("a word that merely ends in key is not a key name unless it is joined as one", () => {
    expect(safeErrorText("primary key: id")).toBe("primary key: id")
    expect(safeErrorText("foreign_key: users_id")).toBe("foreign_key: [secret]")
  })

  it("keeps other words around a redacted pair", () => {
    expect(
      safeErrorText("max_tokens: 4096 failed, api_key=abc123 rejected"),
    ).toBe("max_tokens: 4096 failed, api_key=[secret] rejected")
  })
})

describe("an unterminated quote redacts to the end", () => {
  it.each([
    ['password="my secret pass', "password=[secret]"],
    ['api_key="unterminated secret words here', "api_key=[secret]"],
    ["token='abc def ghi", "token=[secret]"],
    ['{"password":"my secret pass', '{"password":[secret]'],
  ])("%s", (input, output) => {
    expect(safeErrorText(input)).toBe(output)
  })

  it("takes the rest of the text, not only the next word", () => {
    expect(
      safeErrorText('login failed password="my secret pass and more words'),
    ).toBe("login failed password=[secret]")
  })

  it("a terminated quote still ends at its own closing quote", () => {
    expect(safeErrorText('password="my pass" then more words')).toBe(
      "password=[secret] then more words",
    )
  })

  it("is cut by the cap and leaks nothing when the text is very long", () => {
    const out = safeErrorText(`password="${"secret ".repeat(2000)}`)
    // the input was cut at the cap, so the output says so
    expect(out).toBe("password=[secret] [truncated]")
    expect(out).not.toContain("secret secret")
  })
})

describe("cookie headers are redacted", () => {
  it.each([
    ["Cookie: session=abc123; theme=dark", "Cookie: [secret]"],
    ["Set-Cookie: id=a3fWa; Path=/; HttpOnly", "Set-Cookie: [secret]"],
    ["cookie: a=b", "cookie: [secret]"],
    [
      "request failed with Cookie: sid=9",
      "request failed with Cookie: [secret]",
    ],
  ])("%s", (input, output) => {
    expect(safeErrorText(input)).toBe(output)
  })

  it("ends at the line, so the next line stays", () => {
    expect(safeErrorText("Cookie: a=b; c=d\nconnect refused")).toBe(
      "Cookie: [secret] connect refused",
    )
  })

  it("leaves a word that only contains cookie alone", () => {
    expect(safeErrorText("cookiejar: empty")).toBe("cookiejar: empty")
  })
})

describe("the redaction rules stay fast on hostile 1 MB inputs (loose limit, as in the flake fix)", () => {
  const SHAPES: [string, string][] = [
    ["dots", "a.".repeat(500_000)],
    ["host:port tokens", "db-host:5432 ".repeat(80_000)],
    ["dotted host:port", "a.b.c.d:".repeat(130_000)],
    ["repeated key words", "key.".repeat(250_000)],
    ["token words", "token ".repeat(170_000)],
    ["unterminated quotes", 'password="x '.repeat(90_000)],
    ["cookie headers", "Cookie: a=b; ".repeat(80_000)],
    ["key pairs", "api_key=a ".repeat(100_000)],
    ["backslashes", "C:\\a b\\".repeat(130_000)],
  ]

  it.each(SHAPES)("%s", (_name, text) => {
    const started = performance.now()
    const out = safeErrorText(text)
    // 5 s: the unbounded versions took minutes on some of these, so it still fails on a real regression
    expect(performance.now() - started).toBeLessThan(5000)
    expect(out.length).toBeLessThanOrEqual(160)
  })
})
