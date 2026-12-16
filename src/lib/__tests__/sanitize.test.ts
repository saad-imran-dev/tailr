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

  it.each(inputs)("%s (about 100 KB) finishes within 5 s", (_label, text) => {
    const started = performance.now()
    sanitizeText(text, { blockedClientNames: names })
    expect(performance.now() - started).toBeLessThan(5000) // 5 s, not 1 s: the full suite runs in parallel and loads the CPU; the old quadratic code took 26 s or more
  })
})

describe("the * marker: opt in to substring matching for a short name", () => {
  const marked = ["Acme*"]

  it.each([
    ["acmeportal", PH],
    ["ApertureInsurance/acmeportal", `ApertureInsurance/${PH}`],
    ["feature/acmesync", `feature/${PH}`],
    ["api.acmeins.com", `api.${PH}.com`],
    ["MYACME_SERVICE", `${PH}_SERVICE`],
    ["myacme-service", `${PH}-service`],
    ["ACMESYNC_JOB", `${PH}_JOB`],
    ["ACMEINTEGRATION", PH],
    ["acmeapi repo", `${PH} repo`],
    ["Acme and acmeist", `${PH} and ${PH}`],
    ["x(MyAcmeService)y", `x(${PH})y`],
  ])("redacts %j", (text, expected) => {
    expect(run(text, marked)).toEqual({ text: expected, redacted: true })
  })

  it("leaves the same four forms alone without the asterisk (word rule unchanged)", () => {
    for (const text of [
      "acmeportal",
      "feature/acmesync",
      "api.acmeins.com",
      "MYACME_SERVICE",
    ]) {
      expect(run(text, ["Acme"])).toEqual({ text, redacted: false })
    }
    // ...and the word forms still work with or without it
    expect(run("ACME_INTEGRATION and AcmeIntegration", ["Acme"]).text).toBe(
      `${PH}_INTEGRATION and ${PH}Integration`,
    )
    expect(run("ACME_INTEGRATION", marked).text).toBe(`${PH}_INTEGRATION`)
  })

  it("accepts spaces before the asterisk and works for multi-word and long names", () => {
    expect(run("acmeportal", ["Acme *"]).text).toBe(PH)
    expect(run("acmecorpportal and acme-corp-x", ["Acme Corp*"]).text).toBe(
      `${PH} and ${PH}-x`,
    )
    expect(run("globexsync", ["Globex*"]).text).toBe(PH)
  })

  it("is opt-in and honest about its cost: it also redacts inside ordinary words", () => {
    // Whole words are redacted: "making" and "kinetic" go too.
    expect(run("making a kinetic kin", ["Kin*"]).text).toBe(
      `${PH} a ${PH} ${PH}`,
    )
    expect(run("making a kinetic kin", ["Kin"]).text).toBe(
      `making a kinetic ${PH}`,
    )
  })

  it("ignores a name that is only an asterisk or blank", () => {
    for (const name of ["*", " * ", "**", ""]) {
      expect(run("anything at all", [name])).toEqual({
        text: "anything at all",
        redacted: false,
      })
    }
  })

  it("is idempotent", () => {
    const once = run("acmeportal and MYACME_SERVICE", marked)
    expect(run(once.text, marked)).toEqual({ text: once.text, redacted: false })
  })
})

