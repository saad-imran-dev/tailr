import { existsSync, readFileSync } from "node:fs"
import { describe, expect, it, vi } from "vitest"
import { MIN_APPLICATIONS, RECENT_APPLICATION_DAYS } from "../lib/insights"
import { formatSummary } from "../lib/jobs/score-runner"
import { SNIPPET_CHARS } from "../lib/mail/effects"
import { IMAP_LIMITS } from "../lib/mail/imap"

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

// ----------------------------------------------------------- mail tracking

const mailSection = (() => {
  const start = readme.indexOf("## Mail tracking")
  const next = readme.indexOf("\n## ", start + 1)
  return readme.slice(start, next === -1 ? undefined : next)
})()
const code = [
  "src/lib/mail/imap.ts",
  "src/lib/mail/sync.ts",
  "scripts/mail-sync.ts",
  "src/app/api/mail/sync/route.ts",
]
  .map((f) => readFileSync(f, "utf8"))
  .join("\n")
const pkg = JSON.parse(readFileSync("package.json", "utf8")) as {
  scripts: Record<string, string>
}

describe("README: mail tracking", () => {
  it("every IMAP_* variable and APPLICATION_MAILBOX the README names is in .env.example and used by the code", () => {
    const named = [
      ...new Set(
        readme.match(/\b(?:IMAP_[A-Z_]+|APPLICATION_MAILBOX)\b/g) ?? [],
      ),
    ]
    expect(named.length).toBeGreaterThan(4)
    for (const name of named) {
      // A name the README mentions only as something that does NOT exist would
      // fail here: every one is a real setting.
      expect(envKeys, `${name} in .env.example`).toContain(name)
      expect(code, `${name} in the code`).toContain(name)
    }
  })

  it("every IMAP_* variable and APPLICATION_MAILBOX in .env.example is explained in the README", () => {
    for (const key of envKeys.filter((k) =>
      /^(IMAP_|APPLICATION_MAILBOX)/.test(k),
    )) {
      expect(readme, key).toContain(key)
    }
  })

  it("the First run has a mailbox step, after the job steps, that says how to run mail:sync once by hand", () => {
    expect(
      inOrder(firstRun, [
        "npm run jobs:score",
        "APPLICATION_MAILBOX",
        "IMAP_PASSWORD",
        "npm run mail:sync",
      ]),
    ).toBeNull()
    expect(firstRun).toMatch(/app password/i)
    expect(firstRun).toMatch(/stored|counts|read/i)
  })

  it("the database steps say to generate the client after a schema change and to deploy migrations", () => {
    expect(readme).toContain("npm run db:generate")
    expect(readme).toContain("npx prisma migrate deploy")
    expect(readme).toMatch(/schema change/i)
  })

  it("the package.json scripts the mail section names exist; there is no postinstall (it breaks production and offline installs), and the README keeps the db:generate step", () => {
    expect(pkg.scripts["mail:sync"]).toContain("scripts/mail-sync.ts")
    expect(pkg.scripts.postinstall).toBeUndefined()
    expect(readme).toContain("npm run db:generate")
    expect(readme).not.toMatch(/also runs after `npm install`/)
  })

  it("Tailr listens on 127.0.0.1 only, the scripts say so, and the README says why and what an exposed host needs", () => {
    expect(pkg.scripts.dev).toContain("-H 127.0.0.1")
    expect(pkg.scripts.start).toContain("-H 127.0.0.1")
    expect(readme).toMatch(/listens on `?127\.0\.0\.1`? only/i)
    expect(readme).toMatch(/Wi-Fi/)
    expect(readme).toMatch(/authentication/i)
  })

  it("does not claim that nothing can switch certificate checks off, and says what is verified", () => {
    expect(readme).not.toMatch(/no setting to turn that off/i)
    expect(mailSection).toMatch(/rejectUnauthorized|certificate/i)
    expect(mailSection).toMatch(/NODE_TLS_REJECT_UNAUTHORIZED/)
  })

  it("says a STARTTLS-only server (port 143) is not supported", () => {
    expect(mailSection).toMatch(/STARTTLS/)
    expect(mailSection).toMatch(/143/)
    expect(mailSection).toMatch(/not supported/i)
  })

  it("says to use a dedicated mailbox and what is read and stored", () => {
    expect(mailSection).toMatch(/dedicated mailbox/i)
    expect(mailSection).toMatch(/Gmail filter|alias/i)
    expect(mailSection).toMatch(/300 characters/)
    expect(mailSection).toMatch(/model/i)
  })

  it("lists the folder names that are accepted and says localised ones are not", () => {
    for (const name of [
      "INBOX",
      "Spam",
      "Junk",
      "Junk Email",
      "Bulk",
      "[Gmail]/Spam",
    ]) {
      expect(mailSection).toContain(name)
    }
    expect(mailSection).toMatch(/Posta indesiderata/)
    expect(mailSection).toMatch(/refused/i)
  })

  it("does not point to a file that is not in the repository", () => {
    expect(readme).not.toMatch(/ledger/i)
  })

  it("says what the first run reads and that a large message is read as far as the limit", () => {
    expect(mailSection).toMatch(/newest 25|25 newest|first (?:run|read)/i)
    expect(mailSection).toMatch(/1 MB/)
    expect(mailSection).not.toMatch(/over 1 MB (?:are|is) skipped/i)
  })

  it("the e2e section says the server step needs a build", () => {
    expect(readme).toMatch(/npm run check:build/)
    expect(readme).toMatch(/next start/)
  })
})

