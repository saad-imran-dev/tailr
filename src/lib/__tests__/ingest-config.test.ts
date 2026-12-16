import { mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { describe, expect, it } from "vitest"
import {
  LEADING_STAR_MESSAGE,
  MISSING_BLOCKLIST_MESSAGE,
  MISSING_CONFIG_MESSAGE,
  UNUSABLE_NAME_MESSAGE,
  loadIngestConfig,
  requireIngestConfig,
} from "../ingest-config"

const DEFAULT_ACCOUNTS = [
  { login: "muhammad-saad-imran", tokenEnv: "GITHUB_TOKEN" },
  { login: "saad-imran-dev", tokenEnv: "GITHUB_TOKEN_PERSONAL" },
]

function writeConfig(contents: string): string {
  const path = join(
    mkdtempSync(join(tmpdir(), "ingest-")),
    "ingest.config.json",
  )
  writeFileSync(path, contents)
  return path
}

describe("loadIngestConfig", () => {
  it("returns the defaults for a missing file", () => {
    expect(loadIngestConfig("/nonexistent/ingest.config.json")).toEqual({
      blockedClientNames: [],
      orgCompanies: {},
      currentCompany: null,
      githubAccounts: DEFAULT_ACCOUNTS,
    })
  })

  it("overrides only the keys the file contains", () => {
    const path = writeConfig(
      JSON.stringify({ blockedClientNames: ["Acme Corp"] }),
    )
    expect(loadIngestConfig(path)).toEqual({
      blockedClientNames: ["Acme Corp"],
      orgCompanies: {},
      currentCompany: null,
      githubAccounts: DEFAULT_ACCOUNTS,
    })
  })

  it("reads every key", () => {
    const path = writeConfig(
      JSON.stringify({
        blockedClientNames: ["A"],
        orgCompanies: { "my-org": "My Company" },
        currentCompany: "My Company",
        githubAccounts: [{ login: "me", tokenEnv: null }],
      }),
    )
    expect(loadIngestConfig(path)).toEqual({
      blockedClientNames: ["A"],
      orgCompanies: { "my-org": "My Company" },
      currentCompany: "My Company",
      githubAccounts: [{ login: "me", tokenEnv: null }],
    })
  })

  it("returns fresh defaults each call", () => {
    const a = loadIngestConfig("/nonexistent/x.json")
    a.blockedClientNames.push("leak")
    expect(loadIngestConfig("/nonexistent/x.json").blockedClientNames).toEqual(
      [],
    )
  })

  it("throws on invalid JSON instead of silently using defaults", () => {
    expect(() => loadIngestConfig(writeConfig("{ nope"))).toThrow(/ingest/i)
  })

  it("throws on a misspelled key so a block list is never silently dropped", () => {
    expect(() =>
      loadIngestConfig(writeConfig(JSON.stringify({ blockedClients: ["A"] }))),
    ).toThrow(/ingest/i)
  })

  it("throws on a wrongly typed value", () => {
    expect(() =>
      loadIngestConfig(
        writeConfig(JSON.stringify({ blockedClientNames: "Acme" })),
      ),
    ).toThrow(/ingest/i)
  })
})

describe("requireIngestConfig", () => {
  it("throws a fixed message when the file is missing", () => {
    const path = "/nonexistent/ingest.config.json"
    expect(() => requireIngestConfig(path)).toThrow(
      "ingest.config.json not found: copy ingest.config.example.json and list your client names; refusing to send employer text with an empty blocklist",
    )
    // The message never echoes the path that was tried.
    try {
      requireIngestConfig(path)
    } catch (err) {
      expect((err as Error).message).toBe(MISSING_CONFIG_MESSAGE)
      expect((err as Error).message).not.toContain("nonexistent")
    }
  })

  it("accepts an explicit empty blockedClientNames list", () => {
    const path = writeConfig(JSON.stringify({ blockedClientNames: [] }))
    expect(requireIngestConfig(path)).toEqual({
      blockedClientNames: [],
      orgCompanies: {},
      currentCompany: null,
      githubAccounts: DEFAULT_ACCOUNTS,
    })
  })

  it("returns a populated file with the other keys defaulted", () => {
    const path = writeConfig(
      JSON.stringify({
        blockedClientNames: ["Acme Corp"],
        currentCompany: "Me Ltd",
      }),
    )
    expect(requireIngestConfig(path)).toEqual({
      blockedClientNames: ["Acme Corp"],
      orgCompanies: {},
      currentCompany: "Me Ltd",
      githubAccounts: DEFAULT_ACCOUNTS,
    })
  })

  it("refuses a file that does not mention blockedClientNames at all", () => {
    for (const body of [{}, { currentCompany: "Me Ltd" }]) {
      const path = writeConfig(JSON.stringify(body))
      expect(() => requireIngestConfig(path)).toThrow(MISSING_BLOCKLIST_MESSAGE)
    }
    expect(MISSING_BLOCKLIST_MESSAGE).not.toContain("tmp")
  })

  it("still throws on invalid JSON, unknown keys and wrong types", () => {
    expect(() => requireIngestConfig(writeConfig("{ nope"))).toThrow(
      /Invalid ingest config/,
    )
    expect(() =>
      requireIngestConfig(
        writeConfig(JSON.stringify({ blockedClients: ["A"] })),
      ),
    ).toThrow(/Invalid ingest config/)
    expect(() =>
      requireIngestConfig(
        writeConfig(JSON.stringify({ blockedClientNames: "Acme" })),
      ),
    ).toThrow(/Invalid ingest config/)
  })

  it("leaves loadIngestConfig's defaults for a missing file unchanged", () => {
    expect(
      loadIngestConfig("/nonexistent/ingest.config.json").blockedClientNames,
    ).toEqual([])
    expect(() =>
      loadIngestConfig(writeConfig(JSON.stringify({}))),
    ).not.toThrow()
  })
})

describe("requireIngestConfig: unusable blocklist entries", () => {
  it.each([[""], ["   "], ["*"], [" * "], ["**"], ["()"], ["\n"], ["-_-"]])(
    "rejects a list holding %j with a fixed message",
    (entry) => {
      const path = writeConfig(JSON.stringify({ blockedClientNames: [entry] }))
      expect(() => requireIngestConfig(path)).toThrow(UNUSABLE_NAME_MESSAGE)
    },
  )

  it("rejects one bad entry among good ones, without echoing any entry", () => {
    const path = writeConfig(
      JSON.stringify({ blockedClientNames: ["Acme Corp", "", "Globex"] }),
    )
    const err = (() => {
      try {
        requireIngestConfig(path)
      } catch (e) {
        return e as Error
      }
    })()
    expect(err?.message).toBe(UNUSABLE_NAME_MESSAGE)
    expect(err?.message).not.toContain("Acme")
    expect(err?.message).not.toContain("Globex")
  })

  it("accepts names with letters or digits, including the * marker and accents", () => {
    const path = writeConfig(
      JSON.stringify({
        blockedClientNames: [
          "Acme*",
          "AT&T",
          "3M",
          "Zürich",
          "東京海上",
          "Acme Corp",
        ],
      }),
    )
    expect(requireIngestConfig(path).blockedClientNames).toEqual([
      "Acme*",
      "AT&T",
      "3M",
      "Zürich",
      "東京海上",
      "Acme Corp",
    ])
  })

  it("still accepts an explicit empty list", () => {
    const path = writeConfig(JSON.stringify({ blockedClientNames: [] }))
    expect(requireIngestConfig(path).blockedClientNames).toEqual([])
  })

  it("does not apply to loadIngestConfig, which keeps its behaviour for other callers", () => {
    const path = writeConfig(JSON.stringify({ blockedClientNames: ["", "*"] }))
    expect(loadIngestConfig(path).blockedClientNames).toEqual(["", "*"])
  })
})

describe("the _note comment key", () => {
  it("is accepted as a string or a list of strings and left out of the result", () => {
    for (const note of ["a note", ["line one", "line two"]]) {
      const path = writeConfig(
        JSON.stringify({ _note: note, blockedClientNames: ["Acme"] }),
      )
      for (const config of [
        loadIngestConfig(path),
        requireIngestConfig(path),
      ]) {
        expect(config.blockedClientNames).toEqual(["Acme"])
        expect(config).not.toHaveProperty("_note")
      }
    }
  })

  it("must be text; other unknown keys are still rejected, with or without an underscore", () => {
    expect(() =>
      loadIngestConfig(writeConfig(JSON.stringify({ _note: 5 }))),
    ).toThrow(/Invalid ingest config/)
    expect(() =>
      loadIngestConfig(writeConfig(JSON.stringify({ _other: "x" }))),
    ).toThrow(/Invalid ingest config/)
    expect(() =>
      loadIngestConfig(writeConfig(JSON.stringify({ blockedClients: ["A"] }))),
    ).toThrow(/Invalid ingest config/)
  })
})

describe("ingest.config.example.json", () => {
  const example = resolve(__dirname, "../../../ingest.config.example.json")

  it("is a valid config that requireIngestConfig accepts", () => {
    const config = requireIngestConfig(example)
    expect(config.blockedClientNames.length).toBeGreaterThan(0)
    expect(config).not.toHaveProperty("_note")
  })

  it("shows the * marker and explains it", () => {
    expect(requireIngestConfig(example).blockedClientNames).toContain("Acme*")
    const raw = JSON.parse(readFileSync(example, "utf8"))
    expect(JSON.stringify(raw._note)).toMatch(/trailing \*/)
  })
})

describe("requireIngestConfig: a leading * is a mistyped marker", () => {
  it.each([["*Acme"], [" *Acme"], ["*Acme*"], ["\t*Acme Corp"], ["**Acme"]])(
    "rejects %j with a fixed message",
    (name) => {
      const path = writeConfig(
        JSON.stringify({ blockedClientNames: ["Globex", name] }),
      )
      expect(() => requireIngestConfig(path)).toThrow(LEADING_STAR_MESSAGE)
    },
  )

  it("does not echo the name, and says to write the star at the end", () => {
    const path = writeConfig(
      JSON.stringify({ blockedClientNames: ["*SecretClient"] }),
    )
    const err = (() => {
      try {
        requireIngestConfig(path)
      } catch (e) {
        return e as Error
      }
    })()
    expect(err?.message).toBe(LEADING_STAR_MESSAGE)
    expect(err?.message).not.toContain("SecretClient")
    expect(LEADING_STAR_MESSAGE).toMatch(
      /trailing \*|write the star at the end/,
    )
  })

  it("a name that is only stars still gets the unusable-name message", () => {
    for (const name of ["*", "**", " * "]) {
      const path = writeConfig(JSON.stringify({ blockedClientNames: [name] }))
      expect(() => requireIngestConfig(path)).toThrow(UNUSABLE_NAME_MESSAGE)
    }
  })

  it("accepts a trailing star, a star inside a name and no star at all", () => {
    const path = writeConfig(
      JSON.stringify({
        blockedClientNames: ["Acme*", "Ac*me", "Globex", "Acme *"],
      }),
    )
    expect(requireIngestConfig(path).blockedClientNames).toEqual([
      "Acme*",
      "Ac*me",
      "Globex",
      "Acme *",
    ])
  })

  it("is only checked by requireIngestConfig", () => {
    const path = writeConfig(JSON.stringify({ blockedClientNames: ["*Acme"] }))
    expect(loadIngestConfig(path).blockedClientNames).toEqual(["*Acme"])
  })
})
