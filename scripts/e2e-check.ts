// End-to-end check of the career engine, with no network and no API key.
//
//   npx tsx --env-file=.env scripts/e2e-check.ts
//
// It creates a throwaway database (tailr_e2e) on the local Postgres from
// DATABASE_URL, applies the migrations to it, drives the REAL route handlers and
// runners against fixture data, and drops the database at the end. Your own
// database is never read or written. What is faked: the language model, the job
// sources (JobSpy, Greenhouse/Lever/Ashby, Remotive, RemoteOK) and the liveness
// check. What is NOT covered (needs your real data, keys or a browser) is listed
// in the README under "End-to-end check".
//
// Run from the repository root. It prints one line per step and exits non-zero
// when a step fails.

import { execFileSync } from "node:child_process"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { PrismaClient } from "@prisma/client"
import JSZip from "jszip"

const E2E_DB = "tailr_e2e"
const results: { ok: boolean; name: string; detail: string }[] = []

async function step(name: string, fn: () => Promise<unknown>) {
  try {
    const result = await fn()
    const detail = typeof result === "string" ? result : ""
    results.push({ ok: true, name, detail })
    console.log(`PASS  ${name}${detail ? `  (${detail})` : ""}`)
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err)
    results.push({ ok: false, name, detail })
    console.log(`FAIL  ${name}  (${detail})`)
  }
}

function check(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message)
}

function e2eUrl(): string {
  const raw = process.env.DATABASE_URL
  if (!raw)
    throw new Error("DATABASE_URL is not set (copy .env.example to .env)")
  const url = new URL(raw)
  // A throwaway database on the local server only.
  if (!["localhost", "127.0.0.1", "::1", "[::1]"].includes(url.hostname)) {
    throw new Error("Refusing to run: DATABASE_URL is not a local database")
  }
  url.pathname = `/${E2E_DB}`
  return url.toString()
}

async function withDatabase<T>(run: (url: string) => Promise<T>): Promise<T> {
  const adminUrl = process.env.DATABASE_URL as string
  const url = e2eUrl()
  const admin = new PrismaClient({ datasources: { db: { url: adminUrl } } })
  try {
    await admin.$executeRawUnsafe(
      `DROP DATABASE IF EXISTS "${E2E_DB}" WITH (FORCE)`,
    )
    await admin.$executeRawUnsafe(`CREATE DATABASE "${E2E_DB}"`)
    execFileSync("npx", ["prisma", "migrate", "deploy"], {
      env: { ...process.env, DATABASE_URL: url },
      stdio: "pipe",
    })
    return await run(url)
  } finally {
    await admin
      .$executeRawUnsafe(`DROP DATABASE IF EXISTS "${E2E_DB}" WITH (FORCE)`)
      .catch(() => {})
    await admin.$disconnect()
  }
}

// ------------------------------------------------------------ fixtures

const csv = (rows: string[][]) =>
  rows
    .map((row) => row.map((v) => `"${v.replace(/"/g, '""')}"`).join(","))
    .join("\n")

async function linkedInZip(): Promise<Buffer> {
  const zip = new JSZip()
  zip.file(
    "Profile.csv",
    csv([
      ["First Name", "Last Name", "Summary", "Geo Location"],
      [
        "Test",
        "Candidate",
        "Backend engineer on NestJS and TypeScript.",
        "Padova, Italy",
      ],
    ]),
  )
  zip.file(
    "Positions.csv",
    csv([
      [
        "Company Name",
        "Title",
        "Description",
        "Location",
        "Started On",
        "Finished On",
      ],
      [
        "Aperture",
        "Software Engineer",
        "• Built NestJS microservices in TypeScript\n• Designed PostgreSQL schemas with Sequelize\n• Deployed services on AWS with Docker",
        "Remote",
        "Jan 2025",
        "",
      ],
      [
        "Arcadium",
        "Intern",
        "Built a React dashboard",
        "Lahore",
        "Jun 2024",
        "Sep 2024",
      ],
    ]),
  )
  zip.file(
    "Education.csv",
    csv([
      ["School Name", "Degree Name", "Start Date", "End Date"],
      ["FAST NUCES", "Bachelor of Science", "2019", "2023"],
      ["University of Padova", "Master of Science", "2024", ""],
    ]),
  )
  zip.file(
    "Skills.csv",
    csv([["Name"], ["TypeScript"], ["NestJS"], ["PostgreSQL"], ["Docker"]]),
  )
  zip.file(
    "Languages.csv",
    csv([
      ["Name", "Proficiency"],
      ["English", "Full professional proficiency"],
      ["Italian", "Elementary proficiency"],
    ]),
  )
  return Buffer.from(await zip.generateAsync({ type: "nodebuffer" }))
}

const postJson = (url: string, body: unknown) =>
  new Request(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  })

// ------------------------------------------------------------ part A

