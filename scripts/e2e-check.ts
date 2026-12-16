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

import { execFileSync, spawn } from "node:child_process"
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs"
import { request as httpRequest } from "node:http"
import { createServer } from "node:net"
import { networkInterfaces, tmpdir } from "node:os"
import { join } from "node:path"
import { PrismaClient } from "@prisma/client"
import JSZip from "jszip"
import "../src/test-support/request-host"
import { NextRequest } from "next/server"

const E2E_DB = "tailr_e2e"
// The repository root, before any step changes directory.
const REPO = process.cwd()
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
      new Request("http://localhost/api/profile", {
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
      new Request("http://localhost/api/import/linkedin", {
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
      new Request("http://localhost/api/import/linkedin", {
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
    const body = await (
      await listCandidates(new Request("http://localhost/"))
    ).json()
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
      postJson("http://localhost/api/candidates/decide", {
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
      postJson("http://localhost/api/candidates/decide", {
        id: second.id,
        action: "reject",
      }),
    )
    check(res.status === 200, `status ${res.status}`)
    check(
      (await prisma.experienceBullet.count()) === before,
      "a bullet was created by a reject",
    )
    const body = await (
      await listCandidates(new Request("http://localhost/"))
    ).json()
    check(
      body.file.candidates.length === 0,
      "decided candidates are still listed",
    )
  })

  await step("create three CV variants", async () => {
    for (const name of ["Backend", "Full-stack", "Student"]) {
      const res = await createVariant(
        postJson("http://localhost/api/cv-variants", { name }),
      )
      check(res.status === 200, `${name}: status ${res.status}`)
    }
    const variants = await (
      await listVariants(new Request("http://localhost/"))
    ).json()
    check(variants.length === 3, `variants ${variants.length}`)
    // Prisma logs the unique-constraint failure it is about to be refused with.
    console.log(
      "      (a prisma:error block below is the expected duplicate-name rejection)",
    )
    const dup = await createVariant(
      postJson("http://localhost/api/cv-variants", { name: "Backend" }),
    )
    check(dup.status === 409, `a duplicate name gave ${dup.status}`)
  })
}

// ------------------------------------------------------------ part B

const longText = (lines: string[]) => lines.join("\n")

const raw = (over: Record<string, unknown>) => ({
  source: "fixture",
  applyUrl: null,
  remote: null,
  postedAt: null,
  salary: null,
  ...over,
})

// What the fake sources return. Descriptions name the stack so the fake model
// can answer by keyword; the postings are made up.
const FIXTURE_JOBS = {
  strong: raw({
    source: "indeed",
    externalId: "fx-strong",
    url: "https://it.indeed.com/viewjob?jk=fxstrong",
    company: "Northwind Srl",
    title: "Backend Engineer",
    location: "Milan, Italy",
    description: longText([
      "Backend engineer for our platform team in Milan.",
      "You will build NestJS services in TypeScript on PostgreSQL.",
      "English is our working language.",
    ]),
  }),
  weak: raw({
    source: "greenhouse",
    externalId: "fx-weak",
    url: "https://boards.greenhouse.io/fixtureco/jobs/2",
    company: "Fixture Co",
    title: "Backend Engineer (Java)",
    location: "Rome, Italy",
    description: longText([
      "Backend engineer in Rome. Visa sponsorship is available.",
      "You will write Java and Spring services.",
    ]),
  }),
  closed: raw({
    source: "greenhouse",
    externalId: "fx-closed",
    url: "https://boards.greenhouse.io/fixtureco/jobs/3/closed",
    company: "Fixture Co",
    title: "Backend Engineer (closed)",
    location: "Rome, Italy",
    description: longText([
      "Backend engineer in Rome. Visa sponsorship is available.",
      "NestJS and TypeScript.",
    ]),
  }),
  remoteWorld: raw({
    source: "remotive",
    externalId: "fx-remote-world",
    url: "https://remotive.com/remote-jobs/software-dev/fx-remote-world",
    company: "Globex Remote",
    title: "Full Stack Developer",
    location: "Worldwide",
    remote: true,
    description: longText([
      "Remote full stack developer, work from anywhere.",
      "TypeScript and NestJS on the backend, PostgreSQL for data.",
    ]),
  }),
  remoteUs: raw({
    source: "remotive",
    externalId: "fx-remote-us",
    url: "https://remotive.com/remote-jobs/software-dev/fx-remote-us",
    company: "Initech US",
    title: "Backend Engineer",
    location: "Remote - US",
    remote: true,
    description: longText([
      "Remote backend engineer, US only.",
      "TypeScript and NestJS on the backend, PostgreSQL for data.",
    ]),
  }),
}

async function partB() {
  const { prisma } = await import("../src/lib/prisma")
  const { GET: listJobs } = await import("../src/app/api/jobs/route")
  const { GET: listRuns } = await import("../src/app/api/jobs/runs/route")
  const { POST: createStarters } = await import(
    "../src/app/api/search-profiles/starters/route"
  )
  const { GET: listProfiles } = await import(
    "../src/app/api/search-profiles/route"
  )
  const { PUT: updateProfile } = await import(
    "../src/app/api/search-profiles/[id]/route"
  )
  const { runDiscovery } = await import("../src/lib/jobs/discover")
  const { scoreNewJobs } = await import("../src/lib/jobs/score-runner")
  const { scoreJob } = await import("../src/lib/jobs/fit")
  const { ReadinessError } = await import("../src/lib/readiness")
  type RawJobs = Awaited<
    ReturnType<typeof import("../src/lib/jobs/sources/ats").fetchBoard>
  >["jobs"]
  const asRaw = (jobs: unknown[]) => jobs as RawJobs

  await step(
    "not ready before a search profile has work-rights answers",
    async () => {
      const res = await (
        await listJobs(
          new NextRequest("http://localhost/api/jobs", {
            headers: { host: "localhost" },
          }),
        )
      ).json()
      check(res.ready === false, "/jobs said ready")
      check(
        res.missing.includes("A search profile with work-rights answers"),
        `missing ${JSON.stringify(res.missing)}`,
      )
      let refused = false
      try {
        await runDiscovery({ env: {} })
      } catch (err) {
        refused = err instanceof ReadinessError
      }
      check(refused, "discovery ran without the readiness checklist")
      return `missing: ${res.missing.join("; ")}`
    },
  )

  await step(
    "add the starter profiles, set work-rights answers, put Italy in the remote profile",
    async () => {
      const res = await createStarters(new Request("http://localhost/"))
      const { created } = await res.json()
      check(created.length === 4, `starters ${JSON.stringify(created)}`)
      const profiles = await (
        await listProfiles(new Request("http://localhost/"))
      ).json()
      const put = (id: string, body: unknown) =>
        updateProfile(
          new Request(`http://localhost/api/search-profiles/${id}`, {
            method: "PUT",
            body: JSON.stringify(body),
          }),
          { params: Promise.resolve({ id }) },
        )
      for (const p of profiles) {
        const body: Record<string, unknown> = {
          workRightsAuthorized: "No, I need a visa",
          workRightsNeedsSponsorship: "Yes",
        }
        if (p.name === "remote-foreign") body.countries = ["Italy"]
        const r = await put(p.id, body)
        check(r.status === 200, `${p.name}: status ${r.status}`)
      }
      const again = await (
        await createStarters(new Request("http://localhost/"))
      ).json()
      check(again.created.length === 0, "the starters were added twice")
      await prisma.companyPortal.create({
        data: { company: "Fixture Co", ats: "greenhouse", slug: "fixtureco" },
      })
      const res2 = await (
        await listJobs(
          new NextRequest("http://localhost/api/jobs", {
            headers: { host: "localhost" },
          }),
        )
      ).json()
      check(
        res2.ready === true,
        `still not ready: ${JSON.stringify(res2.missing)}`,
      )
    },
  )

  const calls = { jobspy: 0, board: 0, remotive: 0, remoteok: 0 }
  const discoveryDeps = {
    env: {} as Record<string, string | undefined>,
    jobspy: async () => {
      calls.jobspy++
      return { jobs: asRaw([FIXTURE_JOBS.strong]), errors: [] }
    },
    board: async () => {
      calls.board++
      return {
        jobs: asRaw([FIXTURE_JOBS.weak, FIXTURE_JOBS.closed]),
        errors: [],
      }
    },
    remotive: async () => {
      calls.remotive++
      return {
        jobs: asRaw([FIXTURE_JOBS.remoteWorld, FIXTURE_JOBS.remoteUs]),
        errors: [],
      }
    },
    remoteok: async () => {
      calls.remoteok++
      return { jobs: [], errors: [] }
    },
  }

  await step("discovery against fixture sources", async () => {
    const summary = await runDiscovery(discoveryDeps)
    check(summary.profiles.length === 4, `profiles ${summary.profiles.length}`)
    const sitesAsked = calls.jobspy > 0
    check(
      sitesAsked && calls.board > 0 && calls.remotive > 0,
      `calls ${JSON.stringify(calls)}`,
    )
    const byId = async (externalId: string) =>
      prisma.jobPosting.findUnique({ where: { externalId } })
    for (const id of ["fx-strong", "fx-weak", "fx-closed", "fx-remote-world"]) {
      const job = await byId(id)
      check(
        job?.status === "new",
        `${id} is ${job?.status}/${job?.filterReason}`,
      )
    }
    const us = await byId("fx-remote-us")
    check(
      us?.status === "filtered_out" && us.filterReason === "location",
      `'Remote - US' is ${us?.status}/${us?.filterReason}, expected filtered_out/location`,
    )
    const errors = summary.profiles.flatMap((p) => p.errors)
    check(errors.length === 0, `errors ${JSON.stringify(errors)}`)
    return `${await prisma.jobPosting.count()} rows`
  })

  await step("discovery again: no new rows, no duplicates", async () => {
    const before = await prisma.jobPosting.count()
    const summary = await runDiscovery(discoveryDeps)
    const created = summary.profiles.reduce((n, p) => n + p.created, 0)
    check(created === 0, `${created} created on the second run`)
    check((await prisma.jobPosting.count()) === before, "the row count changed")
    const seen = await prisma.jobPosting.findUnique({
      where: { externalId: "fx-strong" },
    })
    // A repeat run must not count as a second sighting: seenCount feeds a ghost signal.
    check(
      seen?.seenCount === 1,
      `seenCount ${seen?.seenCount} after a second run`,
    )
  })

  // The model is faked by keyword; what it is shown is recorded so the profile
  // can be checked not to be in it.
  const prompts: string[] = []
  const fakeLlm = (async (req: {
    user: string
    schema: { parse: (x: unknown) => unknown }
  }) => {
    prompts.push(req.user)
    const text = req.user
    const wants: {
      text: string
      must: boolean
      kind: string
      core: boolean
    }[] = []
    if (/Java\b/.test(text)) {
      wants.push({ text: "Java", must: true, kind: "skill", core: true })
      wants.push({ text: "Spring", must: true, kind: "skill", core: false })
    } else {
      wants.push({ text: "TypeScript", must: true, kind: "skill", core: true })
      wants.push({ text: "NestJS", must: true, kind: "skill", core: false })
      wants.push({ text: "PostgreSQL", must: true, kind: "skill", core: false })
    }
    if (/English/.test(text)) {
      wants.push({
        text: "Fluent English",
        must: true,
        kind: "language",
        core: false,
      })
    }
    return req.schema.parse({ requirements: wants, summary: "fixture summary" })
  }) as never
  const live = async (job: { url: string }) =>
    job.url.endsWith("/closed") ? ("closed" as const) : ("open" as const)

  let scoring: Awaited<ReturnType<typeof scoreNewJobs>>
  await step("score with a fake model and fake liveness", async () => {
    scoring = await scoreNewJobs(
      {},
      {
        live,
        score: (job, snapshot, signals, now) =>
          scoreJob(job, snapshot, signals, now, fakeLlm),
      },
    )
    check(
      scoring.errors.length === 0,
      `errors ${JSON.stringify(scoring.errors)}`,
    )
    check(scoring.closed === 1, `closed ${scoring.closed}`)
    check(scoring.scored === 3, `scored ${scoring.scored}`)
    const strong = await prisma.jobPosting.findUnique({
      where: { externalId: "fx-strong" },
      include: { score: true },
    })
    check(
      strong?.status === "shortlisted",
      `strong is ${strong?.status} (${strong?.score?.score})`,
    )
    check(
      (strong?.score?.score ?? 0) >= 4,
      `strong scored ${strong?.score?.score}`,
    )
    const weak = await prisma.jobPosting.findUnique({
      where: { externalId: "fx-weak" },
      include: { score: true },
    })
    check(weak?.status === "scored", `weak is ${weak?.status}`)
    check(
      (weak?.score?.score ?? 5) <= 2.9,
      `weak scored ${weak?.score?.score} (an uncovered core caps at 2.9)`,
    )
    const closed = await prisma.jobPosting.findUnique({
      where: { externalId: "fx-closed" },
    })
    check(
      closed?.filterReason === "closed",
      `closed job is ${closed?.status}/${closed?.filterReason}`,
    )
    return `scored ${scoring.scored}, shortlisted ${scoring.shortlisted}, closed ${scoring.closed}`
  })

  await step("the model saw only postings, never the profile", async () => {
    check(prompts.length === 3, `${prompts.length} model calls`)
    const all = prompts.join("\n")
    for (const secret of [
      "Test Candidate",
      "test@example.com",
      "Aperture",
      "Padova",
      "Elementary",
    ]) {
      check(!all.includes(secret), `"${secret}" reached the model`)
    }
  })

  await step("score again: nothing is scored twice", async () => {
    const again = await scoreNewJobs(
      {},
      { live, score: () => Promise.reject(new Error("scored twice")) },
    )
    check(
      again.scored === 0 && again.errors.length === 0,
      `second run ${JSON.stringify(again)}`,
    )
  })

  await step(
    "/jobs shows the shortlist with evidence; the run state is served",
    async () => {
      const res = await (
        await listJobs(
          new NextRequest("http://localhost/api/jobs", {
            headers: { host: "localhost" },
          }),
        )
      ).json()
      check(res.ready === true, "not ready")
      const ids = res.jobs.map((j: { title: string }) => j.title)
      check(
        res.jobs.length >= 1 && ids.includes("Backend Engineer"),
        `shortlist ${JSON.stringify(ids)}`,
      )
      const top = res.jobs[0]
      check(
        top.score?.requirements?.some(
          (r: { covered: boolean; evidence: string | null }) =>
            r.covered && r.evidence,
        ),
        "no coverage evidence on the top job",
      )
      const filtered = await (
        await listJobs(
          new NextRequest("http://localhost/api/jobs?status=filtered_out", {
            headers: { host: "localhost" },
          }),
        )
      ).json()
      check(
        filtered.jobs.length === 2,
        `filtered_out ${filtered.jobs.length} (the closed job and Remote - US)`,
      )
      const runs = await (
        await listRuns(new Request("http://localhost/"))
      ).json()
      check(
        runs.discover && runs.score && runs.score.running === false,
        "run state shape",
      )
      return `${res.jobs.length} shortlisted`
    },
  )
}

// ------------------------------------------------------------ mail effects
// The real database: one Message-ID is applied once, even when several arrive at
// the same moment, and a mail never moves a packet that it should not.

async function partMail() {
  const { prisma } = await import("../src/lib/prisma")
  const { recordMail, markStale } = await import("../src/lib/mail/effects")
  const NOW = new Date("2026-12-16T12:00:00Z")
  const day = (n: number) => new Date(NOW.getTime() - n * 86_400_000)
  const MAILBOX = "saad@example.com"
  let n = 0
  const packet = async (
    status: string,
    appliedAt: Date | null,
    company = `Mailco${n}`,
  ) => {
    n++
    const job = await prisma.jobPosting.create({
      data: {
        source: "e2e",
        externalId: `mail-e2e-${n}`,
        url: `https://jobs.example/${n}`,
        company,
        title: "Engineer",
        description: "x",
        dedupeKey: `mail-e2e-${n}`,
      },
    })
    return prisma.application.create({
      data: {
        jobId: job.id,
        status,
        alias: `e2email${String(n).padStart(8, "0")}`,
        appliedAt,
      },
    })
  }
  const mail = (app: { id: string }, messageId: string, subject: string) => ({
    messageId,
    folder: "INBOX",
    receivedAt: new Date("2026-12-15T09:00:00Z"),
    from: "hr@mail.example",
    // The alias is the mailbox plus the packet's id.
    to: [`saad+${app.id}@example.com`],
    subject,
    text: "Hello",
  })
  const deps = { now: () => NOW, mailbox: MAILBOX }
  const statusOf = async (id: string) =>
    (await prisma.application.findUniqueOrThrow({ where: { id } })).status

  await step("the same Message-ID twice applies its effect once", async () => {
    const a = await packet("applied", day(5))
    const m = mail(
      a,
      "<once@mail.example>",
      "We would like to schedule an interview",
    )
    const first = await recordMail(m, deps)
    const firstReply = (
      await prisma.application.findUniqueOrThrow({ where: { id: a.id } })
    ).firstReplyAt
    check(first.kind === "stored", `first ${first.kind}`)
    check((await statusOf(a.id)) === "interview", "status not interview")
    // Put the packet back, so a second effect would show.
    await prisma.application.update({
      where: { id: a.id },
      data: { status: "applied", firstReplyAt: null },
    })
    const second = await recordMail(m, deps)
    check(second.kind === "duplicate", `second ${second.kind}`)
    check((await statusOf(a.id)) === "applied", "second run changed the status")
    check(firstReply !== null, "no first reply")
    check(
      (await prisma.emailEvent.count({ where: { messageId: m.messageId } })) ===
        1,
      "event stored twice",
    )
    return "stored once, duplicate untouched"
  })

  await step(
    "eight at the same moment: one stored, seven duplicates, one effect",
    async () => {
      const a = await packet("applied", day(5))
      const m = mail(
        a,
        "<race@mail.example>",
        "We would like to schedule an interview",
      )
      const out = await Promise.all(
        Array.from({ length: 8 }, () => recordMail(m, deps)),
      )
      const stored = out.filter((o) => o.kind === "stored").length
      const dup = out.filter((o) => o.kind === "duplicate").length
      check(stored === 1 && dup === 7, `stored ${stored}, duplicates ${dup}`)
      check((await statusOf(a.id)) === "interview", "status not interview")
      check(
        (await prisma.emailEvent.count({
          where: { messageId: m.messageId },
        })) === 1,
        "more than one event",
      )
      return "1 stored, 7 duplicates"
    },
  )

  await step(
    "a reply to a packet that was never applied to is recorded and moves nothing",
    async () => {
      const a = await packet("prepared", null)
      const out = await recordMail(
        mail(a, "<never@mail.example>", "Interview with the team"),
        deps,
      )
      check(out.kind === "stored", out.kind)
      const row = await prisma.application.findUniqueOrThrow({
        where: { id: a.id },
      })
      check(
        row.status === "prepared" && row.firstReplyAt === null,
        "packet moved",
      )
      check(
        (await prisma.emailEvent.count({ where: { applicationId: a.id } })) ===
          1,
        "event not linked",
      )
      return "recorded, status prepared"
    },
  )

  await step(
    "a rejection, and a mail that says two things, are only suggestions",
    async () => {
      const a = await packet("applied", day(5))
      const rej = await recordMail(
        mail(a, "<rej@mail.example>", "Unfortunately we cannot continue"),
        deps,
      )
      const two = await recordMail(
        mail(
          a,
          "<two@mail.example>",
          "We would like to schedule an interview. Sadly the date changed.",
        ),
        deps,
      )
      check(
        rej.kind === "stored" &&
          rej.applied === null &&
          rej.suggested === "rejected",
        JSON.stringify(rej),
      )
      check(
        two.kind === "stored" &&
          two.applied === null &&
          two.suggested === "interview",
        JSON.stringify(two),
      )
      check((await statusOf(a.id)) === "applied", "status moved")
      return "applied stays applied"
    },
  )

  await step(
    "no_response: 30 days from the applied date, only for 'applied', clock injected",
    async () => {
      const old = await packet("applied", day(31))
      const young = await packet("applied", day(10))
      const replied = await packet("interview", day(60))
      const changed = await markStale(NOW)
      check(changed >= 1, `changed ${changed}`)
      check((await statusOf(old.id)) === "no_response", "old not stale")
      check((await statusOf(young.id)) === "applied", "young moved")
      check((await statusOf(replied.id)) === "interview", "interview moved")
      return `${changed} marked`
    },
  )

  await step(
    "a late reply after an automatic no_response is flagged, counts as the first reply, and is judged as from applied",
    async () => {
      const a = await packet("applied", day(45))
      await markStale(NOW)
      check((await statusOf(a.id)) === "no_response", "not stale first")
      const out = await recordMail(
        mail(
          a,
          "<late@mail.example>",
          "We would like to schedule an interview",
        ),
        deps,
      )
      check(
        out.kind === "stored" && out.lateReply && out.firstReply,
        JSON.stringify(out),
      )
      const row = await prisma.application.findUniqueOrThrow({
        where: { id: a.id },
      })
      check(
        row.status === "interview" && row.firstReplyAt !== null,
        `status ${row.status} or first reply wrong`,
      )
      return "flagged lateReply, applied from applied"
    },
  )

  await step("marking applied does not move a later status back", async () => {
    const { markApplied } = await import("../src/lib/apply/applied")
    const a = await packet("acknowledged", null)
    const out = await markApplied(a.id, () => NOW)
    check(out.kind === "marked", out.kind)
    const row = await prisma.application.findUniqueOrThrow({
      where: { id: a.id },
    })
    check(
      row.status === "acknowledged" && row.appliedAt !== null,
      `${row.status}, ${row.appliedAt}`,
    )
    return "date set, status acknowledged"
  })

  // ---- fix round 1 (Hawk's review of Task 6)
  const resolveMod = await import("../src/lib/mail/effects")

  await step(
    "emoji at the cut and lone surrogates are stored well formed (no throw)",
    async () => {
      const a = await packet("applied", day(5))
      const cases = [
        `${"a".repeat(299)}🚀`,
        `${"a".repeat(298)}🚀`,
        `${"a".repeat(300)}🚀`,
        "Hello \uD800 there",
        "Hello \uDC00 there",
        `${"a".repeat(290)} friendly 🚀 end`,
      ]
      let n = 0
      for (const text of cases) {
        const m = {
          ...mail(a, `<emoji-${n++}@mail.example>`, text),
          from: text,
          text,
        }
        m.messageId = `<${text}-${n}@mail.example>`
        const out = await recordMail(m, deps)
        check(out.kind === "stored", `${out.kind} for case ${n}`)
      }
      const rows = await prisma.emailEvent.findMany({
        where: { applicationId: a.id },
      })
      check(rows.length === cases.length, `${rows.length} rows`)
      for (const r of rows) {
        for (const v of [r.subject, r.fromAddr, r.snippet, r.messageId]) {
          check(
            v.isWellFormed(),
            `not well formed: ${JSON.stringify(v.slice(-4))}`,
          )
        }
        check(r.subject.length <= 300 && r.messageId.length <= 512, "too long")
      }
      return `${rows.length} stored`
    },
  )

  await step(
    "a screen and an interview at the same moment: interview wins, 20 trials",
    async () => {
      let wins = 0
      for (let i = 0; i < 20; i++) {
        const a = await packet("applied", day(5))
        const first = i % 2 === 0
        const screen = recordMail(
          mail(
            a,
            `<scr-${i}@mail.example>`,
            "We would like to schedule a call",
          ),
          deps,
        )
        const interview = recordMail(
          mail(
            a,
            `<int-${i}@mail.example>`,
            "We would like to schedule an interview",
          ),
          deps,
        )
        await Promise.all(first ? [screen, interview] : [interview, screen])
        if ((await statusOf(a.id)) === "interview") wins++
      }
      check(wins === 20, `interview ${wins} of 20`)
      return "20 of 20"
    },
  )

  await step(
    "accept moves a suggestion forward once; a changed packet is not_forward; dismiss is final",
    async () => {
      const a = await packet("applied", day(5))
      const out = await recordMail(
        mail(a, "<rej-acc@mail.example>", "We are not moving forward"),
        deps,
      )
      check(
        out.kind === "stored" &&
          out.suggested === "rejected" &&
          out.applied === null,
        JSON.stringify(out),
      )
      const ev = await prisma.emailEvent.findUniqueOrThrow({
        where: { messageId: "<rej-acc@mail.example>" },
      })
      check(
        ev.effect === "suggested" &&
          ev.resolution === "pending" &&
          ev.suggestedStatus === "rejected" &&
          ev.matchedBy === "alias",
        JSON.stringify(ev),
      )
      const clock = new Date("2026-12-16T13:00:00Z")
      const [x, y] = await Promise.all([
        resolveMod.acceptSuggestion(ev.id, () => clock),
        resolveMod.acceptSuggestion(ev.id, () => clock),
      ])
      check(
        x.kind === "accepted" && y.kind === "accepted",
        `${x.kind}, ${y.kind}`,
      )
      check(
        [x, y].filter((r) => r.kind === "accepted" && r.changed).length === 1,
        "changed twice",
      )
      check((await statusOf(a.id)) === "rejected", "not rejected")
      const after = await prisma.emailEvent.findUniqueOrThrow({
        where: { id: ev.id },
      })
      check(
        after.resolution === "accepted" &&
          after.resolvedAt?.getTime() === clock.getTime(),
        "resolution",
      )
      // A packet that is already further on: not forward, still pending.
      const b = await packet("applied", day(5))
      await recordMail(
        mail(b, "<rej-off@mail.example>", "We are not moving forward"),
        deps,
      )
      await prisma.application.update({
        where: { id: b.id },
        data: { status: "offer" },
      })
      const evb = await prisma.emailEvent.findUniqueOrThrow({
        where: { messageId: "<rej-off@mail.example>" },
      })
      const nf = await resolveMod.acceptSuggestion(evb.id, () => clock)
      check(nf.kind === "not_forward", nf.kind)
      check(
        (await prisma.emailEvent.findUniqueOrThrow({ where: { id: evb.id } }))
          .resolution === "dismissed",
        "a suggestion the packet has passed was not auto-dismissed",
      )
      const d = await resolveMod.dismissSuggestion(evb.id, () => clock)
      check(d.kind === "dismissed", d.kind)
      check(
        (await resolveMod.acceptSuggestion(evb.id, () => clock)).kind ===
          "already_resolved",
        "accepted after dismiss",
      )
      return "accepted once, not_forward, dismissed"
    },
  )

  await step(
    "the first reply is kept between the applied date and now (400 days ago, 2031)",
    async () => {
      const past = await packet("applied", day(5))
      await recordMail(
        {
          ...mail(
            past,
            "<past@mail.example>",
            "We would like to schedule an interview",
          ),
          receivedAt: day(400),
        },
        deps,
      )
      const future = await packet("applied", day(5))
      await recordMail(
        {
          ...mail(
            future,
            "<future@mail.example>",
            "We would like to schedule an interview",
          ),
          receivedAt: new Date("2031-01-01T00:00:00Z"),
        },
        deps,
      )
      const p = await prisma.application.findUniqueOrThrow({
        where: { id: past.id },
      })
      const f = await prisma.application.findUniqueOrThrow({
        where: { id: future.id },
      })
      check(
        p.firstReplyAt?.getTime() === day(5).getTime(),
        `past ${p.firstReplyAt?.toISOString()}`,
      )
      check(
        f.firstReplyAt?.getTime() === NOW.getTime(),
        `future ${f.firstReplyAt?.toISOString()}`,
      )
      return "clamped both ways"
    },
  )

  await step(
    "rejection and model replies count as replies: markStale leaves them, and takes acknowledged-and-silent ones",
    async () => {
      const rej = await packet("applied", day(40))
      await recordMail(
        mail(rej, "<stale-rej@mail.example>", "We are not moving forward"),
        deps,
      )
      const silent = await packet("acknowledged", day(40))
      const pending = await packet("applied", day(40))
      await prisma.emailEvent.create({
        data: {
          messageId: "<pend@x>",
          applicationId: pending.id,
          folder: "INBOX",
          receivedAt: NOW,
          fromAddr: "x",
          subject: "x",
          snippet: "x",
          class: "interview_invite",
          confidence: 0.8,
          matchedBy: "company",
          effect: "suggested",
          resolution: "pending",
          suggestedStatus: "interview",
        },
      })
      await markStale(NOW)
      check(
        (await statusOf(rej.id)) === "applied",
        "rejection reply went stale",
      )
      check(
        (await statusOf(pending.id)) === "applied",
        "pending suggestion went stale",
      )
      check(
        (await statusOf(silent.id)) === "no_response",
        "silent acknowledged did not go stale",
      )
      return "kept 2, took 1"
    },
  )

  await step(
    "after the owner sets the status by hand, a clean invitation is only a suggestion; accept clears the mark",
    async () => {
      const { POST: bulk } = await import(
        "../src/app/api/applications/bulk-status/route"
      )
      const a = await packet("applied", day(5))
      const res = await bulk(
        new Request("http://localhost/api/applications/bulk-status", {
          method: "POST",
          body: JSON.stringify({ ids: [a.id], status: "rejected" }),
        }),
      )
      const body = await res.json()
      check(body.updated === 1, `bulk updated ${body.updated}`)
      const marked = await prisma.application.findUniqueOrThrow({
        where: { id: a.id },
      })
      check(marked.manualStatusAt !== null, "no manual mark")
      const out = await recordMail(
        mail(
          a,
          "<manual@mail.example>",
          "We would like to schedule an interview",
        ),
        deps,
      )
      check(
        out.kind === "stored" &&
          out.applied === null &&
          out.suggested === "interview",
        JSON.stringify(out),
      )
      check((await statusOf(a.id)) === "rejected", "reopened by itself")
      const ev = await prisma.emailEvent.findUniqueOrThrow({
        where: { messageId: "<manual@mail.example>" },
      })
      await resolveMod.acceptSuggestion(ev.id, () => NOW)
      const moved = await prisma.application.findUniqueOrThrow({
        where: { id: a.id },
      })
      check(
        moved.status === "interview" && moved.manualStatusAt === null,
        `${moved.status}`,
      )
      return "suggested, then accepted"
    },
  )

  await step(
    "a packet made without warnings gets an empty list, and bulk status reaches it",
    async () => {
      const { POST: bulk } = await import(
        "../src/app/api/applications/bulk-status/route"
      )
      const a = await packet("applied", day(5))
      const row = await prisma.application.findUniqueOrThrow({
        where: { id: a.id },
      })
      check(
        Array.isArray(row.warnings) && row.warnings.length === 0,
        `warnings ${JSON.stringify(row.warnings)}`,
      )
      const res = await bulk(
        new Request("http://localhost/api/applications/bulk-status", {
          method: "POST",
          body: JSON.stringify({ ids: [a.id], status: "offer" }),
        }),
      )
      check((await res.json()).updated === 1, "bulk skipped the row")
      return "updated 1"
    },
  )

  // ---- the inbox (Task 8), real handlers on the real database
  await step(
    "a reply that came before 'Mark applied' is picked up as the first reply when applied is recorded",
    async () => {
      const { markApplied } = await import("../src/lib/apply/applied")
      const a = await packet("prepared", null)
      const out = await recordMail(
        mail(
          a,
          "<before-click@mail.example>",
          "We would like to schedule an interview",
        ),
        deps,
      )
      check(
        out.kind === "stored" &&
          out.applied === null &&
          out.firstReply === false,
        JSON.stringify(out),
      )
      const click = new Date("2026-12-16T11:00:00Z")
      await markApplied(a.id, () => click)
      const row = await prisma.application.findUniqueOrThrow({
        where: { id: a.id },
      })
      check(
        row.status === "applied" &&
          row.firstReplyAt?.getTime() === click.getTime(),
        `${row.status} ${row.firstReplyAt?.toISOString()}`,
      )
      return "first reply = the day applied was recorded"
    },
  )

  await step(
    "GET /api/inbox groups real events; assign, accept and dismiss work through the real routes",
    async () => {
      const { GET: inbox } = await import("../src/app/api/inbox/route")
      const { POST: assignRoute } = await import(
        "../src/app/api/inbox/[id]/assign/route"
      )
      const { POST: acceptRoute } = await import(
        "../src/app/api/inbox/[id]/accept/route"
      )
      const { POST: dismissRoute } = await import(
        "../src/app/api/inbox/[id]/dismiss/route"
      )
      const target = await packet("applied", day(5))
      // A mail that names nobody, then a suggestion on another packet.
      const lost = await recordMail(
        {
          ...mail(
            target,
            "<unmatched-inbox@mail.example>",
            "We would like to schedule an interview PRIVATE-INBOX",
          ),
          to: ["nobody@elsewhere.example"],
        },
        deps,
      )
      check(
        lost.kind === "stored" && lost.applicationId === null,
        JSON.stringify(lost),
      )
      const other = await packet("applied", day(5))
      await recordMail(
        mail(other, "<sugg-inbox@mail.example>", "We are not moving forward"),
        deps,
      )
      let body = await (await inbox(new Request("http://localhost/"))).json()
      check(
        Array.isArray(body.unmatched) &&
          body.unmatched.some((r: { subject: string }) =>
            r.subject.includes("PRIVATE-INBOX"),
          ),
        "unmatched missing",
      )
      check(
        body.top.some(
          (r: { class: string; canAccept: boolean }) =>
            r.class === "rejection" && r.canAccept,
        ),
        "rejection not on top with accept",
      )
      check(
        !JSON.stringify(body).includes("messageId") &&
          !JSON.stringify(body).includes("<unmatched-inbox"),
        "message id leaked",
      )
      check(
        body.applications.some((a: { id: string }) => a.id === target.id),
        "packet not listed",
      )
      const ev = body.unmatched.find((r: { subject: string }) =>
        r.subject.includes("PRIVATE-INBOX"),
      )
      const ctx = (id: string) => ({ params: Promise.resolve({ id }) })
      const post = (b?: unknown) =>
        new Request("http://localhost/x", {
          method: "POST",
          headers: { "x-tailr-action": "sync" },
          body: b === undefined ? undefined : JSON.stringify(b),
        })
      const noHeader = await assignRoute(
        new Request("http://localhost/x", {
          method: "POST",
          body: JSON.stringify({ applicationId: "a" }),
        }),
        ctx(ev.id),
      )
      check(noHeader.status === 403, `no header ${noHeader.status}`)
      const bad = await assignRoute(post({ applicationId: "../x" }), ctx(ev.id))
      check(bad.status === 400, `bad body ${bad.status}`)
      const assigned = await assignRoute(
        post({ applicationId: target.id }),
        ctx(ev.id),
      )
      const aj = await assigned.json()
      check(
        assigned.status === 200 && aj.status === "interview",
        JSON.stringify(aj),
      )
      check((await statusOf(target.id)) === "interview", "status not set")
      check(
        (await assignRoute(post({ applicationId: target.id }), ctx(ev.id)))
          .status === 409,
        "assigned twice",
      )
      check(
        (await assignRoute(post({ applicationId: target.id }), ctx("nope")))
          .status === 404,
        "unknown event",
      )
      body = await (await inbox(new Request("http://localhost/"))).json()
      const sug = body.suggestions.find(
        (r: { applicationId: string }) => r.applicationId === other.id,
      )
      const first = await acceptRoute(post(), ctx(sug.id))
      check(
        first.status === 200 && (await first.json()).changed === true,
        "accept",
      )
      const again = await acceptRoute(post(), ctx(sug.id))
      check(
        again.status === 200 && (await again.json()).alreadyResolved === true,
        "accept again",
      )
      check((await statusOf(other.id)) === "rejected", "not rejected")
      const third = await packet("applied", day(5))
      await recordMail(
        mail(third, "<sugg2-inbox@mail.example>", "We are not moving forward"),
        deps,
      )
      const evt = await prisma.emailEvent.findUniqueOrThrow({
        where: { messageId: "<sugg2-inbox@mail.example>" },
      })
      check(
        (await (await dismissRoute(post(), ctx(evt.id))).json()).dismissed ===
          true,
        "dismiss",
      )
      check(
        (await acceptRoute(post(), ctx(evt.id))).status === 200,
        "accept after dismiss is the already-answered 200",
      )
      check(
        (await statusOf(third.id)) === "applied",
        "dismissed suggestion applied",
      )
      const fourth = await packet("applied", day(5))
      await recordMail(
        mail(fourth, "<sugg3-inbox@mail.example>", "We are not moving forward"),
        deps,
      )
      const ev4 = await prisma.emailEvent.findUniqueOrThrow({
        where: { messageId: "<sugg3-inbox@mail.example>" },
      })
      await prisma.application.update({
        where: { id: fourth.id },
        data: { status: "offer" },
      })
      const nf = await acceptRoute(post(), ctx(ev4.id))
      check(
        nf.status === 409 && (await nf.json()).error === "not_forward",
        `not_forward ${nf.status}`,
      )
      body = await (await inbox(new Request("http://localhost/"))).json()
      check(
        !body.suggestions.some((r: { id: string }) => r.id === ev4.id),
        "a suggestion that is not forward is still offered",
      )
      return "grouped, assigned, accepted, dismissed, not_forward 409"
    },
  )

  // ---- insights (Task 9), the real route on the real database
  await step(
    "insights: a reply before 'Mark applied', pending and dismissed suggestions, an accepted one, no_response, a packet never applied",
    async () => {
      const { GET: insights } = await import("../src/app/api/insights/route")
      const { markApplied } = await import("../src/lib/apply/applied")
      const SRC = "ins-e2e"
      const insPacket = async (status: string, appliedAt: Date | null) => {
        const a = await packet(status, appliedAt)
        await prisma.jobPosting.update({
          where: { id: a.jobId },
          data: { source: SRC, ats: "ins-ats" },
        })
        return a
      }
      const reply = (
        a: { id: string },
        id: string,
        subject: string,
        at: Date,
      ) => recordMail({ ...mail(a, id, subject), receivedAt: at }, deps)
      const INVITE = "We would like to schedule an interview"
      const REJECT = "We are not moving forward"

      // P1: applied 20 days ago, an interview invitation 3 days after (applied by a rule).
      const p1 = await insPacket("applied", day(20))
      await reply(p1, "<ins-1@mail.example>", INVITE, day(17))
      // P2: a reply BEFORE "Mark applied" (15 days ago), then marked applied 10 days ago.
      const p2 = await insPacket("prepared", null)
      await reply(p2, "<ins-2@mail.example>", INVITE, day(15))
      await markApplied(p2.id, () => day(10))
      // P3: a rejection that is only suggested (pending), 2 days after applying.
      const p3 = await insPacket("applied", day(20))
      await reply(p3, "<ins-3@mail.example>", REJECT, day(18))
      // P4: a rejection the owner accepted.
      const p4 = await insPacket("applied", day(20))
      await reply(p4, "<ins-4@mail.example>", REJECT, day(18))
      const ev4 = await prisma.emailEvent.findUniqueOrThrow({
        where: { messageId: "<ins-4@mail.example>" },
      })
      await resolveMod.acceptSuggestion(ev4.id, () => NOW)
      // P5: no reply, marked no_response by the owner.
      const p5 = await insPacket("applied", day(20))
      await prisma.application.update({
        where: { id: p5.id },
        data: { status: "no_response", manualStatusAt: NOW },
      })
      // P6: never applied to, but mail names it.
      const p6 = await insPacket("prepared", null)
      await reply(p6, "<ins-6@mail.example>", INVITE, day(5))
      // P7: a rejection suggestion that was dismissed (4 days after applying).
      const p7 = await insPacket("applied", day(20))
      await reply(p7, "<ins-7@mail.example>", REJECT, day(16))
      const ev7 = await prisma.emailEvent.findUniqueOrThrow({
        where: { messageId: "<ins-7@mail.example>" },
      })
      await resolveMod.dismissSuggestion(ev7.id, () => NOW)

      const res = await insights(
        new Request("http://localhost/api/insights?dimension=source"),
      )
      const body = await res.json()
      const row = body.dimensions.source.find(
        (r: { key: string }) => r.key === SRC,
      )
      check(row, "no row for the source")
      // P6 is not counted at all; the other six are applied.
      check(row.applied === 6, `applied ${row.applied}`)
      check(row.replied === 5, `replied ${row.replied} (P1, P2, P3, P4, P7)`)
      check(
        row.interviews === 1,
        `interviews ${row.interviews} (only P1: P2's invitation came before it was applied)`,
      )
      check(
        row.rejections === 1,
        `rejections ${row.rejections} (only the accepted one)`,
      )
      check(row.offers === 0, `offers ${row.offers}`)
      check(row.noResponse === 1, `noResponse ${row.noResponse}`)
      // Days: P1 3, P3 2, P4 2, P7 4 (P2's reply was before the applied date: not measured).
      check(row.daysSample === 4, `daysSample ${row.daysSample}`)
      check(
        row.medianDaysToFirstReply === 2.5,
        `median ${row.medianDaysToFirstReply}`,
      )
      check(row.lowSample === true, "a group of 6 must be 'not enough data'")
      return "applied 6, replied 5, interviews 1, rejections 1, no_response 1, median 2.5 days over 4"
    },
  )

  await step(
    "insights: a corrected spoof stops counting, hand-set statuses count, a pre-applied invitation counts after you accept it",
    async () => {
      const { GET: insights } = await import("../src/app/api/insights/route")
      const { PUT: putStatus } = await import(
        "../src/app/api/applications/[id]/route"
      )
      const { markApplied } = await import("../src/lib/apply/applied")
      const SRC = "ins-e2e-history"
      const insPacket = async (status: string, appliedAt: Date | null) => {
        const a = await packet(status, appliedAt)
        await prisma.jobPosting.update({
          where: { id: a.jobId },
          data: { source: SRC, ats: "ins-ats" },
        })
        return a
      }
      const put = async (id: string, status: string) => {
        const res = await putStatus(
          new Request(`http://localhost/api/applications/${id}`, {
            method: "PUT",
            body: JSON.stringify({ status }),
          }),
          { params: Promise.resolve({ id }) },
        )
        check(res.status === 200, `PUT ${status} ${res.status}`)
      }
      const INVITE = "We would like to schedule an interview"

      // F: a spoofed invitation applied an interview; the owner corrects it back.
      const pf = await insPacket("applied", day(20))
      await recordMail(
        { ...mail(pf, "<hist-f@mail.example>", INVITE), receivedAt: day(17) },
        deps,
      )
      check((await statusOf(pf.id)) === "interview", "the spoof did not apply")
      await put(pf.id, "applied")
      const fRow = await prisma.application.findUniqueOrThrow({
        where: { id: pf.id },
      })
      check(fRow.firstReplyAt === null, "firstReplyAt not cleared")
      const fEvent = await prisma.emailEvent.findUniqueOrThrow({
        where: { messageId: "<hist-f@mail.example>" },
      })
      check(fEvent.effect === "reverted", `F event effect ${fEvent.effect}`)
      // The same message again (a duplicate sync) does not bring it back.
      await recordMail(
        { ...mail(pf, "<hist-f@mail.example>", INVITE), receivedAt: day(17) },
        deps,
      )
      check(
        (
          await prisma.emailEvent.findUniqueOrThrow({
            where: { messageId: "<hist-f@mail.example>" },
          })
        ).effect === "reverted",
        "a duplicate revived the event",
      )

      // G: statuses set by hand: an interview, and a rejection told on a call.
      const pg1 = await insPacket("applied", day(20))
      await put(pg1.id, "interview")
      const pg2 = await insPacket("applied", day(20))
      await put(pg2.id, "rejected")

      // B: an invitation before "Mark applied" becomes a suggestion; accepted, it counts.
      const pb = await insPacket("prepared", null)
      await recordMail(
        { ...mail(pb, "<hist-b@mail.example>", INVITE), receivedAt: day(15) },
        deps,
      )
      await markApplied(pb.id, () => day(10))
      const bEvent = await prisma.emailEvent.findUniqueOrThrow({
        where: { messageId: "<hist-b@mail.example>" },
      })
      check(
        bEvent.effect === "suggested" && bEvent.resolution === "pending",
        `B event ${bEvent.effect}/${bEvent.resolution}`,
      )
      const before = await insights(
        new Request("http://localhost/api/insights?dimension=source"),
      )
      const beforeRow = (await before.json()).dimensions.source.find(
        (r: { key: string }) => r.key === SRC,
      )
      check(
        beforeRow.interviews === 1,
        `before accepting: interviews ${beforeRow.interviews} (only G1)`,
      )
      await resolveMod.acceptSuggestion(bEvent.id, () => NOW)

      // H: interview, then offer, both set by hand: one packet counts once in each.
      const ph = await insPacket("applied", day(20))
      await put(ph.id, "interview")
      await put(ph.id, "offer")

      const res = await insights(
        new Request("http://localhost/api/insights?dimension=source"),
      )
      const row = (await res.json()).dimensions.source.find(
        (r: { key: string }) => r.key === SRC,
      )
      // Hand-counted: F, G1, G2, B, H are applied (5).
      check(row.applied === 5, `applied ${row.applied}`)
      // Only B has a reply that is still a reply (F's was corrected away).
      check(row.replied === 1, `replied ${row.replied}`)
      // G1, B (accepted), H count as interviews; F (corrected) and G2 do not.
      check(row.interviews === 3, `interviews ${row.interviews}`)
      check(row.offers === 1, `offers ${row.offers} (H)`)
      check(row.rejections === 1, `rejections ${row.rejections} (G2)`)
      check(row.noResponse === 0, `noResponse ${row.noResponse}`)
      // B's reply came before the applied date: not measured.
      check(row.daysSample === 0, `daysSample ${row.daysSample}`)
      return "F spoof corrected 0, G hand-set 1 interview + 1 rejection, B accepted 1, H interview and offer once each: applied 5, replied 1, interviews 3, offers 1, rejections 1"
    },
  )

  await step(
    "history attacks: corrections revert hand-set rows too, bulk and concurrent changes stay true (14 attacks)",
    async () => {
      const { GET: insights } = await import("../src/app/api/insights/route")
      const { PUT: putStatus } = await import(
        "../src/app/api/applications/[id]/route"
      )
      const { POST: bulk } = await import(
        "../src/app/api/applications/bulk-status/route"
      )
      const { markApplied } = await import("../src/lib/apply/applied")
      const SRC = "ins-e2e-corr"
      const INVITE = "We would like to schedule an interview"
      const ACK = "Thank you for applying"
      const insPacket = async (
        status: string,
        appliedAt: Date | null,
        source = SRC,
      ) => {
        const a = await packet(status, appliedAt)
        await prisma.jobPosting.update({
          where: { id: a.jobId },
          data: { source, ats: "ins-ats" },
        })
        return a
      }
      const put = async (id: string, status: string) => {
        const res = await putStatus(
          new Request(`http://localhost/api/applications/${id}`, {
            method: "PUT",
            body: JSON.stringify({ status }),
          }),
          { params: Promise.resolve({ id }) },
        )
        check(res.status === 200, `PUT ${status} ${res.status}`)
      }
      const bulkSet = async (ids: string[], status: string) => {
        const res = await bulk(
          new Request("http://localhost/api/applications/bulk-status", {
            method: "POST",
            body: JSON.stringify({ ids, status }),
          }),
        )
        check(res.status === 200, `bulk ${status} ${res.status}`)
      }
      const live = async (id: string) =>
        (
          await prisma.statusChange.findMany({
            where: { applicationId: id, reverted: false },
            orderBy: { createdAt: "asc" },
          })
        ).map((r) => `${r.source}:${r.status}`)
      const has = (rows: string[], status: string) =>
        rows.some((r) => r.endsWith(`:${status}`))
      const send = (a: { id: string }, id: string, subject: string, at: Date) =>
        recordMail({ ...mail(a, id, subject), receivedAt: at }, deps)
      const results: Record<string, boolean> = {}

      // a: a valid acknowledgement and a spoofed interview; the owner sets "acknowledged".
      const pa = await insPacket("applied", day(20), "ins-e2e-a")
      await send(pa, "<att-a1@mail.example>", ACK, day(18))
      await send(pa, "<att-a2@mail.example>", INVITE, day(17))
      await put(pa.id, "acknowledged")
      const ra = await live(pa.id)
      results.a = has(ra, "acknowledged") && !has(ra, "interview")

      // b: after reverting the spoof, a real invitation is accepted and counts.
      const pb = await insPacket("applied", day(20), "ins-e2e-b")
      await send(pb, "<att-b1@mail.example>", INVITE, day(17))
      await put(pb.id, "applied")
      await send(pb, "<att-b2@mail.example>", INVITE, day(10))
      const evb = await prisma.emailEvent.findUniqueOrThrow({
        where: { messageId: "<att-b2@mail.example>" },
      })
      await resolveMod.acceptSuggestion(evb.id, () => NOW)
      const rb = await live(pb.id)
      results.b = has(rb, "interview") && !rb.includes("owner:interview")

      // c: interview by mail, an offer accepted, the owner back to interview.
      const pc = await insPacket("applied", day(20), "ins-e2e-c")
      await send(pc, "<att-c1@mail.example>", INVITE, day(17))
      await send(
        pc,
        "<att-c2@mail.example>",
        "Pleased to offer you the position",
        day(10),
      )
      const evc = await prisma.emailEvent.findUniqueOrThrow({
        where: { messageId: "<att-c2@mail.example>" },
      })
      if (evc.effect === "suggested") {
        await resolveMod.acceptSuggestion(evc.id, () => NOW)
      }
      await put(pc.id, "interview")
      results.c = !has(await live(pc.id), "offer")

      // d, d2: mistaken hand-set statuses put right.
      const pd = await insPacket("applied", day(20), "ins-e2e-d")
      await put(pd.id, "offer")
      await put(pd.id, "applied")
      results.d = !has(await live(pd.id), "offer")
      const pd2 = await insPacket("applied", day(20), "ins-e2e-d")
      await put(pd2.id, "interview")
      await put(pd2.id, "acknowledged")
      results.d2 = !has(await live(pd2.id), "interview")

      // e, e2: a mistaken bulk "rejected" over 200 packets, then a bulk correction.
      const bulkIds: string[] = []
      for (let i = 0; i < 200; i++) {
        bulkIds.push((await insPacket("applied", day(20), "ins-e2e-bulk")).id)
      }
      await bulkSet(bulkIds, "rejected")
      const rejected = await prisma.statusChange.count({
        where: {
          applicationId: { in: bulkIds },
          status: "rejected",
          reverted: false,
        },
      })
      results.e = rejected === 200
      await bulkSet(bulkIds, "acknowledged")
      const still = await prisma.statusChange.count({
        where: {
          applicationId: { in: bulkIds },
          status: "rejected",
          reverted: false,
        },
      })
      const bulkRow = (
        await (
          await insights(
            new Request("http://localhost/api/insights?dimension=source"),
          )
        ).json()
      ).dimensions.source.find((r: { key: string }) => r.key === "ins-e2e-bulk")
      results.e2 =
        still === 0 && bulkRow.rejections === 0 && bulkRow.applied === 200

      // f: the spoof sent again after the revert does not come back.
      await send(pa, "<att-a2@mail.example>", INVITE, day(17))
      const evf = await prisma.emailEvent.findUniqueOrThrow({
        where: { messageId: "<att-a2@mail.example>" },
      })
      results.f =
        evf.effect === "reverted" && !has(await live(pa.id), "interview")

      // g: Mark applied racing an invitation: no invitation is left doing nothing.
      let g = true
      for (let i = 0; i < 8; i++) {
        const pg = await insPacket("prepared", null, "ins-e2e-g")
        await Promise.all([
          markApplied(pg.id, () => new Date(NOW.getTime() - 1000)),
          send(pg, `<att-g${i}@mail.example>`, INVITE, day(1)),
        ])
        const ev = await prisma.emailEvent.findUniqueOrThrow({
          where: { messageId: `<att-g${i}@mail.example>` },
        })
        if (ev.effect === "none") g = false
      }
      results.g = g

      // h: accepting racing the owner moving back: the status and the history agree.
      let h = true
      for (let i = 0; i < 8; i++) {
        const ph = await insPacket("applied", day(20), "ins-e2e-h")
        await send(
          ph,
          `<att-h${i}@mail.example>`,
          "We regret to inform you. Unfortunately we are not moving forward",
          day(1),
        )
        const ev = await prisma.emailEvent.findUniqueOrThrow({
          where: { messageId: `<att-h${i}@mail.example>` },
        })
        await Promise.all([
          resolveMod.acceptSuggestion(ev.id, () => NOW),
          put(ph.id, "acknowledged"),
        ])
        const st = await statusOf(ph.id)
        const rows = await live(ph.id)
        if (has(rows, "rejected") !== (st === "rejected")) h = false
      }
      results.h = h

      // i: 20 concurrent PUTs to the same status leave one live row.
      const pi = await insPacket("applied", day(20), "ins-e2e-i")
      await Promise.all(
        Array.from({ length: 20 }, () => put(pi.id, "interview")),
      )
      results.i =
        (await live(pi.id)).filter((r) => r === "owner:interview").length === 1

      // k: a mail interview and the owner's own for the same outcome count once.
      const pk = await insPacket("applied", day(20), "ins-e2e-k")
      await send(pk, "<att-k@mail.example>", INVITE, day(17))
      await put(pk.id, "interview")
      const kRow = (
        await (
          await insights(
            new Request("http://localhost/api/insights?dimension=source"),
          )
        ).json()
      ).dimensions.source.find((r: { key: string }) => r.key === "ins-e2e-k")
      results.k = kRow.interviews === 1

      // l: a mail interview, then the owner withdraws: the interview happened.
      const pl = await insPacket("applied", day(20), "ins-e2e-l")
      await send(pl, "<att-l@mail.example>", INVITE, day(17))
      await put(pl.id, "withdrawn")
      results.l = has(await live(pl.id), "interview")

      // l2: a spoofed interview corrected with no_response: not an interview, not a reply.
      const pl2 = await insPacket("applied", day(20), "ins-e2e-l2")
      await send(pl2, "<att-l2@mail.example>", INVITE, day(17))
      await put(pl2.id, "no_response")
      const l2 = await prisma.application.findUniqueOrThrow({
        where: { id: pl2.id },
      })
      results.l2 =
        !has(await live(pl2.id), "interview") && l2.firstReplyAt === null

      const failed = Object.entries(results).filter(([, ok]) => !ok)
      check(
        failed.length === 0,
        `attacks that broke it: ${failed.map(([k]) => k).join(", ")}`,
      )
      check(Object.keys(results).length === 14, "not all 14 attacks ran")

      // Hand-counted insights over one group: a mistaken offer put right (0), an
      // interview that ended in a rejection (1 and 1), an offer replaced by a
      // rejection (1 rejection), a spoof corrected with no_response (0), a real
      // interview then withdrawn (1).
      const GROUP = "ins-e2e-corr"
      const c1 = await insPacket("applied", day(20), GROUP)
      await put(c1.id, "offer")
      await put(c1.id, "applied")
      const c2 = await insPacket("applied", day(20), GROUP)
      await put(c2.id, "interview")
      await put(c2.id, "rejected")
      const c3 = await insPacket("applied", day(20), GROUP)
      await put(c3.id, "offer")
      await put(c3.id, "rejected")
      const c4 = await insPacket("applied", day(20), GROUP)
      await send(c4, "<att-c4@mail.example>", INVITE, day(17))
      await put(c4.id, "no_response")
      const c5 = await insPacket("applied", day(20), GROUP)
      await send(c5, "<att-c5@mail.example>", INVITE, day(17))
      await put(c5.id, "withdrawn")
      const row = (
        await (
          await insights(
            new Request("http://localhost/api/insights?dimension=source"),
          )
        ).json()
      ).dimensions.source.find((r: { key: string }) => r.key === GROUP)
      check(row.applied === 5, `applied ${row.applied}`)
      check(row.replied === 1, `replied ${row.replied} (only c5)`)
      check(row.interviews === 2, `interviews ${row.interviews} (c2, c5)`)
      check(row.offers === 0, `offers ${row.offers}`)
      check(row.rejections === 2, `rejections ${row.rejections} (c2, c3)`)
      check(row.noResponse === 1, `noResponse ${row.noResponse} (c4)`)
      return "14 of 14 attacks held; corrections group: applied 5, replied 1, interviews 2, offers 0, rejections 2, no_response 1"
    },
  )

  await step(
    "lock order: Mark applied against a mail, and accept against an owner revert, in both orders, 20 trials each: no deadlock, a consistent end state, one live row",
    async () => {
      const { PUT: putStatus } = await import(
        "../src/app/api/applications/[id]/route"
      )
      const { markApplied } = await import("../src/lib/apply/applied")
      const INVITE = "We would like to schedule an interview"
      const REJECT =
        "We regret to inform you. Unfortunately we are not moving forward"
      const put = async (id: string, status: string) => {
        const res = await putStatus(
          new Request(`http://localhost/api/applications/${id}`, {
            method: "PUT",
            body: JSON.stringify({ status }),
          }),
          { params: Promise.resolve({ id }) },
        )
        check(res.status === 200, `PUT ${status} ${res.status}`)
      }
      // Both start at the same moment (a barrier); `aFirst` says which one is
      // released first. Any error, a Postgres deadlock (40P01) included, fails.
      const race = async (
        a: () => Promise<unknown>,
        b: () => Promise<unknown>,
        aFirst: boolean,
      ) => {
        let release = () => {}
        const gate = new Promise<void>((r) => {
          release = r
        })
        const first = aFirst ? a : b
        const second = aFirst ? b : a
        const done = [gate.then(first), gate.then(second)]
        release()
        const settled = await Promise.allSettled(done)
        for (const r of settled) {
          check(
            r.status === "fulfilled",
            `a racing writer failed: ${String((r as PromiseRejectedResult).reason).slice(0, 200)}`,
          )
        }
      }
      const liveRows = (id: string) =>
        prisma.statusChange.findMany({
          where: { applicationId: id, reverted: false },
        })
      const noDuplicates = (
        rows: { status: string; source: string; eventId: string | null }[],
      ) => {
        const keys = rows.map((r) => `${r.status}|${r.source}|${r.eventId}`)
        return new Set(keys).size === keys.length
      }
      let trials = 0
      for (const aFirst of [true, false]) {
        for (let i = 0; i < 20; i++) {
          trials += 2
          const tag = `${aFirst ? "a" : "b"}${i}`
          // Mark applied against mail effects (four mails of one packet at once,
          // so the narrow window is hit often).
          const pm = await packet("prepared", null)
          const ids = [0, 1, 2, 3].map(
            (k) => `<lock-m-${tag}-${k}@mail.example>`,
          )
          await race(
            () => markApplied(pm.id, () => new Date(NOW.getTime() - 1000)),
            () =>
              Promise.all(
                ids.map((id) =>
                  recordMail(
                    { ...mail(pm, id, INVITE), receivedAt: day(1) },
                    deps,
                  ),
                ),
              ),
            aFirst,
          )
          const events = await prisma.emailEvent.findMany({
            where: { messageId: { in: ids } },
          })
          const appM = await prisma.application.findUniqueOrThrow({
            where: { id: pm.id },
          })
          const rowsM = await liveRows(pm.id)
          check(appM.appliedAt !== null, `${tag}: not marked applied`)
          check(
            events.length === 4,
            `${tag}: ${events.length} of 4 mails stored`,
          )
          for (const ev of events) {
            // A repeated invitation changes nothing once the packet is at
            // "interview"; before that, "none" means the mail was lost.
            check(
              ev.effect !== "none" || appM.status === "interview",
              `${tag}: an invitation was left doing nothing (status ${appM.status})`,
            )
            check(
              ev.effect === "applied" ||
                ev.effect === "none" ||
                (ev.effect === "suggested" && ev.resolution === "pending"),
              `${tag}: inconsistent ${ev.effect}/${ev.resolution}/${appM.status}`,
            )
          }
          check(
            events.every((e) => e.effect !== "applied") ||
              rowsM.some(
                (r) => r.status === "interview" && r.source === "mail",
              ),
            `${tag}: an applied mail has no live row`,
          )
          check(noDuplicates(rowsM), `${tag}: a duplicate live row`)

          // Accept against an owner revert.
          const pa = await packet("applied", day(20))
          await recordMail(
            {
              ...mail(pa, `<lock-a-${tag}@mail.example>`, REJECT),
              receivedAt: day(1),
            },
            deps,
          )
          const sug = await prisma.emailEvent.findUniqueOrThrow({
            where: { messageId: `<lock-a-${tag}@mail.example>` },
          })
          check(sug.effect === "suggested", `${tag}: no suggestion made`)
          await race(
            () => resolveMod.acceptSuggestion(sug.id, () => NOW),
            () => put(pa.id, "acknowledged"),
            aFirst,
          )
          const st = await statusOf(pa.id)
          const rowsA = await liveRows(pa.id)
          const rejected = rowsA.some((r) => r.status === "rejected")
          check(
            rejected === (st === "rejected"),
            `${tag}: status ${st} but live rejected row ${rejected}`,
          )
          check(
            st === "rejected" || st === "acknowledged",
            `${tag}: status ${st}`,
          )
          check(noDuplicates(rowsA), `${tag}: a duplicate live row`)
        }
      }
      return `${trials} trials (20 per order, 2 races): no deadlock, consistent end states, no duplicate live row`
    },
  )

  await step(
    "packet writers: a client name and a secret in bullets, metrics and the variant summary never reach a prompt; no ingest.config.json means no model call",
    async () => {
      const { prepareApplication } = await import("../src/lib/apply/packet")
      const { writeSummary, writeCoverLetter, writeMotivation } = await import(
        "../src/lib/apply/writing"
      )
      const CLIENT = "Acme Insurance"
      const SECRET = "AKIAIOSFODNN7EXAMPLE"
      const prompts: string[] = []
      // A fake model that records everything it is sent. It answers badly the
      // first time, so that the retry prompts are built too.
      const attempts: Record<string, number> = {}
      const llm = (async (req: { system: string; user: string }) => {
        prompts.push(`${req.system}\n${req.user}`)
        attempts[req.system] = (attempts[req.system] ?? 0) + 1
        const first = attempts[req.system] === 1
        if (req.system.includes("summary paragraph")) {
          return { text: first ? "One." : "Backend engineer. Writes services." }
        }
        if (req.system.includes("cover letter")) {
          return { text: first ? "Too short." : "Dear Acme, ".repeat(5) }
        }
        return { text: null }
      }) as never
      const snapshot = {
        profile: {
          name: "Sara Bianchi",
          email: "sara@personal.example",
          phone: null,
          location: "Padova, Italy",
          summary: `Engineer who built platforms for ${CLIENT}.`,
          githubUrl: null,
          linkedinUrl: null,
          portfolioUrl: null,
        },
        skills: [],
        experiences: [
          {
            id: "e1",
            company: "Aperture",
            role: "Engineer",
            location: null,
            startDate: "2025-01-07",
            endDate: null,
            bullets: [
              {
                id: "b1",
                text: `Built pricing APIs for ${CLIENT} (key ${SECRET})`,
                skills: [],
                metric: `cut ${CLIENT} claim time by 40%`,
              },
            ],
          },
        ],
        projects: [],
        education: [],
      }
      const variant = await prisma.cvVariant.create({
        data: {
          name: "privacy-e2e",
          summary: `Engineer on ${CLIENT} platforms.`,
          skillOrder: [],
          experienceBulletIds: [],
          projectIds: [],
        },
      })
      const makeJob = async (n: number) => {
        const job = await prisma.jobPosting.create({
          data: {
            source: "privacy-e2e",
            externalId: `privacy-${n}`,
            url: `https://jobs.example/privacy-${n}`,
            company: "Acme",
            title: "Backend Engineer",
            description: "Acme builds payment tools. You write TypeScript.",
            dedupeKey: `privacy-${n}`,
          },
        })
        await prisma.jobScore.create({
          data: {
            jobId: job.id,
            score: 4.1,
            requirements: [
              {
                text: "TypeScript",
                must: true,
                covered: true,
                bulletId: "b1",
                evidence: `Built pricing APIs for ${CLIENT} (key ${SECRET})`,
              },
            ],
            blockers: [],
            signals: [],
            summary: "x",
            model: "fake",
          },
        })
        return job.id
      }
      const base = {
        snapshot: async () => snapshot,
        write: (w: never, sn: never) => writeSummary(w, sn, llm),
        letter: (w: never, sn: never) => writeCoverLetter(w, sn, llm),
        motivation: (w: never, sn: never) => writeMotivation(w, sn, llm),
        pdf: async () => undefined,
        env: { APPLICATION_MAILBOX: "saad@example.com" },
        outRoot: mkdtempSync(join(tmpdir(), "tailr-privacy-")),
        now: () => new Date("2026-12-16T12:00:00Z"),
      }
      try {
        const clean = await prepareApplication(
          await makeJob(1),
          { cvVariantId: variant.id },
          {
            ...base,
            ingestConfig: () => ({
              blockedClientNames: [CLIENT],
              orgCompanies: {},
              currentCompany: null,
              githubAccounts: [],
            }),
          } as never,
        )
        check(prompts.length >= 4, `only ${prompts.length} prompts captured`)
        const all = prompts.join("\n").toLowerCase()
        check(
          !all.includes(CLIENT.toLowerCase()),
          "the client name reached a prompt",
        )
        check(
          !all.includes(SECRET.toLowerCase()),
          "the secret reached a prompt",
        )
        check(
          clean.summaryText === `Engineer on ${CLIENT} platforms.` ||
            clean.summaryText === "Backend engineer. Writes services.",
          `summary ${clean.summaryText}`,
        )

        const before = prompts.length
        const missing = await prepareApplication(
          await makeJob(2),
          { cvVariantId: variant.id },
          {
            ...base,
            ingestConfig: () => {
              throw new Error("ingest.config.json not found")
            },
          } as never,
        )
        check(
          prompts.length === before,
          "the model was called without a blocklist",
        )
        check(
          missing.warnings.includes("ingest_config_missing"),
          `warnings ${JSON.stringify(missing.warnings)}`,
        )
        check(
          missing.summaryText === `Engineer on ${CLIENT} platforms.` &&
            missing.coverLetterText === "",
          "fallback summary and no letter expected",
        )
        return `${prompts.length} prompts, none with the name or the secret; no config: 0 calls, coded warning`
      } finally {
        rmSync(base.outRoot, { recursive: true, force: true })
      }
    },
  )

  await step(
    "insights: every dimension, nothing divided by zero, no bare percentage, a bad dimension is 400",
    async () => {
      const { GET: insights } = await import("../src/app/api/insights/route")
      const res = await insights(new Request("http://localhost/api/insights"))
      check(res.status === 200, `status ${res.status}`)
      const text = await res.text()
      const body = JSON.parse(text)
      check(
        JSON.stringify(Object.keys(body.dimensions)) ===
          JSON.stringify([
            "cvVariant",
            "searchProfile",
            "source",
            "ats",
            "tier",
            "country",
            "jobType",
          ]),
        "dimensions",
      )
      check(!/NaN|Infinity/.test(text), "NaN or Infinity in the answer")
      const applied = await prisma.application.count({
        where: { appliedAt: { not: null } },
      })
      check(
        body.overall.applied === applied,
        `overall ${body.overall.applied} vs ${applied}`,
      )
      for (const rows of Object.values(body.dimensions) as {
        applied: number
        lowSample: boolean
      }[][]) {
        for (const r of rows)
          check(r.lowSample === r.applied < 20, "lowSample is applied < 20")
      }
      check(
        !("replyRate" in body.overall) && !text.includes("Rate"),
        "a bare rate is in the answer",
      )
      const bad = await insights(
        new Request("http://localhost/api/insights?dimension=password"),
      )
      check(bad.status === 400, `bad dimension ${bad.status}`)
      return "all 7 dimensions, counts only"
    },
  )

  await step(
    "the migration applies on a database that already has data, and backfills NULL warnings",
    async () => {
      const dir = join(REPO, "prisma/migrations")
      const names = readdirSync(dir)
        .filter((n) => /^\d/.test(n))
        .sort()
      // The migration with the backfill; the ones before it build the old database,
      // it and the ones after it are applied on top of the data.
      const backfillAt = names.findIndex((n) =>
        n.includes("mail_effects_evidence"),
      )
      const newest = names[backfillAt]
      const adminUrl = process.env.DATABASE_URL as string
      const u = new URL(adminUrl)
      u.pathname = "/tailr_e2e_mig"
      const url = u.toString()
      u.pathname = "/postgres"
      const admin = new PrismaClient({
        datasources: { db: { url: u.toString() } },
      })
      const exec = (file: string) => {
        try {
          execFileSync(
            join(REPO, "node_modules/.bin/prisma"),
            ["db", "execute", "--file", file, "--url", url],
            { cwd: REPO, stdio: "pipe" },
          )
        } catch (err) {
          // Prisma's own words (SQL error), never the connection string.
          const e = err as { stderr?: Buffer; stdout?: Buffer }
          throw new Error(
            `${file.split("/").slice(-2).join("/")}: ${`${e.stderr ?? ""}${e.stdout ?? ""}`
              .replace(/postgresql:\/\/\S+/g, "<url>")
              .slice(0, 500)}`,
          )
        }
      }
      const tmp = mkdtempSync(join(tmpdir(), "tailr-mig-"))
      try {
        await admin.$executeRawUnsafe(
          'DROP DATABASE IF EXISTS "tailr_e2e_mig" WITH (FORCE)',
        )
        await admin.$executeRawUnsafe('CREATE DATABASE "tailr_e2e_mig"')
        for (const n of names.slice(0, backfillAt))
          exec(join(dir, n, "migration.sql"))
        const seed = join(tmp, "seed-old.sql")
        writeFileSync(
          seed,
          `INSERT INTO "JobPosting" (id, source, "externalId", url, company, title, description, "dedupeKey") VALUES ('j1','e2e','mig-1','https://x','Oldco','Eng','x','mig-1'), ('j2','e2e','mig-2','https://x','Oldco','Eng','x','mig-2'), ('j3','e2e','mig-3','https://x','Oldco','Eng','x','mig-3');
INSERT INTO "Application" (id, "jobId", alias) VALUES ('app-null','j1','old+alias1');
INSERT INTO "Application" (id, "jobId", alias, warnings) VALUES ('app-list','j2','old+alias2', ARRAY['Being prepared']);
UPDATE "Application" SET warnings = NULL WHERE id = 'app-null';
INSERT INTO "EmailEvent" (id, "messageId", folder, "receivedAt", "fromAddr", subject, snippet, class, confidence) VALUES ('ev-old','<old@x>','INBOX', now(), 'a@b', 's', 'n', 'interview_invite', 0.9);
`,
        )
        exec(seed)
        const historyAt = names.findIndex((n) => n.includes("status_change"))
        for (const n of names.slice(backfillAt, historyAt))
          exec(join(dir, n, "migration.sql"))
        // Old data for the status history: a mail that applied an interview, an
        // accepted rejection, a status set by hand, a dismissed suggestion, and a
        // packet still "prepared".
        const seed2 = join(tmp, "seed-history.sql")
        writeFileSync(
          seed2,
          `INSERT INTO "JobPosting" (id, source, "externalId", url, company, title, description, "dedupeKey") VALUES ('j4','e2e','mig-4','https://x','Oldco','Eng','x','mig-4'), ('j5','e2e','mig-5','https://x','Oldco','Eng','x','mig-5'), ('j6','e2e','mig-6','https://x','Oldco','Eng','x','mig-6'), ('j7','e2e','mig-7','https://x','Oldco','Eng','x','mig-7');
INSERT INTO "Application" (id, "jobId", alias, status) VALUES ('h-mail','j4','old+h1','interview'), ('h-acc','j5','old+h2','rejected'), ('h-hand','j6','old+h3','offer'), ('h-new','j7','old+h4','prepared');
UPDATE "Application" SET "manualStatusAt" = now() WHERE id = 'h-hand';
INSERT INTO "EmailEvent" (id, "messageId", folder, "receivedAt", "fromAddr", subject, snippet, class, confidence, "applicationId", effect) VALUES ('hev-1','<h1@x>','INBOX', now(), 'a@b', 's', 'n', 'interview_invite', 0.9, 'h-mail', 'applied');
INSERT INTO "EmailEvent" (id, "messageId", folder, "receivedAt", "fromAddr", subject, snippet, class, confidence, "applicationId", effect, resolution, "suggestedStatus") VALUES ('hev-2','<h2@x>','INBOX', now(), 'a@b', 's', 'n', 'rejection', 0.9, 'h-acc', 'suggested', 'accepted', 'rejected'), ('hev-3','<h3@x>','INBOX', now(), 'a@b', 's', 'n', 'rejection', 0.9, 'h-hand', 'suggested', 'dismissed', 'rejected');
`,
        )
        exec(seed2)
        for (const n of names.slice(historyAt))
          exec(join(dir, n, "migration.sql"))
        const db = new PrismaClient({ datasources: { db: { url } } })
        try {
          const rows = await db.$queryRawUnsafe<
            {
              id: string
              warnings: string[] | null
              manualStatusAt: Date | null
            }[]
          >(
            'SELECT id, warnings, "manualStatusAt" FROM "Application" ORDER BY id',
          )
          const byId = Object.fromEntries(rows.map((r) => [r.id, r]))
          check(
            Array.isArray(byId["app-null"].warnings) &&
              byId["app-null"].warnings?.length === 0,
            `null row: ${JSON.stringify(byId["app-null"].warnings)}`,
          )
          check(
            byId["app-list"].warnings?.[0] === "Being prepared",
            "existing list changed",
          )
          check(
            byId["app-null"].manualStatusAt === null,
            "manual mark invented",
          )
          const ev = await db.$queryRawUnsafe<Record<string, unknown>[]>(
            'SELECT "matchedBy", conflict, effect, resolution, "suggestedStatus", "resolvedAt" FROM "EmailEvent" WHERE id = \'ev-old\'',
          )
          check(
            ev[0].matchedBy === "none" &&
              ev[0].conflict === false &&
              ev[0].effect === "none" &&
              ev[0].resolution === "none" &&
              ev[0].suggestedStatus === null,
            JSON.stringify(ev[0]),
          )
          await db.$executeRawUnsafe(
            `INSERT INTO "Application" (id, "jobId", alias) VALUES ('app-new','j3','old+alias3')`,
          )
          const fresh = await db.$queryRawUnsafe<{ warnings: string[] }[]>(
            `SELECT warnings FROM "Application" WHERE id = 'app-new'`,
          )
          check(
            Array.isArray(fresh[0].warnings) && fresh[0].warnings.length === 0,
            "no default for new rows",
          )
          const hist = await db.$queryRawUnsafe<Record<string, unknown>[]>(
            'SELECT "applicationId", status, source, "eventId", reverted FROM "StatusChange" ORDER BY "applicationId"',
          )
          check(
            JSON.stringify(hist) ===
              JSON.stringify([
                {
                  applicationId: "h-acc",
                  status: "rejected",
                  source: "mail",
                  eventId: "hev-2",
                  reverted: false,
                },
                {
                  applicationId: "h-hand",
                  status: "offer",
                  source: "owner",
                  eventId: null,
                  reverted: false,
                },
                {
                  applicationId: "h-mail",
                  status: "interview",
                  source: "mail",
                  eventId: "hev-1",
                  reverted: false,
                },
              ]),
            `backfill: ${JSON.stringify(hist)}`,
          )
          const idx = await db.$queryRawUnsafe<{ indexname: string }[]>(
            `SELECT indexname FROM pg_indexes WHERE tablename = 'EmailEvent'`,
          )
          const have = idx.map((i) => i.indexname)
          for (const want of [
            "EmailEvent_applicationId_idx",
            "EmailEvent_receivedAt_idx",
            "EmailEvent_resolution_effect_idx",
          ]) {
            check(have.includes(want), `missing index ${want}`)
          }
        } finally {
          await db.$disconnect()
        }
        return `${newest} and the index migration: NULL backfilled, events defaulted, indexes there`
      } finally {
        rmSync(tmp, { recursive: true, force: true })
        await admin
          .$executeRawUnsafe(
            'DROP DATABASE IF EXISTS "tailr_e2e_mig" WITH (FORCE)',
          )
          .catch(() => {})
        await admin.$disconnect()
      }
    },
  )
}

// ------------------------------------------------------------ mail sync
// The sync loop against the real database with a fake mailbox (no network): the
// same messages twice, a changed UIDVALIDITY, two runs at once, and the command.

async function partMailSync() {
  const { prisma } = await import("../src/lib/prisma")
  const { syncMailbox } = await import("../src/lib/mail/sync")
  type Source = import("../src/lib/mail/imap").MailSource
  type Mail = import("../src/lib/mail/imap").RawMail
  const NOW = new Date("2026-12-16T12:00:00Z")
  const MAILBOX = "saad@example.com"
  const job = await prisma.jobPosting.create({
    data: {
      source: "e2e",
      externalId: "mail-sync-e2e",
      url: "https://jobs.example/sync",
      company: "Syncco",
      title: "Engineer",
      description: "x",
      dedupeKey: "mail-sync-e2e",
    },
  })
  const app = await prisma.application.create({
    data: {
      jobId: job.id,
      status: "applied",
      alias: "e2esync00000001",
      appliedAt: new Date("2026-12-10T09:00:00Z"),
    },
  })
  const mail = (uid: number, subject: string): Mail => ({
    uid,
    messageId: `<sync-${uid}@mail.example>`,
    receivedAt: new Date("2026-12-15T09:00:00Z"),
    from: "hr@mail.example",
    to: [`saad+${app.id}@example.com`],
    subject,
    text: "Hello",
  })
  const messages = [
    mail(1, "Thank you for applying"),
    mail(2, "We would like to schedule an interview PRIVATE-SUBJECT"),
    mail(3, "Newsletter"),
  ]
  const calls: number[] = []
  let validity = "100"
  const source: Source = {
    folders: () => ["INBOX"],
    uidValidity: async () => validity,
    // A server that always returns everything above the cursor.
    fetchSince: async (_f, last) => {
      calls.push(last)
      const mails = messages.filter((m) => m.uid > last)
      return {
        uidValidity: validity,
        mails,
        skipped: [],
        lastUid: mails.length > 0 ? mails[mails.length - 1].uid : last,
        more: false,
      }
    },
  }
  const deps = { source, now: () => NOW, mailbox: MAILBOX }

  await step(
    "sync stores each message once, applies the safe effects, saves the cursor",
    async () => {
      const out = await syncMailbox(deps)
      const f = out.folders[0]
      check(
        f.stored === 3 && f.matched === 3 && f.duplicates === 0,
        JSON.stringify(f),
      )
      const row = await prisma.application.findUniqueOrThrow({
        where: { id: app.id },
      })
      check(
        row.status === "interview" && row.firstReplyAt !== null,
        `${row.status}`,
      )
      const cursor = await prisma.mailSync.findUniqueOrThrow({
        where: { folder: "INBOX" },
      })
      check(
        cursor.lastUid === 3 && cursor.uidValidity === "100",
        JSON.stringify(cursor),
      )
      check(
        !JSON.stringify(out).includes("PRIVATE-SUBJECT"),
        "summary has mail text",
      )
      check(
        (await prisma.mailSync.count({
          where: { folder: "__sync_lock__" },
        })) === 0,
        "lock left behind",
      )
      return "3 stored, status interview, cursor 3"
    },
  )

  await step(
    "the same messages fetched again are duplicates and change nothing",
    async () => {
      // Put the packet back, then force the cursor back so everything is fetched again.
      await prisma.application.update({
        where: { id: app.id },
        data: { status: "applied", firstReplyAt: null },
      })
      await prisma.mailSync.update({
        where: { folder: "INBOX" },
        data: { lastUid: 0 },
      })
      const out = await syncMailbox(deps)
      const f = out.folders[0]
      check(f.stored === 0 && f.duplicates === 3, JSON.stringify(f))
      const row = await prisma.application.findUniqueOrThrow({
        where: { id: app.id },
      })
      check(
        row.status === "applied" && row.firstReplyAt === null,
        "an effect was applied twice",
      )
      check(
        (await prisma.emailEvent.count({
          where: { applicationId: app.id },
        })) === 3,
        "events duplicated",
      )
      return "3 duplicates, 3 events"
    },
  )

  await step(
    "an unchanged UIDVALIDITY reads from the cursor; a changed one starts over",
    async () => {
      calls.length = 0
      await syncMailbox(deps)
      check(calls[0] === 3, `cursor read from ${calls[0]}`)
      validity = "200"
      await syncMailbox(deps)
      check(calls[1] === 0, `after a change read from ${calls[1]}`)
      const cursor = await prisma.mailSync.findUniqueOrThrow({
        where: { folder: "INBOX" },
      })
      check(cursor.uidValidity === "200", `stored ${cursor.uidValidity}`)
      check(
        (await prisma.emailEvent.count({
          where: { applicationId: app.id },
        })) === 3,
        "events duplicated",
      )
      return "restart from 0, new validity stored"
    },
  )

  await step(
    "two runs at the same moment: one runs, the other is refused as busy",
    async () => {
      const slow: Source = {
        ...source,
        fetchSince: async (f, last) => {
          await new Promise((r) => setTimeout(r, 300))
          return source.fetchSince(f, last)
        },
      }
      const out = await Promise.allSettled([
        syncMailbox({ ...deps, source: slow }),
        syncMailbox({ ...deps, source: slow }),
      ])
      const statuses = out
        .map((o) => o.status)
        .sort()
        .join()
      check(statuses === "fulfilled,rejected", statuses)
      const rejected = out.find(
        (o) => o.status === "rejected",
      ) as PromiseRejectedResult
      check(rejected.reason?.code === "sync_busy", `${rejected.reason?.code}`)
      check(
        (await prisma.mailSync.count({
          where: { folder: "__sync_lock__" },
        })) === 0,
        "lock left behind",
      )
      return "1 ran, 1 sync_busy, lock released"
    },
  )

  await step(
    "a lock left by a crashed run is taken over once expired",
    async () => {
      await prisma.mailSync.create({
        data: {
          folder: "__sync_lock__",
          uidValidity: "2020-01-01T00:00:00.000Z|dead",
          lastUid: 0,
        },
      })
      await syncMailbox(deps)
      check(
        (await prisma.mailSync.count({
          where: { folder: "__sync_lock__" },
        })) === 0,
        "lock left behind",
      )
      return "taken over and released"
    },
  )

  await step(
    "npm run mail:sync with a missing setting fails with a coded message and no connection",
    async () => {
      const env = {
        ...process.env,
        IMAP_HOST: "",
        IMAP_USER: "u",
        IMAP_PASSWORD: "TOPSECRET-PW",
        APPLICATION_MAILBOX: MAILBOX,
      }
      let status = 0
      let stderr = ""
      try {
        execFileSync(
          join(REPO, "node_modules/.bin/tsx"),
          [join(REPO, "scripts/mail-sync.ts")],
          { env, cwd: REPO, stdio: "pipe" },
        )
      } catch (err) {
        const e = err as { status?: number; stderr?: Buffer }
        status = e.status ?? -1
        stderr = String(e.stderr ?? "")
      }
      check(status === 1, `exit ${status}`)
      check(
        stderr.includes("imap_env_missing") && stderr.includes("IMAP_HOST"),
        stderr,
      )
      check(!stderr.includes("TOPSECRET-PW"), "password printed")
      return "exit 1, names IMAP_HOST"
    },
  )
}

// ------------------------------------------------------------ the real server
// next start, bound to 127.0.0.1, against the throwaway database: the sync route
// is called over HTTP, as the page and a browser would. (Needs a build.)

// The newest modification time under a folder, tests excluded (they are not in
// the build).
function newestSourceTime(dir: string): number {
  let newest = 0
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (e.name === "__tests__" || /\.test\.[tj]sx?$/.test(e.name)) continue
    const full = join(dir, e.name)
    newest = Math.max(
      newest,
      e.isDirectory() ? newestSourceTime(full) : statSync(full).mtimeMs,
    )
  }
  return newest
}

async function partServer() {
  await step(
    "the real server (next start -H 127.0.0.1): the sync route refuses a request without its header or from another origin, answers a coded error when no mailbox is set, and is not reachable from another interface",
    async () => {
      const { prisma } = await import("../src/lib/prisma")
      const buildId = join(REPO, ".next", "BUILD_ID")
      if (!existsSync(buildId)) {
        throw new Error("no build: run npm run build first")
      }
      const newest = newestSourceTime(join(REPO, "src"))
      if (statSync(buildId).mtimeMs < newest) {
        throw new Error(
          "the build is older than src: run npm run build first (an old build would test old code)",
        )
      }
      const freePort = () =>
        new Promise<number>((resolve, reject) => {
          const probe = createServer()
          probe.once("error", reject)
          probe.listen(0, "127.0.0.1", () => {
            const addr = probe.address()
            probe.close(() => resolve((addr as { port: number }).port))
          })
        })
      const port = await freePort()
      const log: string[] = []
      const child = spawn(
        join(REPO, "node_modules/.bin/next"),
        ["start", "-H", "127.0.0.1", "-p", String(port)],
        {
          cwd: REPO,
          // The database is the throwaway one (process.env); no mail settings, so
          // the route cannot reach any mailbox.
          env: {
            ...process.env,
            APPLICATION_MAILBOX: "",
            IMAP_HOST: "",
            IMAP_USER: "",
            IMAP_PASSWORD: "",
          },
          stdio: ["ignore", "pipe", "pipe"],
        },
      )
      child.stdout.on("data", (d) => log.push(String(d)))
      child.stderr.on("data", (d) => log.push(String(d)))
      const base = `http://127.0.0.1:${port}`
      try {
        let up = false
        for (let i = 0; i < 100 && !up; i++) {
          try {
            await fetch(`${base}/api/inbox`)
            up = true
          } catch {
            await new Promise((r) => setTimeout(r, 300))
          }
        }
        check(up, `the server did not start: ${log.join("").slice(-300)}`)
        const post = (headers: Record<string, string>) =>
          fetch(`${base}/api/mail/sync`, { method: "POST", headers })

        const bare = await post({})
        check(bare.status === 403, `no header: ${bare.status}`)
        check(
          (await bare.json()).error === "action_header_required",
          "no header: not the coded refusal",
        )
        const foreign = await post({
          "x-tailr-action": "sync",
          origin: "https://evil.example",
        })
        check(foreign.status === 403, `foreign origin: ${foreign.status}`)
        // The global middleware answers before the route does.
        check(
          (await foreign.json()).error === "forbidden_origin",
          "foreign origin: not refused by the middleware",
        )
        // A same-origin browser request (what the page sends): through Next's
        // own x-forwarded-* headers, it must reach the sync, which says the
        // mailbox is not set: a coded error, not a refusal.
        const ok = await post({
          "x-tailr-action": "sync",
          origin: base,
          "sec-fetch-site": "same-origin",
        })
        const body = await ok.json()
        check(
          ok.status === 400 && body.error === "mailbox_env_missing",
          `with the header: ${ok.status} ${JSON.stringify(body).slice(0, 120)}`,
        )
        check(
          !JSON.stringify(body).includes("hunter") && !("folders" in body),
          "the answer holds more than a code",
        )
        // The global middleware (src/middleware.ts), on the real server. Node's
        // fetch cannot set Host, so these use node:http.
        const raw = (
          path: string,
          method: string,
          headers: Record<string, string>,
          body?: string,
        ) =>
          new Promise<{ status: number; text: string }>((resolve, reject) => {
            const req = httpRequest(
              { host: "127.0.0.1", port, path, method, headers },
              (res) => {
                let text = ""
                res.on("data", (c) => {
                  text += c
                })
                res.on("end", () =>
                  resolve({ status: res.statusCode ?? 0, text }),
                )
              },
            )
            req.on("error", reject)
            req.end(body)
          })
        const own = `127.0.0.1:${port}`
        const evil = { origin: "https://evil.example" }
        // A foreign Host (DNS rebinding) reads nothing, on a page or an API route.
        const rebind = await raw("/api/applications", "GET", {
          host: "evil.example",
        })
        check(
          rebind.status === 403 && !rebind.text.includes("["),
          `foreign Host GET: ${rebind.status} ${rebind.text.slice(0, 80)}`,
        )
        const rebindPage = await raw("/inbox", "GET", {
          host: `evil.example:${port}`,
        })
        check(
          rebindPage.status === 403,
          `foreign Host page: ${rebindPage.status}`,
        )
        // The same GET with the real Host works.
        const goodGet = await raw("/api/applications", "GET", { host: own })
        check(
          goodGet.status === 200,
          `GET with the real Host: ${goodGet.status}`,
        )
        // Cross-site writes: refused, before any route runs (and nothing is created).
        const before = await prisma.skill.count()
        const writes: [string, string, string][] = [
          ["POST", "/api/skills", JSON.stringify({ name: "COBOL (10 years)" })],
          [
            "PUT",
            "/api/applications/none",
            JSON.stringify({ status: "offer" }),
          ],
          ["POST", "/api/search-profiles/starters", "{}"],
          ["POST", "/api/jobs/discover", "{}"],
          ["POST", "/api/jobs/score", "{}"],
          ["POST", "/api/applications/bulk-status", "{}"],
        ]
        for (const [method, path, body] of writes) {
          const refused = await raw(
            path,
            method,
            { host: own, "content-type": "text/plain", ...evil },
            body,
          )
          check(
            refused.status === 403 && refused.text.includes("forbidden_origin"),
            `${method} ${path} from a foreign Origin: ${refused.status}`,
          )
          const crossSite = await raw(
            path,
            method,
            { host: own, "sec-fetch-site": "cross-site" },
            body,
          )
          check(
            crossSite.status === 403,
            `${method} ${path} cross-site: ${crossSite.status}`,
          )
        }
        check(
          (await prisma.skill.count()) === before,
          "a refused write created a skill",
        )
        // The same requests with no Origin (curl, the scripts) get through to the
        // route: a validation answer or 404, never the middleware's 403.
        const viaCurl = await raw(
          "/api/applications/bulk-status",
          "POST",
          { host: own, "content-type": "application/json" },
          "{}",
        )
        check(viaCurl.status === 400, `no Origin: ${viaCurl.status}`)
        const viaPage = await raw(
          "/api/applications/bulk-status",
          "POST",
          {
            host: own,
            "content-type": "application/json",
            origin: `http://${own}`,
            "sec-fetch-site": "same-origin",
          },
          "{}",
        )
        check(viaPage.status === 400, `same origin: ${viaPage.status}`)
        // CVE-2025-29927: a header that made old Next versions skip the middleware.
        // The routes check for themselves, so it changes nothing either way.
        const skipValues = [
          "src/middleware:src/middleware:src/middleware:src/middleware:src/middleware",
          "middleware",
          "pages/_middleware",
          "middleware:middleware:middleware:middleware:middleware",
        ]
        const skillsBefore = await prisma.skill.count()
        for (const value of skipValues) {
          const read = await raw("/api/applications", "GET", {
            host: "evil.example",
            "x-middleware-subrequest": value,
          })
          check(
            read.status === 403 && !read.text.includes("["),
            `x-middleware-subrequest ${value} on a GET: ${read.status}`,
          )
          const write = await raw(
            "/api/skills",
            "POST",
            {
              host: own,
              origin: "https://evil.example",
              "content-type": "text/plain",
              "x-middleware-subrequest": value,
            },
            JSON.stringify({ name: "COBOL (10 years)" }),
          )
          check(
            write.status === 403,
            `x-middleware-subrequest ${value} on a write: ${write.status}`,
          )
        }
        check(
          (await prisma.skill.count()) === skillsBefore,
          "a write with the skip header created a skill",
        )
        // The server listens on loopback only: another interface of this machine
        // does not answer.
        const others = Object.values(networkInterfaces())
          .flat()
          .filter((i) => i && i.family === "IPv4" && !i.internal)
          .map((i) => (i as { address: string }).address)
        for (const addr of others) {
          let reached = false
          try {
            await fetch(`http://${addr}:${port}/api/inbox`, {
              signal: AbortSignal.timeout(2000),
            })
            reached = true
          } catch {}
          check(!reached, `reachable on ${addr}`)
        }
        // TAILR_ALLOWED_HOSTS reaches the middleware of a running server: a second
        // server with one extra name answers it, and still refuses another.
        const port2 = await freePort()
        const second = spawn(
          join(REPO, "node_modules/.bin/next"),
          ["start", "-H", "127.0.0.1", "-p", String(port2)],
          {
            cwd: REPO,
            env: { ...process.env, TAILR_ALLOWED_HOSTS: "tailr.test" },
            stdio: ["ignore", "pipe", "pipe"],
          },
        )
        try {
          let up2 = false
          for (let i = 0; i < 100 && !up2; i++) {
            try {
              await fetch(`http://127.0.0.1:${port2}/api/inbox`)
              up2 = true
            } catch {
              await new Promise((r) => setTimeout(r, 300))
            }
          }
          check(up2, "the second server did not start")
          const viaPort2 = (host: string) =>
            new Promise<number>((resolve, reject) => {
              const req = httpRequest(
                {
                  host: "127.0.0.1",
                  port: port2,
                  path: "/api/applications",
                  method: "GET",
                  headers: { host },
                },
                (res) => {
                  res.resume()
                  resolve(res.statusCode ?? 0)
                },
              )
              req.on("error", reject)
              req.end()
            })
          const named = await viaPort2("tailr.test")
          check(named === 200, `an allowed extra host: ${named}`)
          const other = await viaPort2("evil.example")
          check(other === 403, `another host with the setting: ${other}`)
        } finally {
          second.kill("SIGTERM")
          await new Promise((r) => setTimeout(r, 500))
          if (second.exitCode === null) second.kill("SIGKILL")
        }
        return `403, 403, 400 mailbox_env_missing; TAILR_ALLOWED_HOSTS honoured; the x-middleware-subrequest skip header (4 forms) changes nothing; foreign Host and foreign-Origin writes 403, no-Origin writes reach the route; not reachable on ${others.length} other interface(s)`
      } finally {
        child.kill("SIGTERM")
        await new Promise((r) => setTimeout(r, 500))
        if (child.exitCode === null) child.kill("SIGKILL")
      }
    },
  )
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
      await partB()
      await partMail()
      await partServer()
      await partMailSync()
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
