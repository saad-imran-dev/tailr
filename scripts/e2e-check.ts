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
import { NextRequest } from "next/server"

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
        await listJobs(new NextRequest("http://x/api/jobs"))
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
      const res = await createStarters()
      const { created } = await res.json()
      check(created.length === 4, `starters ${JSON.stringify(created)}`)
      const profiles = await (await listProfiles()).json()
      const put = (id: string, body: unknown) =>
        updateProfile(
          new Request(`http://x/api/search-profiles/${id}`, {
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
      const again = await (await createStarters()).json()
      check(again.created.length === 0, "the starters were added twice")
      await prisma.companyPortal.create({
        data: { company: "Fixture Co", ats: "greenhouse", slug: "fixtureco" },
      })
      const res2 = await (
        await listJobs(new NextRequest("http://x/api/jobs"))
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
        await listJobs(new NextRequest("http://x/api/jobs"))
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
        await listJobs(new NextRequest("http://x/api/jobs?status=filtered_out"))
      ).json()
      check(
        filtered.jobs.length === 2,
        `filtered_out ${filtered.jobs.length} (the closed job and Remote - US)`,
      )
      const runs = await (await listRuns()).json()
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
          "Your interview with Globex: unfortunately we will not be offering you the position",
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
    "a late reply after no_response is recorded with the first reply, flagged, status kept",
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
        row.status === "no_response" && row.firstReplyAt !== null,
        "status or first reply wrong",
      )
      return "flagged lateReply"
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
