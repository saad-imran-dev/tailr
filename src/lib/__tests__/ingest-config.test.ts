import { mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { describe, expect, it } from "vitest"
import { loadIngestConfig } from "../ingest-config"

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