describe("long words that contain a blocked name many times (quadratic cost)", () => {
  const names = ["Zurich", "Acme Corp", "Acme*", "AT&T"]
  const timed = (text: string) => {
    const started = performance.now()
    const out = sanitizeText(text, { blockedClientNames: names })
    return { out, ms: performance.now() - started }
  }

  it.each([
    ["100 KB of zurich repeated", "zurich".repeat(16_667)],
    ["1 MB of zurich repeated", "zurich".repeat(166_667)],
    ["100 KB of acmecorp repeated", "acmecorp".repeat(12_500)],
    ["1 MB of acmecorp repeated", "acmecorp".repeat(125_000)],
    ["100 KB of acme repeated (marker)", "acme".repeat(25_000)],
    [
      "1 MB: one word, the name every 100 characters",
      `${"x".repeat(100)}acme`.repeat(9_600),
    ],
    [
      "1 MB: one word, the name every 3 KB",
      `${"x".repeat(3_000)}zurich`.repeat(333),
    ],
    [
      "100 KB: hundreds of names inside one word",
      `${"q".repeat(250)}ZURICH`.repeat(390),
    ],
  ])("%s finishes within 5 s and redacts the whole word", (_label, text) => {
    const { out, ms } = timed(text)
    expect(ms).toBeLessThan(5000) // 5 s, not 1 s: the full suite runs in parallel and loads the CPU; the old quadratic code took 26 s or more
    expect(out.text).toBe(PH)
    expect(out.redacted).toBe(true)
  })

  it("1 MB of mixed near-misses finishes within 5 s", () => {
    const { out, ms } = timed("Acme Cor Zuric acm AT& ".repeat(43_500))
    expect(ms).toBeLessThan(5000) // 5 s, not 1 s: the full suite runs in parallel and loads the CPU; the old quadratic code took 26 s or more
    expect(out.redacted).toBe(true)
  })

  it("1 MB of names, placeholders and [redacted] markers finishes within 5 s", () => {
    const { ms } = timed(`[redacted] ${PH} Zurich `.repeat(40_000))
    expect(ms).toBeLessThan(5000) // 5 s, not 1 s: the full suite runs in parallel and loads the CPU; the old quadratic code took 26 s or more
  })

  it("1 MB of prose with no match finishes within 5 s and is unchanged", () => {
    const text = "The quick brown fox jumps over the lazy dog. ".repeat(23_000)
    const { out, ms } = timed(text)
    expect(ms).toBeLessThan(5000) // 5 s, not 1 s: the full suite runs in parallel and loads the CPU; the old quadratic code took 26 s or more
    expect(out).toEqual({ text, redacted: false })
  })

  it("keeps the text around a long word intact", () => {
    const { out } = timed(
      `before ${"zurich".repeat(1000)} after, and ${"acmecorp".repeat(500)}.`,
    )
    expect(out.text).toBe(`before ${PH} after, and ${PH}.`)
  })

  it("still finds separate words in a long text", () => {
    const text = Array.from(
      { length: 5_000 },
      (_, i) => `word${i} zurich${i}`,
    ).join(" ")
    const { out, ms } = timed(text)
    expect(ms).toBeLessThan(5000) // 5 s, not 1 s: the full suite runs in parallel and loads the CPU; the old quadratic code took 26 s or more
    expect(out.text.split(PH).length - 1).toBe(5_000)
  })
})

describe("URL credentials with / or @ in the password", () => {
  const none = { blockedClientNames: [] as string[] }

  it.each([
    ["postgres://u:ab/cd@host/db", "postgres://[redacted]@host/db"],
    ["postgres://u:p@ss@host", "postgres://[redacted]@host"],
    [
      "postgres://u:p@ss@word@host:5432/db",
      "postgres://[redacted]@host:5432/db",
    ],
    ["postgres://u:a/b@c/d@host/db", "postgres://[redacted]@host/db"],
    [
      "https://user:pa/ss@example.com/path",
      "https://[redacted]@example.com/path",
    ],
    ["redis://:p/w@host", "redis://[redacted]@host"],
    [
      "mongodb+srv://u:p@cluster.x.net",
      "mongodb+srv://[redacted]@cluster.x.net",
    ],
    [
      "postgres://admin:hunter2@db.internal:5432/x",
      "postgres://[redacted]@db.internal:5432/x",
    ],
    ["postgres://u:1234@host/db", "postgres://[redacted]@host/db"],
    [
      "see postgres://u:ab/cd@host/db, then restart",
      "see postgres://[redacted]@host/db, then restart",
    ],
  ])("redacts everything up to the last @ in %s", (text, expected) => {
    const out = sanitizeText(text, none)
    expect(out).toEqual({ text: expected, redacted: true })
    for (const leaked of ["hunter2", "ab/cd", "ss@", "word", "1234", "a/b"]) {
      expect(out.text).not.toContain(leaked)
    }
  })

  it("leaves URLs that are not credentials alone", () => {
    for (const text of [
      "see https://example.com:8080/path@foo and http://user@host/x",
      "ssh://git@github.com/org/repo.git",
      "https://example.com/@scope/package",
      "https://example.com:8080/a/b@c",
      "mailto:me@example.com and https://a.example/b",
    ]) {
      expect(sanitizeText(text, none)).toEqual({ text, redacted: false })
    }
  })

  it("is idempotent", () => {
    const once = sanitizeText("postgres://u:p@ss@host/db", none)
    expect(sanitizeText(once.text, none)).toEqual({
      text: once.text,
      redacted: false,
    })
  })
})

