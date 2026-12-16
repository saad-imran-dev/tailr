import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { afterAll, describe, expect, it } from "vitest"

// Where mail code may touch the network or a mailbox, as an ALLOWLIST. Reading
// a mailbox (imap.ts) and keeping what it reads (sync.ts) are the only mail
// files that may come near the network, and each has the narrowest rule that
// lets it work. Every other file is pure text handling. Sending is allowed
// nowhere: a mail-sending package may not be imported by any source file.
//
// The checker reads import specifiers (static, dynamic, require, re-exports) and
// tokens, after removing comments, so a space before a bracket, a computed
// property name or a missing "node:" prefix does not get past it.
//
// It is a TRIPWIRE for accidental additions, not a security boundary: the code
// in this repo is ours, and code that builds its own way to the network at run
// time (a name assembled from parts and looked up on an object the checker does
// not know) can still get past it. The real guards are that no sending package
// is installed and that the mailbox is opened read-only.

type Rule = {
  // Modules this file may import although they are network or mailbox modules.
  allow: string[]
  // May name a mail host in a string (the mailbox reader reads it from its own
  // settings or has a default). A sending service host is never allowed.
  hosts?: boolean
}

const ALLOWLIST: Record<string, Rule> = {
  "src/lib/mail/imap.ts": { allow: ["imapflow", "mailparser"], hosts: true },
  // sync.ts reads through the reader module and nothing else.
  "src/lib/mail/sync.ts": { allow: ["./imap"] },
  // Applies what one parsed mail says to the database. No mailbox, no network.
  "src/lib/mail/effects.ts": { allow: [] },
}
const NARROW = { allow: [] as string[] }

// Network, process and mailbox modules, with and without the "node:" prefix.
const BAD_MODULES = new Set([
  "net",
  "tls",
  "http",
  "https",
  "http2",
  "dns",
  "dns/promises",
  "dgram",
  "child_process",
  "cluster",
  "worker_threads",
  "vm",
  "ws",
  "axios",
  "got",
  "undici",
  "ky",
  "ofetch",
  "superagent",
  "node-fetch",
  "cross-fetch",
  "socket.io",
  "socket.io-client",
  "nodemailer",
  "imapflow",
  "mailparser",
  "emailjs",
  "smtp-connection",
  "smtp-server",
])
// A mail-sending package, anywhere, even in an allowlisted file.
const SENDING =
  /nodemailer|smtp|emailjs|sendmail|mailgun|sendgrid|postmark|ses-client/i

// One plain string: no template part, no joining.
const LITERAL = "(?:\"[^\"\\n]*\"|'[^'\\n]*'|`[^`$\\n]*`)"
const STRINGS = /"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|`(?:[^`\\]|\\.)*`/g
// A mail host named inside a string: the mailbox and sending services.
const HOST_WORD = /\b(?:smtp|imap|ses)\b|sendgrid|mailgun|postmark|sparkpost/i
const SENDING_HOST = /\b(?:smtp|ses)\b|sendgrid|mailgun|postmark|sparkpost/i