describe("README: mailbox advice (R-C9) and what is read", () => {
  it("says to use a SEPARATE account for applications, and that label filters do not work", () => {
    expect(mailSection).toMatch(/separate (?:Gmail )?account/i)
    expect(mailSection).toMatch(/label/i)
    expect(mailSection).toMatch(/do(?:es)? not work|cannot work|will not work/i)
    expect(mailSection).toMatch(/saad\.jobs|you\.jobs|\+<id>@/)
  })

  it("says what Gmail needs: 2-Step Verification, IMAP on, an app password", () => {
    expect(mailSection).toMatch(/2-Step Verification/)
    expect(mailSection).toMatch(
      /IMAP (?:must be|is) (?:turned )?on|enable IMAP|IMAP enabled/i,
    )
    expect(mailSection).toMatch(/app password/i)
  })

  it("says exactly what is read, what reaches the model, and what is stored", () => {
    expect(mailSection).toMatch(/every message in/i)
    expect(mailSection).toMatch(/company name/i)
    expect(mailSection).toMatch(/phrase rule/i)
    expect(mailSection).toMatch(
      /only[^.]*(?:sender, subject|subject, sender) and (?:the )?first 300 characters/i,
    )
    expect(mailSection).not.toMatch(
      /it is not sent to the model and it is not stored otherwise/i,
    )
    expect(mailSection).toMatch(
      /never (?:read by )?(?:sent to )?the model|not sent to the model/i,
    )
  })

  it("says the first read starts with the newest messages, an ATS acknowledgement is a suggestion, and a run that did not finish exits 0", () => {
    expect(mailSection).toMatch(/newest 25/)
    expect(mailSection).toMatch(/acknowledgement[^.]*suggest/i)
    expect(mailSection).toMatch(/\(not finished\)/)
    expect(mailSection).toMatch(/exits? (?:with )?(?:code )?0|exit code 0/i)
  })

  it("says the real-server e2e step needs a current build, and the script says so too", () => {
    expect(readme).toMatch(/npm run build/)
    expect(readme).toMatch(/older than/i)
    const script = readFileSync("scripts/e2e-check.ts", "utf8")
    expect(script).toMatch(/older than/)
    expect(script).toMatch(/npm run build/)
  })
})

// ----------------------------------------------------- the whole system (Task 9)