async function partA(ctx: { work: string }) {
  const { prisma } = await import("../src/lib/prisma")
  const { PUT: putProfile } = await import("../src/app/api/profile/route")
  const { POST: importRoute } = await import(
    "../src/app/api/import/linkedin/route"
  )
  const { POST: decide } = await import(
    "../src/app/api/candidates/decide/route"
  )
  const { GET: listCandidates } = await import(
    "../src/app/api/candidates/route"
  )
  const { POST: createVariant, GET: listVariants } = await import(
    "../src/app/api/cv-variants/route"
  )
  const { generateCandidates } = await import("../src/lib/candidates/build")
  const { draftCandidates } = await import("../src/lib/candidates/draft")
  const { writeCandidates } = await import("../src/lib/candidates/store")

  await step("create the profile (as /profile does)", async () => {
    const res = await putProfile(
      new Request("http://x/api/profile", {
        method: "PUT",
        body: JSON.stringify({
          name: "Test Candidate",
          email: "test@example.com",
          summary: "",
        }),
      }),
    )
    check(res.status === 200, `status ${res.status}`)
  })

  const upload = async () => {
    const form = new FormData()
    form.set(
      "file",
      new File([new Uint8Array(await linkedInZip())], "export.zip"),
    )
    return importRoute(
      new Request("http://x/api/import/linkedin", {
        method: "POST",
        body: form,
      }),
    )
  }

  await step("import a LinkedIn ZIP (as /import does)", async () => {
    const res = await upload()
    check(res.status === 200, `status ${res.status}`)
    const s = await res.json()
    check(
      s.experiences.created === 2,
      `experiences ${JSON.stringify(s.experiences)}`,
    )
    check(s.education.created === 2, `education ${JSON.stringify(s.education)}`)
    check(s.skills.created === 4, `skills ${JSON.stringify(s.skills)}`)
    check(s.languages.created === 2, `languages ${JSON.stringify(s.languages)}`)
    const bullets = await prisma.experienceBullet.count()
    check(bullets >= 3, `bullets ${bullets}`)
    const profile = await prisma.profile.findFirst()
    check(
      profile?.summary?.includes("NestJS"),
      "profile summary was not filled",
    )
    return `${bullets} bullets`
  })

  await step(
    "import the same ZIP again: nothing is created, everything is skipped",
    async () => {
      const before = await prisma.experienceBullet.count()
      const s = await (await upload()).json()
      for (const [kind, counts] of Object.entries(s) as [
        string,
        { created: number; skipped: number },
      ][]) {
        check(
          counts.created === 0,
          `${kind} created ${counts.created} on the second import`,
        )
      }
      check(
        (await prisma.experienceBullet.count()) === before,
        "bullets were duplicated",
      )
      check(
        s.experiences.skipped === 2,
        `experiences ${JSON.stringify(s.experiences)}`,
      )
    },
  )

  await step("a file that is not a LinkedIn ZIP is a 400", async () => {
    const form = new FormData()
    form.set("file", new File([new TextEncoder().encode("not a zip")], "x.zip"))
    const res = await importRoute(
      new Request("http://x/api/import/linkedin", {
        method: "POST",
        body: form,
      }),
    )
    check(res.status === 400, `status ${res.status}`)
  })

  // The model is faked; the real drafting code (sanitising, the invented-number
  // check) runs around it.
  const prompts: string[] = []
  const fakeLlm = (async (req: {
    user: string
    system: string
    schema: { parse: (x: unknown) => unknown }
  }) => {
    prompts.push(`${req.system}\n${req.user}`)
    return req.schema.parse({
      bullets: [
        {
          text: "Built payment retries for an insurance carrier client, cutting errors",
          skills: ["TypeScript"],
          itemIndexes: [0],
        },
        { text: "Served 5M requests a day", skills: [], itemIndexes: [0] },
        {
          text: "Added metrics across 3 services",
          skills: ["Prometheus"],
          itemIndexes: [1],
        },
      ],
    })
  }) as never

  let file: Awaited<ReturnType<typeof generateCandidates>>
  await step(
    "generate candidates with a fake model; client names never reach it",
    async () => {
      file = await generateCandidates({
        shortcut: {
          stories: [
            {
              id: 1,
              name: "Add retries to the Acme Corp checkout",
              type: "feature",
              estimate: 5,
              completedAt: "2026-05-01T00:00:00Z",
              description: "Retry failed payments for Acme Corp",
              epic: "Payments",
              labels: [],
              prUrls: [],
            },
            {
              id: 2,
              name: "Add metrics to 3 services",
              type: "chore",
              estimate: 2,
              completedAt: "2026-05-02T00:00:00Z",
              description: "Prometheus counters",
              epic: "Payments",
              labels: [],
              prUrls: [],
            },
          ],
          total: 2,
          points: 7,
          byType: { feature: 1, chore: 1 },
          firstCompletedAt: "2026-05-01T00:00:00Z",
          lastCompletedAt: "2026-05-02T00:00:00Z",
        },
        github: [],
        cfg: {
          blockedClientNames: ["Acme Corp"],
          orgCompanies: {},
          currentCompany: "Aperture",
          githubAccounts: [],
        },
        decided: [],
        draft: (input, cfg, _llm, onWarning) =>
          draftCandidates(input, cfg, fakeLlm, onWarning),
      })
      check(prompts.length >= 1, "the model was not called")
      check(
        !prompts.join("\n").match(/acme/i),
        "a client name reached the model prompt",
      )
      check(
        file.candidates.length === 2,
        `candidates ${file.candidates.length} (the invented-number bullet should be dropped)`,
      )
      check(
        !file.candidates.some((c) => c.text.includes("5M")),
        "an invented number was kept",
      )
      check(
        file.warnings.some((w) => w.includes("numbers not found in the input")),
        "no warning for the dropped bullet",
      )
      check(file.activityMetrics.length > 0, "no activity metrics")
      return `${file.candidates.length} candidates, warning: ${file.warnings.length}`
    },
  )

  // From here on the candidate store (saved/...) is a temporary folder.
  process.chdir(ctx.work)
  await writeCandidates(file!)

  await step("/candidates lists them", async () => {
    const body = await (await listCandidates()).json()
    check(
      body.file?.candidates.length === 2,
      "the page API did not list the candidates",
    )
    check(body.targets.experiences.length >= 1, "no targets to accept into")
  })

  const experience = await prisma.experience.findFirst({
    where: { company: "Aperture" },
  })
  const accept = (id: string) =>
    decide(
      postJson("http://x/api/candidates/decide", {
        id,
        action: "accept",
        text: "Built payment retries, cutting errors",
        skills: ["TypeScript", "Prometheus"],
        metric: "40% fewer errors",
        target: { kind: "experience", id: experience?.id },
      }),
    )
  const [first, second] = file!.candidates
  await step(
    "accept a candidate with a typed metric: the bullet is on the profile",
    async () => {
      const before = await prisma.experienceBullet.count()
      const res = await accept(first.id)
      check(res.status === 200, `status ${res.status}`)
      check(
        (await prisma.experienceBullet.count()) === before + 1,
        "no bullet was created",
      )
      const bullet = await prisma.experienceBullet.findFirst({
        where: { text: "Built payment retries, cutting errors" },
        include: { skills: true },
      })
      check(bullet?.metric === "40% fewer errors", "the metric was not stored")
      check(
        bullet.skills.some((s) => s.name === "Prometheus"),
        "the new skill was not attached",
      )
    },
  )

  await step("accept it again: nothing is duplicated", async () => {
    const before = await prisma.experienceBullet.count()
    const res = await accept(first.id)
    check(res.status === 409, `status ${res.status}`)
    check(
      (await prisma.experienceBullet.count()) === before,
      "a second bullet was created",
    )
  })

  await step("reject another candidate: decided, no bullet", async () => {
    const before = await prisma.experienceBullet.count()
    const res = await decide(
      postJson("http://x/api/candidates/decide", {
        id: second.id,
        action: "reject",
      }),
    )
    check(res.status === 200, `status ${res.status}`)
    check(
      (await prisma.experienceBullet.count()) === before,
      "a bullet was created by a reject",
    )
    const body = await (await listCandidates()).json()
    check(
      body.file.candidates.length === 0,
      "decided candidates are still listed",
    )
  })

  await step("create three CV variants", async () => {
    for (const name of ["Backend", "Full-stack", "Student"]) {
      const res = await createVariant(
        postJson("http://x/api/cv-variants", { name }),
      )
      check(res.status === 200, `${name}: status ${res.status}`)
    }
    const variants = await (await listVariants()).json()
    check(variants.length === 3, `variants ${variants.length}`)
    // Prisma logs the unique-constraint failure it is about to be refused with.
    console.log(
      "      (a prisma:error block below is the expected duplicate-name rejection)",
    )
    const dup = await createVariant(
      postJson("http://x/api/cv-variants", { name: "Backend" }),
    )
    check(dup.status === 409, `a duplicate name gave ${dup.status}`)
  })
}

// ------------------------------------------------------------ main

async function main() {
  // Nothing in this script may reach a real service.
  process.env.ANTHROPIC_API_KEY = ""
  process.env.JOBSPY_URL = "http://127.0.0.1:9"
  const work = mkdtempSync(join(tmpdir(), "tailr-e2e-"))
  const home = process.cwd()
  try {
    await withDatabase(async (url) => {
      process.env.DATABASE_URL = url
      await partA({ work })
      const { prisma } = await import("../src/lib/prisma")
      await prisma.$disconnect()
    })
  } catch (err) {
    results.push({
      ok: false,
      name: "set up",
      detail: err instanceof Error ? err.message : String(err),
    })
    console.log(`FAIL  set up  (${err instanceof Error ? err.message : err})`)
  } finally {
    process.chdir(home)
    rmSync(work, { recursive: true, force: true })
  }
  const failed = results.filter((r) => !r.ok).length
  console.log(`\n${results.length - failed} of ${results.length} steps passed`)
  process.exit(failed === 0 ? 0 : 1)
}

main()