describe("the placeholder guard ignores letter case", () => {
  it.each([
    "An insurance carrier client won the bid",
    "AN INSURANCE CARRIER CLIENT won the bid",
    "an Insurance Carrier Client won the bid",
    "[REDACTED] and [Redacted]",
  ])("%j is left alone when a blocked name is a word in it", (text) => {
    for (const names of [
      ["client"],
      ["carrier"],
      ["Insurance"],
      ["redacted"],
      ["insurance carrier client"],
    ]) {
      expect(run(text, names)).toEqual({ text, redacted: false })
    }
  })

  it("is idempotent for a sentence that starts with the placeholder", () => {
    const text = "An insurance carrier client asked Acme to fix it"
    const once = run(text, ["client", "Acme"])
    expect(once.text).toBe(`An insurance carrier client asked ${PH} to fix it`)
    expect(run(once.text, ["client", "Acme"])).toEqual({
      text: once.text,
      redacted: false,
    })
  })
})

describe("invisible and numeric entities", () => {
  it.each([
    "Ac&shy;me",
    "Ac&SHY;me",
    "Ac&#173;me",
    "Ac&#xAD;me",
    "Ac&#XAD;me",
    "A&zwj;c&zwnj;me",
    "Ac&#8203;me",
    "Ac&#x200B;me",
    "Ac&lrm;me",
    "Ac&#109;e",
    "Ac&#x6D;e",
    "Ac&#x6d;e",
    "&#65;cme",
    "&#x41;&#99;&#109;&#101;",
    "&#65;&shy;c&#x6D;&#101;",
  ])("redacts %j", (text) => {
    expect(run(`x ${text} y`, ["Acme"])).toEqual({
      text: `x ${PH} y`,
      redacted: true,
    })
  })

  it("works for multi-part names too", () => {
    expect(
      run("Acme&#45;Corp and Acme&#x2D;&shy;Corp", ["Acme Corp"]).text,
    ).toBe(`${PH} and ${PH}`)
  })

  it("reads an invalid or out-of-range reference as a separator", () => {
    expect(run("Acme&#0;Corp and Acme&#9999999;Corp", ["Acme Corp"]).text).toBe(
      `${PH} and ${PH}`,
    )
    expect(run("Ac&#9999999;me", ["Acme"]).redacted).toBe(false)
  })

  it("leaves unrelated entities and text alone", () => {
    const text = "Tom &amp; Jerry &lt;3 &copy; 2026 &#169; fine"
    expect(run(text, ["Acme"])).toEqual({ text, redacted: false })
  })
})