const section = (title: string) => {
  const start = readme.indexOf(`## ${title}`)
  if (start === -1) return ""
  const next = readme.indexOf("\n## ", start + 1)
  return readme.slice(start, next === -1 ? undefined : next)
}

describe("README: the whole system as it is", () => {
  it("lists every page the app has, and every page it lists exists", () => {
    const listed = [
      ...readme.matchAll(/^\| `(\/[a-z-]*(?:\/\[id\])?)` \|/gm),
    ].map((m) => m[1])
    for (const page of [
      "/profile",
      "/generate",
      "/import",
      "/candidates",
      "/cv-variants",
      "/search-profiles",
      "/jobs",
      "/applications",
      "/applications/[id]",
      "/inbox",
      "/insights",
    ]) {
      expect(listed, page).toContain(page)
    }
    for (const page of listed) {
      expect(
        existsSync(`src/app${page}/page.tsx`),
        `src/app${page}/page.tsx`,
      ).toBe(true)
    }
  })

  it("every npm script the README names exists in package.json", () => {
    const named = [
      ...new Set([...readme.matchAll(/`npm run ([a-z:]+)/g)].map((m) => m[1])),
    ]
    expect(named.length).toBeGreaterThan(8)
    for (const name of named)
      expect(pkg.scripts[name], `npm run ${name}`).toBeDefined()
  })

  it("says what runs, what is manual and what is never done", () => {
    const s = section("What runs, what is manual, what is never done")
    expect(s.length).toBeGreaterThan(300)
    expect(s).toMatch(
      /sends no email or application|sends nothing|never sends/i,
    )
    expect(s).toMatch(/read-only/i)
    expect(s).toMatch(/Easy Apply/)
    expect(s).toMatch(/Part 2/)
    expect(s).toMatch(/not built/i)
    expect(s).toMatch(/by hand/i)
    expect(s).toMatch(
      /no scheduler|nothing is scheduled|nothing runs by itself/i,
    )
  })

  it("the first real run has a checklist for packets and mail", () => {
    const s = section("First real run: packets and mail")
    expect(s.length).toBeGreaterThan(300)
    expect(
      inOrder(s, [
        "Prepare packet",
        "alias",
        "Mark applied",
        "mail:sync",
        "/inbox",
        "/insights",
      ]),
    ).toBeNull()
    expect(s).toMatch(/read every packet/i)
    expect(s).toMatch(/placeholder/i)
  })

  it("states the limits plainly", () => {
    const s = section("Limits")
    expect(s).toMatch(/grounding check is a filter/i)
    expect(s).toMatch(/you read every packet/i)
    expect(s).toMatch(/heuristics/i)
    expect(s).toMatch(/newest/i)
    expect(s).toMatch(/not enough data|fewer than 20/i)
  })

  it("explains the insights and their rules", () => {
    const s = section("Insights")
    for (const word of [
      "CV variant",
      "search profile",
      "source",
      "ATS",
      "tier",
      "country",
      "job type",
    ]) {
      expect(s, word).toContain(word)
    }
    expect(s).toMatch(/fewer than 20/)
    expect(s).toMatch(/first reply/i)
    expect(s).toMatch(/accepted/i)
    expect(s).toMatch(/of \d+|counts? (?:and|with) (?:what|the denominator)/i)
  })

  it("the developer checks name the build, the e2e check and the generated client", () => {
    const s = section("Developer checks")
    expect(s).toMatch(/npm run check:build/)
    expect(s).toMatch(/npm run build/)
    expect(s).toMatch(/e2e-check/)
    expect(s).toMatch(/npm run db:generate/)
    expect(s).toMatch(/npx tsc --noEmit/)
    expect(s).toMatch(/npx vitest run/)
  })

  it("does not still say the inbox or insights are unbuilt", () => {
    expect(readme).not.toMatch(/Insights are not built yet/)
    expect(readme).not.toMatch(/not built yet.*inbox/i)
  })
})

describe("README: the numbers are the code's numbers", () => {
  const constant = (file: string, name: string): number => {
    const m = readFileSync(file, "utf8").match(
      new RegExp(`${name}\\s*(?::[^=]+)?=\\s*([0-9_]+)`),
    )
    if (!m) throw new Error(`${name} not found in ${file}`)
    return Number(m[1].replace(/_/g, ""))
  }

  it("says the group size, the days, the batch sizes, the snippet, the message size and the inbox and insights limits the code uses", () => {
    expect(readme).toContain(`fewer than ${MIN_APPLICATIONS} applications`)
    expect(readme).toContain(`last ${RECENT_APPLICATION_DAYS} days`)
    expect(readme).toContain(`newest ${IMAP_LIMITS.firstBatch} messages`)
    expect(readme).toContain(`newest ${IMAP_LIMITS.maxMessages}`)
    expect(readme).toContain(`first ${SNIPPET_CHARS} characters`)
    expect(IMAP_LIMITS.maxMessageBytes).toBe(1_000_000)
    expect(readme).toContain("over 1 MB")
    const inbox = constant("src/app/api/inbox/route.ts", "MAX_EVENTS")
    expect(readme).toContain(`newest ${inbox} events`)
    const cap = constant("src/app/api/insights/route.ts", "MAX_APPLICATIONS")
    expect(readme).toContain(`At most ${cap.toLocaleString("en-US")} packets`)
  })

  it("the no_response rule is the 30 days the code uses", () => {
    const days = constant("src/lib/mail/effects.ts", "days")
    expect(days).toBe(30)
    expect(readme).toContain(`${days}-day rule`)
    expect(readme).toContain(`no reply after ${days} days`)
  })

  it("the claims the review found false are gone, and the true ones are said", () => {
    expect(readme).not.toContain("is never sent to Gemini")
    expect(readme).not.toContain("no message to anyone")
    expect(readme).not.toContain("PDF export uses the browser print dialog.")
    expect(readme).toContain("never reach Gemini")
    expect(readme).toContain("editing inside Tailr is planned")
    expect(readme).toContain("headless Chromium")
    expect(readme).toContain("The CV PDF could not be rendered")
    expect(readme).toContain("Render the PDF again")
    expect(readme).toContain("Indeed Apply")
    expect(readme).toContain("a status you correct stops counting")
  })
})

describe("README: the localhost protection", () => {
  it("names the hosts the middleware allows, the setting that adds one, and what it does not protect against", () => {
    const guard = readFileSync("src/lib/request-guard.ts", "utf8")
    const hosts = guard.match(/LOCAL_HOSTS = (.*)/)?.[1] ?? ""
    for (const name of ["localhost", "127.0.0.1", "[::1]"]) {
      expect(hosts).toContain(name)
      expect(readme).toContain(`\`${name}\``)
    }
    expect(readme).toContain("TAILR_ALLOWED_HOSTS")
    expect(envKeys).toContain("TAILR_ALLOWED_HOSTS")
    expect(readme).toContain("DNS rebinding")
    expect(readme).toContain("does not protect against software running as you")
    expect(readFileSync("src/lib/guard-request.ts", "utf8")).toContain(
      "TAILR_ALLOWED_HOSTS",
    )
  })

  it("the corrections are described as the code does them", () => {
    expect(readme).toContain("cannot be reverted automatically")
    expect(readme).toContain(
      "went no_response without a reply still counts as not replied",
    )
    expect(readme).toContain("the second stop skips that message")
  })
})

describe("README: the routes guard themselves and Next is patched", () => {
  it("says so, and the pinned Next version is the one the README names and is past CVE-2025-29927", () => {
    const next = JSON.parse(readFileSync("package.json", "utf8")).dependencies
      .next as string
    expect(next).toMatch(/^\d+\.\d+\.\d+$/)
    expect(readme).toContain(`\`${next}\``) // the pinned version, in backticks
    const [major, minor, patch] = next.split(".").map(Number)
    expect(
      major > 15 ||
        (major === 15 && (minor > 2 || (minor === 2 && patch >= 3))),
    ).toBe(true)
    expect(readme).toContain("CVE-2025-29927")
    expect(readme).toContain("guardRequest")
    expect(readme).toContain("hot-reload websocket")
    expect(readme).toContain("npm run start")
  })
})

describe("README: the dev websocket, the 403 and the corrections", () => {
  it("says what the code does", () => {
    expect(readme).toContain("allowedDevOrigins")
    expect(readFileSync("next.config.ts", "utf8")).toContain(
      "allowedDevOrigins",
    )
    expect(readme).toContain("fixed JSON 403 answer")
    expect(readme).not.toContain("plain 403")
    expect(readme).toContain("an owner no_response can clear a reply")
    expect(readme).toContain(
      "The rows the migration made from old data can be reverted like any other",
    )
    expect(readme).toContain(
      "missing, empty or duplicated `Host` header is refused",
    )
  })
})

describe("README: the packet writers and your client names (B-1)", () => {
  it("lists every path that leaves the machine, and the three codes of the sanitized writers", () => {
    for (const text of [
      "Anthropic, packet writers",
      "Anthropic, candidate drafting",
      "Anthropic, scoring",
      "Anthropic, mail classification",
      "Google Gemini, the older `/generate`",
      "ingest_config_missing",
      "blocked_name_in_output",
      "placeholder_in_output",
      "**so does packet preparation**",
    ]) {
      expect(readme, text).toContain(text)
    }
  })
  it("the codes are the ones the code emits", () => {
    const packet = readFileSync("src/lib/apply/packet.ts", "utf8")
    for (const code of [
      "ingest_config_missing",
      "blocked_name_in_output",
      "placeholder_in_output",
    ]) {
      expect(packet).toContain(code)
    }
  })
})

describe("README: the first-run order (mailbox, config, start command) and what is not tracked", () => {
  const steps = (() => {
    const start = readme.indexOf("## First run")
    return readme.slice(start, readme.indexOf("\n## ", start + 1))
  })()
  it("APPLICATION_MAILBOX is set in step 1, before packets, and not introduced in step 19", () => {
    const one = steps.slice(
      steps.indexOf("1. **Install"),
      steps.indexOf("2. **Get"),
    )
    expect(one).toContain("APPLICATION_MAILBOX")
    const nineteen = steps.slice(steps.indexOf("19. **Track replies"))
    expect(nineteen).not.toMatch(/In `\.env` set `APPLICATION_MAILBOX`/)
    expect(steps.indexOf("APPLICATION_MAILBOX")).toBeLessThan(
      steps.indexOf("18. **Prepare"),
    )
  })
  it("ingest.config.json is required before packets, and step 6 starts the built app", () => {
    expect(steps).toContain("so does packet preparation")
    const six = steps.slice(
      steps.indexOf("6. **Start the app"),
      steps.indexOf("7. **Import"),
    )
    expect(six).toContain("npm run start")
    expect(six).toContain("not `npm run dev`")
  })
  it("says that applications without the alias are not tracked and that the repository names an employer", () => {
    expect(readme).toContain(
      "Applications made without the alias address are not tracked",
    )
    expect(readme).toContain("Your employer's name is in this repository")
  })
})

describe("README: the sidecar's Host check", () => {
  it("names the hosts the sidecar allows, and the sidecar code agrees", () => {
    const app = readFileSync("services/jobspy/app.py", "utf8")
    for (const host of ["localhost", "127.0.0.1", "jobspy"]) {
      expect(readme).toContain(`\`${host}\``)
      expect(app.replace(/\\/g, "")).toContain(host)
    }
    expect(app).toContain("forbidden_host")
    expect(readme).toContain("docker build --target test")
  })
})
