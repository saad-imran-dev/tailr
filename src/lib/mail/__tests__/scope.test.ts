import { readFileSync, readdirSync } from "node:fs"
import path from "node:path"
import { describe, expect, it } from "vitest"

// This part of the mail code only reads text it is given: it opens no
// connection, reads no mailbox and sends nothing. Mail text leaves the machine
// only through src/lib/llm, from classify.ts.
const dir = path.join("src", "lib", "mail")
const files = readdirSync(dir).filter((f) => f.endsWith(".ts"))
const source = (file: string) => readFileSync(path.join(dir, file), "utf8")

describe("the mail modules", () => {
  it("exist", () => {
    expect(files.sort()).toEqual([
      "alias.ts",
      "classify.ts",
      "match.ts",
      "status.ts",
    ])
  })

  it.each(files)("%s has no network, mailbox or sending code", (file) => {
    const text = source(file)
    for (const forbidden of [
      "fetch(",
      "imapflow",
      "mailparser",
      "nodemailer",
      "smtp",
      "node:net",
      "node:http",
      "node:tls",
      "child_process",
      "XMLHttpRequest",
      "WebSocket",
      "process.env",
      "console.",
    ]) {
      expect(text, forbidden).not.toContain(forbidden)
    }
  })

  it("only classify.ts talks to a model, through src/lib/llm", () => {
    for (const file of files) {
      const imports = [...source(file).matchAll(/from "([^"]+)"/g)].map(
        (m) => m[1],
      )
      const llm = imports.filter((i) => /llm|anthropic|genai/i.test(i))
      expect(llm, file).toEqual(file === "classify.ts" ? ["../llm"] : [])
    }
  })

  it("never uses the Gemini path or the profile", () => {
    for (const file of files) {
      const text = source(file)
      expect(text).not.toMatch(
        /tailoring|@google\/genai|profile-snapshot|prisma/,
      )
    }
  })
})
