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
      "[redacted] ok",
    ],
    ["api_key assignment", "api_key=abc123xyz rest", "[redacted] rest"],
    ["api-key colon", "api-key: abc123", "[redacted]"],
    ["apikey", "APIKEY = s3cr3t", "[redacted]"],
    ["secret", "client_secret: shhh", "[redacted]"],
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

  it("matches a long name as a substring and redacts the whole word around it", () => {
    expect(
      sanitizeText("Acme Corporation and Subacme Corp are different", cfg).text,
    ).toBe(
      "an insurance carrier client and an insurance carrier client are different",
    )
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

const run = (text: string, names: string[]) =>
  sanitizeText(text, { blockedClientNames: names })
const PH = "an insurance carrier client"

describe("blocked names across separators and forms (long names, substring rule)", () => {
  const names = ["Acme Corp"]

  it.each([
    ["acme-corp-portal repo", `${PH}-portal repo`],
    ["ApertureInsurance/acme-corp-sync", `ApertureInsurance/${PH}-sync`],
    ["ACME_CORP_SYNC", `${PH}_SYNC`],
    ["acme_corp", PH],
    ["AcmeCorp", PH],
    ["Acme  Corp", PH],
    ["Acme\t\n Corp", PH],
    ["Acme.Corp", PH],
    ["acme - corp", PH],
    ["ACMECORP", PH],
    ["aCmE cOrP", PH],
    ["AcmeCorporation", PH],
    ["MyAcmeCorpService", PH],
    ["acme-corp2", PH],
    ["Acme Corp's", `${PH}'s`],
    ["for Acme Corp, and Acme Corp.", `for ${PH}, and ${PH}.`],
  ])("redacts %j", (text, expected) => {
    const out = run(text, names)
    expect(out).toEqual({ text: expected, redacted: true })
    expect(out.text.toLowerCase()).not.toContain("acme")
  })

  it("redacts a name with a short part such as C++ Co and AT&T", () => {
    expect(run("worked for AT&T and c++ co", ["AT&T", "C++ Co"]).text).toBe(
      `worked for ${PH} and ${PH}`,
    )
    expect(run("AT & T portal", ["AT&T"]).redacted).toBe(true)
  })

  it("merges a shorter name nested inside a longer one into a single placeholder", () => {
    expect(run("Acme-Corp portal", ["Acme Corp", "Acme"]).text).toBe(
      `${PH} portal`,
    )
    expect(run("Acme Corp and Acme", ["Acme", "Acme Corp"]).text).toBe(
      `${PH} and ${PH}`,
    )
  })
})

describe("blocked names under the threshold (word rule)", () => {
  const names = ["Acme"]

  it.each([
    ["ACME_INTEGRATION", `${PH}_INTEGRATION`],
    ["acmeIntegration", `${PH}Integration`],
    ["AcmeIntegration", `${PH}Integration`],
    ["ACMEIntegration", `${PH}Integration`],
    ["Acmes integration", `${PH} integration`],
    ["Acme2 rollout", `${PH} rollout`],
    ["acme-sync", `${PH}-sync`],
    ["feature/acme/sync", `feature/${PH}/sync`],
    ["Acme's data", `${PH}'s data`],
    ["(Acme)", `(${PH})`],
    ["myAcme service", `my${PH} service`],
    ["Acme", PH],
    ["ACME", PH],
  ])("redacts %j", (text, expected) => {
    expect(run(text, names)).toEqual({ text: expected, redacted: true })
  })

  it("does not touch ordinary words that merely contain the name", () => {
    const text = "The acne cream, the academy and acmeist remarks"
    expect(run(text, names)).toEqual({ text, redacted: false })
  })

  it("keeps a word that starts with a blocked 4-letter name when it is lowercase", () => {
    const text =
      "Corporate policy at the corporation, plus a corpse and a corporal"
    expect(run(text, ["Corp"])).toEqual({ text, redacted: false })
  })

  it("accepts that a trailing plural s is a match: 'corps' is read as 'Corp' plural", () => {
    expect(run("the Marine corps", ["Corp"]).text).toBe(`the Marine ${PH}`)
  })

  it("redacts the name as its own word, with punctuation or separators", () => {
    expect(
      run("Corp. announced; corp-dev and corp_x met (Corp)", ["Corp"]).text,
    ).toBe(`${PH}. announced; ${PH}-dev and ${PH}_x met (${PH})`)
  })

  it("documents the threshold: 5 characters and up match inside words", () => {
    expect(run("purchase order", ["Chase"]).text).toBe(
      `pur${PH} order`.replace(`pur${PH}`, PH),
    )
    expect(run("Initechnology rollout", ["Initech"]).text).toBe(`${PH} rollout`)
    expect(run("Acmeist remarks", ["Acme"]).redacted).toBe(false)
    expect(run("Acmeist remarks", ["Acmei"]).redacted).toBe(true)
  })

  it("is case-insensitive", () => {
    expect(run("aCmE and ACME and acme", names).text).toBe(
      `${PH} and ${PH} and ${PH}`,
    )
  })
})

describe("blocked names and Unicode forms", () => {
  it("matches an NFD name against NFC text and the reverse", () => {
    const nfc = "Zürich"
    const nfd = "Zürich"
    expect(run(`${nfd} rollout`, [nfc])).toEqual({
      text: `${PH} rollout`,
      redacted: true,
    })
    expect(run(`${nfc} rollout`, [nfd])).toEqual({
      text: `${PH} rollout`,
      redacted: true,
    })
    expect(run(`${nfd} rollout`, [nfd])).toEqual({
      text: `${PH} rollout`,
      redacted: true,
    })
  })

  it("ignores zero-width characters inside the text and removes them with the match", () => {
    expect(run("x Ac​me y", ["Acme"])).toEqual({
      text: `x ${PH} y`,
      redacted: true,
    })
    expect(run("Acme​Corp", ["Acme"]).redacted).toBe(true)
    expect(run("Acme​Corp", ["Acme Corp"]).text).toBe(PH)
    expect(run("A‌‍c⁠m﻿e", ["Acme"]).text).toBe(PH)
    expect(run("Ac­me", ["Acme"]).text).toBe(PH)
  })

  it("ignores zero-width characters inside the blocked name", () => {
    expect(run("Acme rollout", ["Ac​me"]).text).toBe(`${PH} rollout`)
  })

  it("folds full-width forms", () => {
    expect(run("Ａｃｍｅ rollout", ["Acme"]).text).toBe(`${PH} rollout`)
  })

  it("ignores accents and folds a few look-alikes", () => {
    expect(run("ZURICH office", ["Zürich"]).text).toBe(`${PH} office`)
    expect(run("Zürich office", ["Zurich"]).text).toBe(`${PH} office`)
    expect(run("STRASSE", ["Straße"]).text).toBe(PH)
    expect(run("İstanbul Re", ["istanbul re"]).redacted).toBe(true)
    expect(run("Аcme rollout", ["Acme"]).text).toBe(`${PH} rollout`) // Cyrillic A
  })

  it("maps the match back to the right place when earlier text expands", () => {
    // "ß" becomes "ss" in the skeleton: the replaced span must still be exact.
    expect(run("Straße: Acme and more", ["Acme"]).text).toBe(
      `Straße: ${PH} and more`,
    )
    expect(run("ﬁnd Acme here", ["Acme"]).text).toBe(`ﬁnd ${PH} here`)
    expect(run("😀 Acme 😀", ["Acme"]).text).toBe(`😀 ${PH} 😀`)
  })
})

describe("blocked names inside URLs and escaped markup", () => {
  it.each([
    [
      "https://github.com/org/Acme%20Corp/pull/1",
      ["Acme Corp"],
      `https://github.com/org/${PH}/pull/1`,
    ],
    ["acme%2Dcorp%5Fsync", ["Acme Corp"], `${PH}%5Fsync`],
    [
      "https://x.example/Z%C3%BCrich/rollout",
      ["Zürich"],
      `https://x.example/${PH}/rollout`,
    ],
    ["q=Acme+Corp&x=1", ["Acme Corp"], `q=${PH}&x=1`],
    ["AT&amp;T rollout", ["AT&T"], `${PH} rollout`],
    ["Acme&nbsp;Corp rollout", ["Acme Corp"], `${PH} rollout`],
    ["Acme&#32;Corp and Acme&#x20;Corp", ["Acme Corp"], `${PH} and ${PH}`],
    ["%41cme rollout", ["Acme"], `${PH} rollout`],
  ])("redacts %j", (text, names, expected) => {
    expect(run(text, names)).toEqual({ text: expected, redacted: true })
  })

  it("treats a malformed escape as a separator and keeps going", () => {
    expect(run("Acme%ZZCorp %E0%A4%A rollout Acme", ["Acme"]).redacted).toBe(
      true,
    )
    expect(run("100% sure & done; Acme", ["Acme"]).text).toBe(
      `100% sure & done; ${PH}`,
    )
  })
})

describe("blocked name edge cases", () => {
  it("escapes regex characters in names", () => {
    // Punctuation inside a name only separates its letter parts, so it matches
    // however the parts are joined (and over-matches single-letter parts).
    expect(run("a (b+c) [d] x", ["(b+c) [d]"]).text).toBe(`a (${PH}] x`)
    expect(run("Foo (UK) rollout", ["Foo (UK)"]).redacted).toBe(true)
    expect(run("a.b*c?d rollout", ["a.b*c?d"]).text).toBe(`${PH} rollout`)
    expect(run("anything", ["^(a+)+$"]).redacted).toBe(false)
  })

  it("ignores names with no letters or digits", () => {
    expect(run("hello", ["", "  ", "---", "...", "()"])).toEqual({
      text: "hello",
      redacted: false,
    })
  })

  it("redacts several different names in one text", () => {
    expect(
      run("Acme and Globex plus Initech-prod", ["Acme", "Globex", "Initech"])
        .text,
    ).toBe(`${PH} and ${PH} plus ${PH}-prod`)
  })

  it("does not rematch its own placeholder, even when a name is a word in it", () => {
    for (const names of [
      ["client"],
      ["insurance"],
      ["carrier"],
      ["insurance carrier client"],
    ]) {
      const text = `built it for ${PH} and ${PH}`
      expect(run(text, names)).toEqual({ text, redacted: false })
    }
  })

  it("does not rematch [redacted]", () => {
    expect(
      run("password: [redacted] and token=[redacted]", ["redacted"]),
    ).toEqual({
      text: "password: [redacted] and token=[redacted]",
      redacted: false,
    })
  })

  it("keeps a name that touches the placeholder", () => {
    expect(run(`${PH} Acme`, ["Acme", "client"]).text).toBe(`${PH} ${PH}`)
  })
})

describe("secrets", () => {
  it.each([
    "aws_secret_access_key=wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY",
    "AWS_SECRET_ACCESS_KEY: wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY",
    "aws_secret=abc123",
    "SECRET_KEY=django-insecure-abc123",
    "DB_PASS=hunter2",
    "DB_PASSWORD=hunter2",
    "dbPassword: hunter2",
    "passwd=foo",
    "pwd: foo",
    "private_key: abc",
    "client_secret_value=abc",
    "STRIPE_SECRET: abc",
    "GITHUB_TOKEN=ghp_abc",
    "OPENAI_API_KEY=sk-abc",
    "x-api-key: abc123",
    "accesstoken=abc123",
    "MY_SERVICE_PASSWORD := foo",
    "password => foo",
    'password: "two words"',
    "password: 'two words'",
    'password: "ab\\"cd"',
    "?access_token=abc123&next=1",
  ])("redacts the value in %j", (text) => {
    const out = sanitizeText(text, { blockedClientNames: [] })
    expect(out.redacted).toBe(true)
    expect(out.text).toContain("[redacted]")
    for (const leaked of [
      "wJalr",
      "hunter2",
      "django-insecure",
      "abc123",
      "two words",
      "foo",
      'cd"',
      "sk-abc",
      "ghp_abc",
    ]) {
      expect(out.text).not.toContain(leaked)
    }
  })

  it.each([
    [
      "postgres://admin:hunter2@db.internal:5432/x",
      "postgres://[redacted]@db.internal:5432/x",
    ],
    [
      "mongodb+srv://u:p@cluster.x.net",
      "mongodb+srv://[redacted]@cluster.x.net",
    ],
    ["redis://:pass@host", "redis://[redacted]@host"],
    [
      "https://user:p%40ss@example.com/path",
      "https://[redacted]@example.com/path",
    ],
  ])("redacts only the credentials of %s", (text, expected) => {
    expect(sanitizeText(text, { blockedClientNames: [] })).toEqual({
      text: expected,
      redacted: true,
    })
  })

  it.each([
    "Authorization: Basic dXNlcjpwYXNz",
    "Authorization: Bearer abc",
    "authorization=Bearer abcdefghijklmnop",
    "Basic dXNlcjEyMzQ1",
    "Bearer: abcdefghijklmn",
    "Bearer abcdefghijklmn",
  ])("redacts the credential in %j", (text) => {
    const out = sanitizeText(text, { blockedClientNames: [] })
    expect(out.redacted).toBe(true)
    expect(out.text).toBe("[redacted]")
  })

  it.each([
    "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.sig-nature_1",
    "sk-ant-api03-abcDEF123_456-xyz",
    "sk-proj-abcdefghijklmnopqrstuvwxyz0123456789",
    "sk_live_abcdef123456",
    "rk_test_abcdef123456",
    "xoxb-123456789012-abcdefABCDEF",
    "xoxp-123-456-abcdef",
    "xapp-1-A0123-456-abcdef",
    "AKIAIOSFODNN7EXAMPLE",
    "ASIAIOSFODNN7EXAMPLE",
    "glpat-abcdefghij0123456789",
    "npm_abcdefghijklmnopqrstuvwxyz0123456789",
    `AIza${"a".repeat(35)}`,
    "ghp_abcdefghijklmnopqrstuvwxyz0123456789",
    "github_pat_11ABCDEFG0_abcdefXYZ",
  ])("redacts the token %j wherever it sits", (token) => {
    expect(
      sanitizeText(`see ${token} now`, { blockedClientNames: [] }),
    ).toEqual({
      text: "see [redacted] now",
      redacted: true,
    })
  })

  it("redacts a PGP private key block", () => {
    const pgp =
      "x\n-----BEGIN PGP PRIVATE KEY BLOCK-----\nlQOYBF\n=abcd\n-----END PGP PRIVATE KEY BLOCK-----\ny"
    expect(sanitizeText(pgp, { blockedClientNames: [] })).toEqual({
      text: "x\n[redacted]\ny",
      redacted: true,
    })
  })

  it("leaves ordinary prose and code identifiers alone", () => {
    for (const text of [
      "Basic understanding of SQL and Basic knowledge of testing",
      "Reviewed the secretary: Jane, the compass: north and passport: valid",
      "the tokenizer: fast, tokens are split, a password-reset flow",
      "task-queue and risk-based sk-learn style names",
      "see https://example.com:8080/path@foo and http://user@host/x",
      "ssh://git@github.com/org/repo.git",
      "Built a token bucket rate limiter and a secrets rotation job",
    ]) {
      expect(sanitizeText(text, { blockedClientNames: [] })).toEqual({
        text,
        redacted: false,
      })
    }
  })

  it("treats a value that is already [redacted] as no new finding", () => {
    expect(
      sanitizeText("password: [redacted]", { blockedClientNames: [] }),
    ).toEqual({
      text: "password: [redacted]",
      redacted: false,
    })
  })
})

describe("idempotence and clean prose", () => {
  const names = ["Acme Corp", "Acme", "Zürich", "client", "Initech"]
  const samples = [
    "Built X for Acme Corp, acme-corp-sync and ACME_CORP",
    "AcmeIntegration for Zürich with Initechnology",
    "password: hunter2 and postgres://u:p@h/db and eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.sig",
    "Authorization: Basic dXNlcjpwYXNz and AKIAIOSFODNN7EXAMPLE",
    "an insurance carrier client was already redacted for the client",
    "Ac​me and Ａｃｍｅ",
    "-----BEGIN RSA PRIVATE KEY-----\nabc\n-----END RSA PRIVATE KEY-----",
    "nothing to hide here",
  ]

  it.each(samples)("a second pass changes nothing: %j", (text) => {
    const once = sanitizeText(text, { blockedClientNames: names })
    const twice = sanitizeText(once.text, { blockedClientNames: names })
    expect(twice).toEqual({ text: once.text, redacted: false })
  })

  it("leaves a normal sentence untouched when Acme and Corp are blocked", () => {
    const text =
      "The acne treatment at the academy was a corporate gift; the corporation held a meeting about the corpse of an old campaign."
    expect(
      sanitizeText(text, { blockedClientNames: ["Acme", "Corp"] }),
    ).toEqual({
      text,
      redacted: false,
    })
  })

  it("leaves everyday engineering prose untouched", () => {
    const text =
      "Cut p95 latency by 40% after moving the billing API to PostgreSQL 16, adding retries and a Kubernetes rollout across 3 regions."
    expect(
      sanitizeText(text, {
        blockedClientNames: ["Acme", "Corp", "Globex Industries"],
      }),
    ).toEqual({
      text,
      redacted: false,
    })
  })
})

describe("performance on long, adversarial input", () => {
  const names = ["Acme Corp", "Acme", "Zürich", "AT&T"]
  const inputs: [string, string][] = [
    ["near-miss names", "Acme Cor ".repeat(11_500)],
    ["separator runs", `acme${"-".repeat(100_000)}`],
    ["alternating names", "acme-acme-corp-".repeat(7_000)],
    ["repeated keyword", "token".repeat(20_000)],
    ["keyword and colon", "token:".repeat(17_000)],
    ["unterminated quotes", 'password:"'.repeat(10_000)],
    ["dotted words", "a.".repeat(50_000)],
    ["scheme runs", "://".repeat(33_000)],
    ["repeated PEM header", "-----BEGIN PRIVATE KEY-----".repeat(4_000)],
    ["PEM header spaces", `-----BEGIN ${"A ".repeat(50_000)}`],
    ["bearer", `Bearer ${"a".repeat(100_000)}`],
    ["jwt prefix", "eyJ.".repeat(25_000)],
    ["authorization", "Authorization ".repeat(7_000)],
    ["basic", "Basic ".repeat(16_000)],
    ["decomposed accents", "Zürich ".repeat(10_000)],
    ["zero-width runs", `Ac${"​".repeat(100_000)}me`],
    ["plain letters", "a".repeat(100_000)],
  ]

  it.each(inputs)(
    "%s (about 100 KB) finishes well under a second",
    (_label, text) => {
      const started = performance.now()
      sanitizeText(text, { blockedClientNames: names })
      expect(performance.now() - started).toBeLessThan(500)
    },
  )
})
