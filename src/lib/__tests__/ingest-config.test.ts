import { mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { describe, expect, it } from "vitest"
import {
  MISSING_BLOCKLIST_MESSAGE,
  MISSING_CONFIG_MESSAGE,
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
