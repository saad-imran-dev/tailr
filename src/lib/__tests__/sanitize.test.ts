import { describe, expect, it } from "vitest"
import { sanitizeText } from "../sanitize"

const none = { blockedClientNames: [] as string[] }

describe("sanitizeText secrets", () => {
  it.each([
    ["AWS access key", "key AKIAIOSFODNN7EXAMPLE end", "key [redacted] end"],
    [
      "ghp token",
      "use ghp_abcdefghijklmnopqrstuvwxyz0123456789 now",
      "use [redacted] now",
    ],
    [
      "fine-grained token",
      "use github_pat_11ABCDEFG0_abcdefXYZ123 now",
      "use [redacted] now",
    ],
    [
      "Bearer token",
      "Authorization: Bearer eyJhbGciOi.abc-def_123 ok",
      "Authorization: [redacted] ok",
    ],
    ["api_key assignment", "api_key=abc123xyz rest", "[redacted] rest"],
    ["api-key colon", "api-key: abc123", "[redacted]"],
    ["apikey", "APIKEY = s3cr3t", "[redacted]"],
    ["secret", "client_secret: shhh", "client_[redacted]"],
    ["token", "token=abc", "[redacted]"],
    ["password", "password: hunter2", "[redacted]"],
  ])("redacts %s", (_label, input, expected) => {
    expect(sanitizeText(input, none)).toEqual({
      text: expected,
      redacted: true,
    })
  })

  it("redacts a whole PEM private key block", () => {
    const pem =
      "before\n-----BEGIN RSA PRIVATE KEY-----\nMIIEow\nabc/+=\n-----END RSA PRIVATE KEY-----\nafter"
    expect(sanitizeText(pem, none)).toEqual({
      text: "before\n[redacted]\nafter",
      redacted: true,
    })
  })

  it("redacts an unterminated PEM block to the end of the text", () => {
    const out = sanitizeText(
      "x\n-----BEGIN PRIVATE KEY-----\nMIIEow\nabc",
      none,
    )
    expect(out.text).toBe("x\n[redacted]")
    expect(out.redacted).toBe(true)
  })

  it("redacts quoted JSON-style and multi-word values entirely", () => {
    expect(
      sanitizeText('{"password": "my pass phrase", "a": 1}', none).text,
    ).toBe('{"[redacted], "a": 1}')
    expect(sanitizeText("secret = 'two words' tail", none).text).toBe(
      "[redacted] tail",
    )
  })

  it("redacts every occurrence", () => {
    const out = sanitizeText(
      "AKIAIOSFODNN7EXAMPLE and AKIAABCDEFGHIJKLMNOP",
      none,
    )
    expect(out.text).toBe("[redacted] and [redacted]")
  })

  it("does not double-wrap a value that is already redacted", () => {
    expect(sanitizeText("password: [redacted]", none)).toEqual({
      text: "password: [redacted]",
      redacted: false,
    })
  })

  it("leaves clean text alone", () => {
    const text = "Built a payments API in TypeScript, cutting latency by 40%."
    expect(sanitizeText(text, none)).toEqual({ text, redacted: false })
  })

  it("does not treat ordinary prose as a bearer token", () => {
    const text = "the bearer of bad news"
    expect(sanitizeText(text, none)).toEqual({ text, redacted: false })
  })
})

describe("sanitizeText blocked client names", () => {
  const cfg = { blockedClientNames: ["Acme Corp"] }

  it("replaces a blocked name", () => {
    expect(sanitizeText("Built X for Acme Corp", cfg)).toEqual({
      text: "Built X for an insurance carrier client",
      redacted: true,
    })
  })

  it("is case-insensitive and tolerant of extra whitespace", () => {
    expect(sanitizeText("for ACME   corp, and acme\ncorp.", cfg).text).toBe(
      "for an insurance carrier client, and an insurance carrier client.",
    )
  })

  it("matches whole words only", () => {
    const text = "Acme Corporation and Subacme Corp are different"
    expect(sanitizeText(text, cfg)).toEqual({ text, redacted: false })
  })

  it("prefers the longest of overlapping names", () => {
    const out = sanitizeText("Acme Corp International", {
      blockedClientNames: ["Acme Corp", "Acme Corp International"],
    })
    expect(out.text).toBe("an insurance carrier client")
  })

  it("escapes regex characters in names", () => {
    const out = sanitizeText("worked at A.C.M.E (Pty) Ltd and ACME", {
      blockedClientNames: ["A.C.M.E (Pty) Ltd"],
    })
    expect(out.text).toBe("worked at an insurance carrier client and ACME")
  })

  it("ignores empty and blank names", () => {
    const text = "nothing to hide"
    expect(sanitizeText(text, { blockedClientNames: ["", "  "] })).toEqual({
      text,
      redacted: false,
    })
  })

  it("handles non-ASCII names", () => {
    expect(
      sanitizeText("per Société Générale", {
        blockedClientNames: ["société générale"],
      }).text,
    ).toBe("per an insurance carrier client")
  })

  it("applies secrets and names together", () => {
    const out = sanitizeText("Acme Corp token=abc", cfg)
    expect(out).toEqual({
      text: "an insurance carrier client [redacted]",
      redacted: true,
    })
  })
})