describe("every URL credential in a token (R1)", () => {
  const none = { blockedClientNames: [] as string[] }
  const clean = (text: string) => sanitizeText(text, none)

  it.each([
    [
      "https://proxy/?url=https://admin:pw@db.internal",
      "https://proxy/?url=https://[redacted]@db.internal",
    ],
    [
      "https://a.com/r?to=postgres://admin:s3cret@db",
      "https://a.com/r?to=postgres://[redacted]@db",
    ],
    [
      "https://app.x.com/oauth/callback?redirect_uri=https://svc:Sup3r@internal",
      "https://app.x.com/oauth/callback?redirect_uri=https://[redacted]@internal",
    ],
    [
      "[db](https://wiki.x.com/db)postgres://admin:pw@db",
      "[db](https://wiki.x.com/db)postgres://[redacted]@db",
    ],
    [
      "see:https://docs/x->postgres://admin:pw@db",
      "see:https://docs/x->postgres://[redacted]@db",
    ],
  ])(
    "redacts the credentials after an earlier plain URL in %s",
    (text, expected) => {
      expect(clean(text)).toEqual({ text: expected, redacted: true })
    },
  )

  it("redacts a markdown link glued to a connection string, whatever the link host looks like", () => {
    for (const text of [
      "[x](https://a.example)postgres://admin:pw@db",
      "[x](https://a.example/)postgres://admin:pw@db",
      "<https://a.example>postgres://admin:pw@db",
    ]) {
      const out = clean(text)
      expect(out.redacted).toBe(true)
      expect(out.text).not.toMatch(/admin|pw@/)
      expect(out.text).toContain("[redacted]@db")
    }
  })

  it("redacts two credentialed URLs in one token, both secrets", () => {
    for (const text of [
      "postgres://a:b@h1,postgres://c:d@h2",
      "amqp://u:p@h1,amqp://u2:p2@h2",
      "https://x/?a=postgres://u1:secret1@h1&b=redis://:secret2@h2",
    ]) {
      const out = clean(text)
      expect(out.redacted).toBe(true)
      expect(out.text).not.toMatch(/secret|a:b|c:d|u:p|u2:p2|:p@|:p2@/)
    }
  })

  it("redacts two credentialed URLs separated by spaces, each on its own", () => {
    expect(clean("postgres://a:b@h1 and postgres://c:d@h2").text).toBe(
      "postgres://[redacted]@h1 and postgres://[redacted]@h2",
    )
  })

  it.each([
    [
      "https://x/y?u=postgres://u:ab/cd@host/db",
      "https://x/y?u=postgres://[redacted]@host/db",
    ],
    [
      "https://x/y?u=postgres://u:p@ss@host",
      "https://x/y?u=postgres://[redacted]@host",
    ],
    [
      "https://x/?r=https://svc:a/b@c@internal/path",
      "https://x/?r=https://[redacted]@internal/path",
    ],
    ["https://x/?u=redis://:p/w@host", "https://x/?u=redis://[redacted]@host"],
  ])(
    "handles a password with / or @ in the second URL: %s",
    (text, expected) => {
      expect(clean(text)).toEqual({ text: expected, redacted: true })
    },
  )

  it("leaves URLs without credentials untouched, including a second plain URL", () => {
    for (const text of [
      "https://proxy/?url=https://example.com/a",
      "see https://a.com/x?next=https://b.com:8080/p@q",
      "https://example.com/@scope/pkg?x=https://b.com/@y",
      "https://github.com/org/repo/blob/main/a@b.ts?ref=https://x.example/c",
      "git+ssh://git@github.com/org/repo.git",
      "https://a.com/?next=ssh://git@github.com/org/repo.git",
      "http://user@host/x?y=http://other@host2/z",
      "https://example.com:8080/path@foo?then=http://example.org:9090/q@r",
    ]) {
      expect(clean(text)).toEqual({ text, redacted: false })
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
    ["jdbc:mysql://u:p@h/db", "jdbc:mysql://[redacted]@h/db"],
    ["postgres://user:@host/db", "postgres://[redacted]@host/db"],
    ["postgres://u:p@[::1]:5432/db", "postgres://[redacted]@[::1]:5432/db"],
    ["postgres://u:2024@host", "postgres://[redacted]@host"],
    ["postgres://u:ab/cd@host/db", "postgres://[redacted]@host/db"],
    ["postgres://u:p@ss@host", "postgres://[redacted]@host"],
    [
      "postgres://u:p@ss@word@host:5432/db",
      "postgres://[redacted]@host:5432/db",
    ],
  ])("still redacts %s (nothing regresses from ad69bb6)", (text, expected) => {
    expect(clean(text)).toEqual({ text: expected, redacted: true })
  })

  it("a second pass over redacted output changes nothing", () => {
    for (const text of [
      "https://proxy/?url=https://admin:pw@db.internal",
      "[x](https://a.example)postgres://admin:pw@db",
      "postgres://a:b@h1,postgres://c:d@h2",
    ]) {
      const once = clean(text)
      expect(clean(once.text)).toEqual({ text: once.text, redacted: false })
    }
  })

  it("stays fast on long runs of :// with and without @", () => {
    for (const text of [
      `${"https://proxy/?url=".repeat(5_000)}https://u:p@h`,
      "://x@".repeat(20_000),
      `${"a://".repeat(25_000)}@`,
      `${"://a:b".repeat(15_000)}@`,
      "https://x/?u=".repeat(7_000),
    ]) {
      const started = performance.now()
      clean(text)
      expect(performance.now() - started).toBeLessThan(5000) // 5 s, not 1 s: the full suite runs in parallel and loads the CPU; the old quadratic code took 26 s or more
    }
  })
})

describe("long runs of percent escapes are linear (m1)", () => {
  const timed = (text: string, names: string[]) => {
    const started = performance.now()
    const out = sanitizeText(text, { blockedClientNames: names })
    return { out, ms: performance.now() - started }
  }

  it("1 MB of %XX escapes with a short blocked name finishes within 5 s", () => {
    const { out, ms } = timed("%61%63%6d%65".repeat(83_334), ["Acme"])
    expect(ms).toBeLessThan(5000) // 5 s, not 1 s: the full suite runs in parallel and loads the CPU; the old quadratic code took 26 s or more
    expect(out.redacted).toBe(false) // a glued lowercase run is not the word "Acme"
  })

  it("1 MB of escapes decoding to a long glued word is redacted whole under the * marker", () => {
    const { out, ms } = timed("%61%63%6d%65".repeat(83_334), ["Acme*"])
    expect(ms).toBeLessThan(5000) // 5 s, not 1 s: the full suite runs in parallel and loads the CPU; the old quadratic code took 26 s or more
    expect(out.text).toBe(PH)
  })

  it.each([
    ["100 KB", "%61%63%6d%65".repeat(8_334)],
    ["200 KB", "%61%63%6d%65".repeat(16_667)],
    ["1 MB of one escaped letter", "%41".repeat(333_334)],
    ["1 MB of invalid bytes", "%FF".repeat(333_334)],
    ["1 MB of truncated multi-byte leads", "%C3".repeat(333_334)],
    ["1 MB of overlong and surrogate bytes", "%C0%80%ED%A0%80".repeat(66_667)],
    ["1 MB of escaped zero-width spaces", "%E2%80%8B".repeat(111_112)],
    ["1 MB of escaped u-umlauts", "%C3%BC".repeat(166_667)],
    ["1 MB of escaped spaces", "%20".repeat(333_334)],
    [
      "1 MB of mixed valid and invalid",
      "%41%FF%63%C3%6D%E2%80%65".repeat(41_667),
    ],
  ])("%s finishes within 5 s with short and long names", (_label, text) => {
    for (const names of [["Acme"], ["Acme Corp", "Zürich", "AT&T*"]]) {
      expect(timed(text, names).ms).toBeLessThan(5000) // 5 s, not 1 s: the full suite runs in parallel and loads the CPU; the old quadratic code took 26 s or more
    }
  })

  it("reads the case of the decoded letter, not of the escape: x%41cme is xAcme", () => {
    expect(run("x%41cme", ["Acme"])).toEqual({ text: `x${PH}`, redacted: true })
    expect(run("x%61cme", ["Acme"]).redacted).toBe(false) // xacme: glued lowercase
    expect(run("ACME%49ntegration", ["Acme"]).text).toBe(`${PH}%49ntegration`)
    expect(run("acme%49ntegration", ["Acme"]).text).toBe(`${PH}%49ntegration`)
  })

  it("replaces exactly the escaped characters and keeps the text around them", () => {
    expect(run("pre-%41cme-post", ["Acme"]).text).toBe(`pre-${PH}-post`)
    expect(run("%41%63%6D%65%20%43%6F%72%70 rest", ["Acme Corp"]).text).toBe(
      `${PH} rest`,
    )
    expect(run("%5Bx%5D %41%63%6d%65 %5Bend%5D", ["Acme"]).text).toBe(
      `%5Bx%5D ${PH} %5Bend%5D`,
    )
  })

  it("still decodes multi-byte characters: Z%C3%BCrich, emoji, and a CJK name", () => {
    expect(run("Z%C3%BCrich office", ["Zürich"]).text).toBe(`${PH} office`)
    expect(run("%E6%9D%B1%E4%BA%AC%E6%B5%B7%E4%B8%8A", ["東京海上"]).text).toBe(
      PH,
    )
    expect(run("%F0%9F%9A%80 %41cme", ["Acme"]).text).toBe(`%F0%9F%9A%80 ${PH}`)
    expect(run("Acme%E2%80%8BCorp", ["Acme Corp"]).text).toBe(PH)
  })

  it("treats invalid bytes as separators and keeps going", () => {
    const text = "%FF%FEAcme%C3 %ED%A0%80 Acme%80"
    const out = run(text, ["Acme"])
    expect(out.text).toBe(`%FF%FE${PH}%C3 %ED%A0%80 ${PH}%80`)
    expect(run("Ac%C3me", ["Acme"])).toEqual({
      text: "Ac%C3me",
      redacted: false,
    })
    expect(run("%E2%80", ["Acme"]).redacted).toBe(false)
    expect(run("%", ["Acme"]).redacted).toBe(false)
    expect(run("100%", ["Acme"]).redacted).toBe(false)
    expect(run("%4", ["Acme"]).redacted).toBe(false)
  })

  it("keeps escaped text that is not a name untouched", () => {
    const text = "q=hello%20world%21&x=%E2%9C%93"
    expect(run(text, ["Acme", "Zürich"])).toEqual({ text, redacted: false })
  })
})