const BAD_TOKENS: [RegExp, string][] = [
  [/\bfetch\b/, "fetch"],
  [/\bsendBeacon\b/, "sendBeacon"],
  [/\bgetBuiltinModule\b/, "getBuiltinModule"],
  [/\bcreateRequire\b/, "createRequire"],
  // import() or require() of anything but one plain string
  [
    new RegExp(`\\b(?:import|require)\\s*\\(\\s*(?!${LITERAL}\\s*\\))`),
    "non-literal import or require",
  ],
  // global, self or window indexed by anything but one plain string
  [
    new RegExp(`\\b(?:global|self|window)\\s*\\[\\s*(?!${LITERAL}\\s*\\])`),
    "global indexed by a computed key",
  ],
  [/\bXMLHttpRequest\b/, "XMLHttpRequest"],
  [/\bWebSocket\b/, "WebSocket"],
  [/\bEventSource\b/, "EventSource"],
  [/\bglobalThis\b/, "globalThis"],
  [/\bprocess\s*\.\s*env\b/, "process.env"],
  [/\bconsole\b/, "console"],
  [/\beval\b/, "eval"],
  [/\bnew\s+Function\b/, "new Function"],
  [/(?<![.\w])Function\s*\(/, "Function("],
]

const stripComments = (source: string) =>
  source
    .replace(/\/\*[\s\S]*?\*\//g, " ")
    .replace(/(^|[^:"'`\\])\/\/[^\n]*/g, "$1")

// A relative specifier that names the reader or the sync module.
const READER_SPEC = /^\.{1,2}\/(?:.*\/)?(?:imap|sync)(?:\.[tj]sx?)?$/

function specifiers(code: string): string[] {
  const found: string[] = []
  for (const re of [
    /\bfrom\s*["']([^"']+)["']/g,
    /\bimport\s*["']([^"']+)["']/g,
    /\bimport\s*\(\s*["']([^"']+)["']\s*\)/g,
    /\brequire\s*\(\s*["']([^"']+)["']\s*\)/g,
  ]) {
    for (const m of code.matchAll(re)) found.push(m[1])
  }
  return found
}

// What is wrong with this source, given the modules the file may import.
function violations(source: string, rule: Rule = NARROW): string[] {
  const code = stripComments(source)
  const problems: string[] = []
  for (const spec of specifiers(code)) {
    const name = spec.replace(/^node:/, "")
    if (SENDING.test(name)) problems.push(`sending package: ${spec}`)
    else if (BAD_MODULES.has(name) && !rule.allow.includes(name)) {
      problems.push(`module: ${spec}`)
    } else if (READER_SPEC.test(name) && !rule.allow.includes("./imap")) {
      // A pure module that reaches the mailbox reader (or the code that
      // drives it) through a relative import or a re-export.
      problems.push(`module: ${spec}`)
    }
  }
  const imported = new Set(specifiers(code))
  for (const text of code.match(STRINGS) ?? []) {
    // An import specifier was judged above as a module.
    if (imported.has(text.slice(1, -1))) continue
    const bad = rule.hosts ? SENDING_HOST : HOST_WORD
    if (bad.test(text)) problems.push(`host string: ${text.slice(0, 40)}`)
  }
  for (const [re, label] of BAD_TOKENS) {
    if (re.test(code)) problems.push(`token: ${label}`)
  }
  return problems
}

async function allSource(root: string): Promise<string[]> {
  const out: string[] = []
  const stack = [root]
  while (stack.length > 0) {
    const dir = stack.pop() as string
    for (const e of await readdir(dir, { withFileTypes: true })) {
      const full = path.join(dir, e.name)
      if (e.isDirectory()) {
        if (e.name !== "__tests__" && e.name !== "__fixtures__")
          stack.push(full)
      } else if (
        /\.(ts|tsx)$/.test(e.name) &&
        !/\.test\.(ts|tsx)$/.test(e.name)
      ) {
        out.push(full)
      }
    }
  }
  return out.sort()
}

const MAIL_DIR = path.join("src", "lib", "mail")
const rel = (file: string) => file.split(path.sep).join("/")

describe("the checker", () => {
  const planted: [string, string][] = [
    ["fetch with a space", 'const r = await fetch ("https://x.example")'],
    ["a computed property", 'const f = globalThis["fetch"]'],
    ["a computed name built from parts", 'const f = globalThis["fe" + "tch"]'],
    ["a dynamic import", 'const h = await import("https")'],
    ["a require without node:", 'const n = require("net")'],
    ["node:net", 'import net from "node:net"'],
    ["dns", 'import dns from "dns"'],
    ["dns/promises", 'import { lookup } from "node:dns/promises"'],
    ["axios", 'import axios from "axios"'],
    ["undici", 'import "undici"'],
    ["a re-export", 'export * from "node:http"'],
    ["child_process", 'import { exec } from "child_process"'],
    ["a web socket", "const s = new WebSocket(url)"],
    ["XMLHttpRequest", "const x = new XMLHttpRequest()"],
    ["nodemailer", 'import nodemailer from "nodemailer"'],
    ["an smtp package", 'import { SMTPServer } from "smtp-server"'],
    ["a sending service", 'import sg from "@sendgrid/mail"'],
    ["another sending service", 'import m from "mailgun.js"'],
    ["postmark", 'import p from "postmark"'],
    ["imapflow", 'import { ImapFlow } from "imapflow"'],
    ["mailparser", 'import { simpleParser } from "mailparser"'],
    ["the environment", "const k = process . env.KEY"],
    ["the console", "console.log(mail)"],
    ["eval", 'eval("1+1")'],
    ["an indirect eval", '(0, eval)("1+1")'],
    ["Function called without new", 'Function("return this")()'],
    ["getBuiltinModule", 'const n = process.getBuiltinModule("node:net")'],
    ["createRequire", 'const r = createRequire(import.meta.url)("net")'],
    ["an import of a variable", "const m = await import(name)"],
    ["an import of a template with a part", "await import(`node:${n}`)"],
    ["a require of a variable", "const m = require(name)"],
    ["a global indexed by a variable", "const f = global[key]"],
    ["self indexed by built parts", 'const f = self["a" + b]'],
    ["self indexed by a variable", "self[name](url)"],
    ["ky", 'import ky from "ky"'],
    ["ofetch", 'import { ofetch } from "ofetch"'],
    ["superagent", 'import request from "superagent"'],
    ["node-fetch", 'import f from "node-fetch"'],
    ["sendBeacon", "navigator.sendBeacon(u, d)"],
    ["a sendgrid URL", 'const u = "https://api.sendgrid.com/v3/mail/send"'],
    ["an smtp host", 'const h = "smtp.example.com"'],
    ["an imap host", "const h = `imap.example.com`"],
    ["a mailgun host", "const h = 'api.mailgun.net'"],
    ["a postmark host", 'const h = "api.postmarkapp.com"'],
    ["an ses host", 'const h = "email.ses.eu-west-1.amazonaws.com"'],
    ["a re-export of the mailbox reader", 'export * from "./imap"'],
    ["an import of the sync module", 'import { syncMailbox } from "./sync"'],
  ]

  it.each(planted)("flags %s", (_name, source) => {
    expect(violations(source).length, source).toBeGreaterThan(0)
  })

  it("does not flag ordinary code, imports of other files, or comments that say fetch", () => {
    const fine = [
      'import { z } from "zod"',
      'import { x } from "./alias"',
      'import type { MailClass } from "./classify"',
      "// we never fetch anything here\nexport const a = 1",
      "/* fetch(url) in a comment */ export const b = 2",
      'const text = "a string"',
      'const m = await import("zod")',
      'const m = require("zod")',
      "const o = { global: 1, self: 2 }",
      'const k = o["global"]',
      "// createRequire and getBuiltinModule in a comment\nexport const c = 1",
      'const s = "uses messages"',
      'import { effects } from "./effects"',
    ]
    for (const source of fine) expect(violations(source), source).toEqual([])
  })

  it("refuses a sending package even in a file whose allowlist names it by mistake", () => {
    expect(
      violations('import n from "nodemailer"', { allow: ["nodemailer"] }),
    ).toHaveLength(1)
    expect(
      violations('import sg from "@sendgrid/mail"', {
        allow: ["@sendgrid/mail"],
      }),
    ).toHaveLength(1)
  })

  it("allows a host string and the reader module only where the allowlist says so", () => {
    expect(violations('const h = "imap.example.com"').length).toBeGreaterThan(0)
    expect(
      violations(
        'const h = "imap.example.com"',
        ALLOWLIST["src/lib/mail/imap.ts"],
      ),
    ).toEqual([])
    expect(
      violations(
        'import { imapSource } from "./imap"',
        ALLOWLIST["src/lib/mail/sync.ts"],
      ),
    ).toEqual([])
    expect(
      violations(
        'import { imapSource } from "./imap"',
        ALLOWLIST["src/lib/mail/imap.ts"],
      ).length,
    ).toBeGreaterThan(0)
    // A sending host is refused even where hosts are allowed.
    expect(
      violations(
        'const u = "https://api.sendgrid.com"',
        ALLOWLIST["src/lib/mail/imap.ts"],
      ).length,
    ).toBeGreaterThan(0)
  })

  it("lets a file import only what the allowlist names for it", () => {
    const imap =
      'import { ImapFlow } from "imapflow"\nimport { simpleParser } from "mailparser"'
    expect(violations(imap, ALLOWLIST["src/lib/mail/imap.ts"])).toEqual([])
    expect(violations(imap).length).toBe(2)
    // imap.ts may not use any other way to the network or a sending package.
    expect(
      violations(
        'import net from "node:net"',
        ALLOWLIST["src/lib/mail/imap.ts"],
      ),
    ).toHaveLength(1)
    expect(
      violations(
        'import n from "nodemailer"',
        ALLOWLIST["src/lib/mail/imap.ts"],
      ),
    ).toHaveLength(1)
    expect(
      violations("await fetch(u)", ALLOWLIST["src/lib/mail/imap.ts"]),
    ).toHaveLength(1)
    // sync.ts keeps what imap.ts reads: no mailbox, no network.
    expect(
      violations(
        'import { ImapFlow } from "imapflow"',
        ALLOWLIST["src/lib/mail/sync.ts"],
      ),
    ).toHaveLength(1)
  })

  describe("on a file on disk", () => {
    let dir: string
    afterAll(async () => {
      if (dir) await rm(dir, { recursive: true, force: true })
    })

    it("fails a planted violation, and passes a clean file", async () => {
      dir = await mkdtemp(path.join(tmpdir(), "tailr-scope-"))
      const bad = path.join(dir, "planted.ts")
      const good = path.join(dir, "clean.ts")
      await writeFile(
        bad,
        'import { z } from "zod"\nexport const go = () => fetch ("https://x.example")\n',
      )
      await writeFile(
        good,
        'import { z } from "zod"\nexport const a = z.string()\n',
      )
      expect(violations(await readFile(bad, "utf8"))).toEqual(["token: fetch"])
      expect(violations(await readFile(good, "utf8"))).toEqual([])
    })
  })
})

describe("the source tree", () => {
  it("has no mail-sending package imported anywhere, and no mailbox package outside the allowlist", async () => {
    const offenders: string[] = []
    for (const file of await allSource("src")) {
      const name = rel(file)
      const code = stripComments(await readFile(file, "utf8"))
      for (const spec of specifiers(code)) {
        const bare = spec.replace(/^node:/, "")
        if (SENDING.test(bare)) offenders.push(`${name}: ${spec}`)
        if (["imapflow", "mailparser"].includes(bare) && !(name in ALLOWLIST)) {
          offenders.push(`${name}: ${spec}`)
        }
      }
    }
    expect(offenders).toEqual([])
  })

  it("keeps every other mail module pure: no network, no mailbox, no environment, no console", async () => {
    const files = (await allSource(MAIL_DIR)).filter(
      (f) => !(rel(f) in ALLOWLIST),
    )
    expect(files.map(rel)).toEqual(
      expect.arrayContaining([
        "src/lib/mail/alias.ts",
        "src/lib/mail/classify.ts",
        "src/lib/mail/match.ts",
        "src/lib/mail/status.ts",
      ]),
    )
    for (const file of files) {
      expect(violations(await readFile(file, "utf8")), rel(file)).toEqual([])
    }
  })

  it("keeps the allowlisted files narrow, when they exist", async () => {
    for (const [name, rule] of Object.entries(ALLOWLIST)) {
      const source = await readFile(name, "utf8").catch(() => null)
      if (source !== null) expect(violations(source, rule), name).toEqual([])
    }
  })

  it("lets only classify.ts talk to a model, through src/lib/llm, and no pure mail file reach the profile, Gemini or the database", async () => {
    for (const file of (await allSource(MAIL_DIR)).filter(
      (f) => !(rel(f) in ALLOWLIST),
    )) {
      const code = stripComments(await readFile(file, "utf8"))
      const llm = specifiers(code).filter((i) => /llm|anthropic|genai/i.test(i))
      expect(llm, rel(file)).toEqual(
        rel(file).endsWith("classify.ts") ? ["../llm"] : [],
      )
      expect(code, rel(file)).not.toMatch(
        /tailoring|@google\/genai|profile-snapshot|prisma/,
      )
    }
  })

  it("does not list a mail file that is not on the allowlist as one that may reach the network", async () => {
    // The allowlist is exactly the files that may use the database or a mailbox:
    // effects (Task 6), imap and sync (Task 7).
    expect(Object.keys(ALLOWLIST).sort()).toEqual([
      "src/lib/mail/effects.ts",
      "src/lib/mail/imap.ts",
      "src/lib/mail/sync.ts",
    ])
  })
})
