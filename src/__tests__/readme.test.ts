import { readFileSync } from "node:fs"
import { describe, expect, it, vi } from "vitest"
import { formatSummary } from "../lib/jobs/score-runner"

vi.mock("@/lib/prisma", () => ({ prisma: {} }))

// The README is the first-run guide, so it is checked against the files it
// describes: every variable in .env.example, every npm script and every page
// has to be mentioned, and the first-run steps have to be in the right order.
const readme = readFileSync("README.md", "utf8")
const envKeys = readFileSync(".env.example", "utf8")
  .split("\n")
  .map((line) => line.match(/^(?:# )?([A-Z0-9_]+)=/)?.[1])
  .filter((k): k is string => !!k)
const scripts = Object.keys(
  JSON.parse(readFileSync("package.json", "utf8")).scripts as Record<
    string,
    string
  >,
)

// The "## First run" section only
const firstRun = (() => {
  const start = readme.indexOf("## First run")
  const next = readme.indexOf("\n## ", start + 1)
  return readme.slice(start, next === -1 ? undefined : next)
})()

const inOrder = (text: string, markers: string[]) => {
  let at = -1
  for (const marker of markers) {
    const found = text.indexOf(marker, at + 1)
    if (found === -1) return `"${marker}" is missing or out of order`
    at = found
  }
  return null
}

describe("README: profile slice", () => {
  it("has a First run section with the steps in order", () => {
    expect(firstRun.length).toBeGreaterThan(200)
    expect(
      inOrder(firstRun, [
        "ANTHROPIC_API_KEY",
        "LinkedIn data export",
        "ingest.config.json",
        "docker compose up",
        "db:migrate",
        "/import",
        "gen:candidates",
        "/candidates",
        "/cv-variants",
      ]),
    ).toBeNull()
  })

  it("names the variables of the profile slice", () => {
    for (const key of [
      "DATABASE_URL",
      "GEMINI_API_KEY",
      "GITHUB_TOKEN",
      "ANTHROPIC_API_KEY",
      "SHORTCUT_API_TOKEN",
      "GITHUB_TOKEN_PERSONAL",
    ]) {
      expect(envKeys).toContain(key)
      expect(readme).toContain(key)
    }
  })

  it("explains the client-name forms and the trailing star", () => {
    for (const text of [
      "hyphen",
      "underscore",
      "camelCase",
      "Acme*",
      "4 letters or fewer",
    ]) {
      expect(readme).toContain(text)
    }
  })

  it("says Postgres is bound to localhost and the scraper service is opt-in", () => {
    expect(firstRun).toContain("127.0.0.1")
    expect(readme).toMatch(/opt-in/)
  })

  it("documents the pages of the profile slice", () => {
    for (const page of [
      "/profile",
      "/generate",
      "/import",
      "/candidates",
      "/cv-variants",
    ]) {
      expect(readme).toContain(`\`${page}\``)
    }
  })

  it("documents the fail-closed sanitizer and what leaves the machine", () => {
    expect(readme).toMatch(/fail-closed/i)
    expect(readme).toContain("Anthropic")
    expect(readme).toContain("Gemini")
  })

  it("documents the end-to-end check, including what it cannot check", () => {
    expect(readme).toContain("scripts/e2e-check.ts")
    expect(readme).toContain("What it cannot check")
  })

  it("mentions the scripts of the profile slice and the setup scripts", () => {
    for (const script of [
      "gen:candidates",
      "db:migrate",
      "db:generate",
      "db:seed",
      "db:reset",
      "dev",
      "build",
      "start",
    ]) {
      expect(scripts).toContain(script)
      expect(readme).toContain(script)
    }
  })

  it("points at files that exist", () => {
    for (const file of [
      "scripts/e2e-check.ts",
      "ingest.config.example.json",
      ".env.example",
    ]) {
      expect(() => readFileSync(file)).not.toThrow()
      expect(readme).toContain(file.replace("scripts/", "scripts/"))
    }
  })
})

describe("README: search and shortlist", () => {
  it("continues the first-run steps in order up to /jobs", () => {
    expect(
      inOrder(firstRun, [
        "/cv-variants",
        "/search-profiles",
        "Italy",
        "readiness checklist",
        "portals:seed",
        "jobs:discover",
        "jobs:score",
        "/jobs",
      ]),
    ).toBeNull()
  })

  it("says the scraper boards are off by default and spacing is in the sidecar", () => {
    expect(readme).toContain("JOBSPY_SITES")
    expect(readme).toMatch(
      /LinkedIn and Glassdoor discovery are off by default/,
    )
    expect(readme).toMatch(/spacing is enforced in the sidecar/)
  })

  it("requires the undici lookup filter before a cloud host", () => {
    expect(readme).toMatch(/undici lookup filter/)
    expect(readme).toMatch(/cloud host/)
    expect(readme).toMatch(/DNS rebinding/)
  })

  it("says scoring is frozen and the model never sees the profile", () => {
    expect(readme).toMatch(/Scoring is frozen/)
    expect(readme).toMatch(/model never sees the profile/)
  })

  // The counter names and the printed labels come from the code, not from this
  // test, so a renamed or added counter fails here until the README follows.
  const summaryKeys = [
    ...(readFileSync("src/lib/jobs/score-runner.ts", "utf8")
      .match(/export type ScoreRunSummary = \{([\s\S]*?)\n\}/)?.[1]
      .matchAll(/^ {2}(\w+):/gm) ?? []),
  ].map((m) => m[1])
  const section = (() => {
    const start = readme.indexOf("## Reading the scoring summary")
    const next = readme.indexOf("\n## ", start + 1)
    return readme.slice(start, next === -1 ? undefined : next)
  })()

  it("reads the counter names from ScoreRunSummary", () => {
    expect(summaryKeys).toContain("partialRequirements")
    expect(summaryKeys.length).toBeGreaterThanOrEqual(10)
  })

  it("describes every ScoreRunSummary field in the counter table", () => {
    for (const key of summaryKeys) expect(section).toContain(`\`${key}\``)
  })

  it("lists every line the script prints, as printed", () => {
    const zero = Object.fromEntries(summaryKeys.map((k) => [k, 0]))
    const lines = formatSummary({ ...zero, errors: [] } as never)
    expect(lines.length).toBeGreaterThanOrEqual(9)
    for (const line of lines) {
      const label = line.match(/^(.*?): \d+/)?.[1]
      expect(label, line).toBeTruthy()
      expect(section).toContain(label as string)
    }
  })

  it("keeps the calibration procedure", () => {
    expect(readme).toMatch(/at least 20 real scored postings/)
    expect(readme).toContain("kind")
    expect(readme).toContain("core")
  })

  it("says the scoring key is needed and the sidecar step is in the first run", () => {
    expect(readme).toMatch(
      /`ANTHROPIC_API_KEY` \| candidate drafting[^|]*\*\*and\*\* job scoring/,
    )
    expect(firstRun).toContain("--profile jobspy up")
    expect(readme).toMatch(/error line starting `jobspy:`/)
    expect(readme).not.toMatch(/below 2\.9/)
  })

  it("documents the job scripts and the sidecar command", () => {
    for (const script of ["jobs:discover", "jobs:score", "portals:seed"]) {
      expect(scripts).toContain(script)
      expect(readme).toContain(script)
    }
    expect(readme).toContain("--profile jobspy")
    expect(readme).toContain("JOBSPY_URL")
  })

  it("says what the end-to-end check cannot automate", () => {
    expect(readme).toMatch(/real job sources/i)
    expect(readme).toMatch(/background-run buttons/i)
    expect(readme).toMatch(/not covered by an automated browser test/)
  })
})

describe("README environment variables", () => {
  // The first column of the "Environment variables" table.
  const named = (() => {
    const start = readme.indexOf("## Environment variables")
    const next = readme.indexOf("\n## ", start + 1)
    const table = readme.slice(start, next === -1 ? undefined : next)
    return [...table.matchAll(/^\|([^|]+)\|/gm)].flatMap((m) =>
      [...m[1].matchAll(/`([A-Z][A-Z0-9_]+)`/g)].map((x) => x[1]),
    )
  })()

  it("finds the variables the README names", () => {
    expect(named).toContain("DATABASE_URL")
    expect(named).toContain("JOBSPY_SITES")
  })

  it("has every one of them in .env.example", () => {
    const missing = named.filter((name) => !envKeys.includes(name))
    expect(missing).toEqual([])
  })
})

describe(".env.example secrets", () => {
  const lines = readFileSync(".env.example", "utf8").split("\n")
  const secretLines = lines.filter((l) =>
    /^[A-Z0-9_]*(KEY|TOKEN|PASSWORD|SECRET)[A-Z0-9_]*=/.test(l),
  )

  it("finds the secret placeholders", () => {
    expect(secretLines.length).toBeGreaterThanOrEqual(6)
  })

  it("leaves every secret placeholder empty, never a dummy value", () => {
    for (const line of secretLines) {
      expect(line.replace(/^[^=]*=/, "").replace(/^"|"$/g, ""), line).toBe("")
    }
  })
})

describe("README: what /jobs shows of the scoring summary", () => {
  it("says /jobs omits the languagesMissing line and the script prints all of them", () => {
    expect(readme).toMatch(/`\/jobs` shows 8 of the 9 lines/)
    expect(readme).toMatch(/no `languagesMissing` line/)
    expect(readme).toMatch(/script prints all of them/)
  })
})

describe("README: Node and the PDF renderer", () => {
  it("names the Node version, and package.json and .nvmrc agree", () => {
    expect(readme).toContain("Node 22.3 or newer")
    const pkg = JSON.parse(readFileSync("package.json", "utf8"))
    expect(pkg.engines.node).toBe(">=22.3")
    expect(readFileSync(".nvmrc", "utf8").trim()).toBe("22")
    expect(readme).toContain(".nvmrc")
    // npm refuses an install on a Node that package.json does not allow.
    expect(readFileSync(".npmrc", "utf8")).toMatch(/^engine-strict=true$/m)
  })

  it("says to start from the repository root and what a standalone build needs", () => {
    expect(readme).toMatch(/Start Tailr from the repository root/)
    expect(readme).toContain("node_modules/react-dom")
    expect(readme).toContain("The CV PDF could not be rendered")
  })
})
