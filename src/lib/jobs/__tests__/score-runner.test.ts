import { beforeEach, describe, expect, it, vi } from "vitest"
import type { scoreJob } from "../fit"
import type { checkLive } from "../live"

type Row = Record<string, unknown> & {
  id: string
  status: string
  fetchedAt: Date
}

const { db, prismaMock, snapshotMock, assertReady } = vi.hoisted(() => {
  const db = {
    jobs: [] as Record<string, unknown>[],
    scores: new Map<string, Record<string, unknown>>(),
    findManyArgs: [] as unknown[],
    onRead: null as null | (() => void),
  }
  const prismaMock = {
    jobPosting: {
      findMany: vi.fn(async (args: any) => {
        db.findManyArgs.push(args)
        const rows = db.jobs
          .filter((j) => j.status === args.where.status)
          .sort(
            (a, b) =>
              (b.fetchedAt as Date).getTime() - (a.fetchedAt as Date).getTime(),
          )
          .slice(0, args.take)
          .map((j) => ({ ...j }))
        return rows
      }),
      updateMany: vi.fn(async (args: any) => {
        const row = db.jobs.find(
          (j) => j.id === args.where.id && j.status === args.where.status,
        )
        if (!row) return { count: 0 }
        Object.assign(row, args.data)
        return { count: 1 }
      }),
    },
    jobScore: {
      upsert: vi.fn(async (args: any) => {
        db.scores.set(args.where.jobId, {
          jobId: args.where.jobId,
          ...args.create,
        })
        return {}
      }),
    },
    // The interactive form: the callback gets the same client, and a failure
    // inside it puts back what it wrote.
    $transaction: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) => {
      const jobs = db.jobs.map((j) => ({ ...j }))
      const scores = new Map(db.scores)
      try {
        return await fn(prismaMock)
      } catch (err) {
        db.jobs.forEach((j, i) => Object.assign(j, jobs[i]))
        db.scores = scores
        throw err
      }
    }),
  }
  return {
    db,
    prismaMock,
    snapshotMock: vi.fn(async () => ({ marker: "snapshot" })),
    assertReady: vi.fn(async () => {}),
  }
})
vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }))
vi.mock("@/lib/profile-snapshot", () => ({ loadProfileSnapshot: snapshotMock }))
vi.mock("@/lib/readiness", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/readiness")>()),
  assertReady,
}))

import { ReadinessError } from "@/lib/readiness"
import {
  ScoreBusyError,
  formatSummary,
  runScoring,
  scoreNewJobs,
} from "../score-runner"

const NOW = new Date("2026-12-16T12:00:00Z")
const long = "x".repeat(400)

function job(id: string, over: Record<string, unknown> = {}) {
  return {
    id,
    status: "new",
    url: `https://boards.greenhouse.io/acme/jobs/${id}`,
    applyUrl: null,
    ats: "greenhouse",
    title: `Title ${id}`,
    company: "Acme",
    description: long,
    location: "Milan",
    postedAt: null,
    seenCount: 1,
    fetchedAt: new Date(
      NOW.getTime() - Number(id.replace(/\D/g, "") || 0) * 1000,
    ),
    liveStatus: "unknown",
    liveCheckedAt: null,
    filterReason: null,
    searchProfile: { id: "p1", minScore: 3 },
    ...over,
  }
}

const status = (id: string) => db.jobs.find((j) => j.id === id)?.status

const result = (over: Record<string, unknown> = {}) => ({
  score: 4,
  requirements: [
    {
      text: "TypeScript",
      must: true,
      kind: "skill",
      core: true,
      covered: true,
      bulletId: "b1",
      evidence: "Built it",
    },
  ],
  blockers: [] as string[],
  summary: "A role.",
  model: "claude-haiku-5-5",
  coreCount: 1,
  ...over,
})

type Score = typeof scoreJob
type Live = typeof checkLive
const fakeScore = (impl?: (j: { title: string }) => unknown) =>
  vi.fn(async (j: { title: string }) =>
    impl ? impl(j) : result(),
  ) as unknown as Score & ReturnType<typeof vi.fn>
const fakeLive = (state: "open" | "closed" | "unknown" = "open") =>
  vi.fn(async () => state) as unknown as Live & ReturnType<typeof vi.fn>

const deps = (o: { live?: Live; score?: Score } = {}) => ({
  live: o.live ?? fakeLive(),
  score: o.score ?? fakeScore(),
  now: () => NOW,
})

beforeEach(() => {
  vi.clearAllMocks()
  db.jobs = []
  db.scores = new Map()
  db.findManyArgs = []
  db.onRead = null
})

describe("scoreNewJobs liveness", () => {
  it("files a closed job as filtered_out 'closed' and never scores it", async () => {
    db.jobs = [job("j1")]
    const score = fakeScore()
    const out = await scoreNewJobs(
      {},
      deps({ live: fakeLive("closed"), score }),
    )
    expect(score).not.toHaveBeenCalled()
    expect(db.jobs[0]).toMatchObject({
      status: "filtered_out",
      filterReason: "closed",
      liveStatus: "closed",
      liveCheckedAt: NOW,
    })
    expect(db.scores.size).toBe(0)
    expect(out).toMatchObject({
      closed: 1,
      scored: 0,
      shortlisted: 0,
      errors: [],
    })
  })

  it("never closes a job on 'unknown' liveness", async () => {
    db.jobs = [job("j1")]
    const score = fakeScore()
    const out = await scoreNewJobs(
      {},
      deps({ live: fakeLive("unknown"), score }),
    )
    expect(score).toHaveBeenCalledTimes(1)
    expect(db.jobs[0]).toMatchObject({
      status: "shortlisted",
      liveStatus: "unknown",
      liveCheckedAt: NOW,
    })
    expect(out.closed).toBe(0)
  })

  it("checks liveness with the job's urls and ats", async () => {
    db.jobs = [job("j1", { applyUrl: "https://x.example.com/apply" })]
    const live = fakeLive()
    await scoreNewJobs({}, deps({ live }))
    expect(live).toHaveBeenCalledWith({
      url: "https://boards.greenhouse.io/acme/jobs/j1",
      applyUrl: "https://x.example.com/apply",
      ats: "greenhouse",
    })
  })
})

describe("scoreNewJobs status", () => {
  const run = async (j: Record<string, unknown>, r: unknown) => {
    db.jobs = [j]
    await scoreNewJobs({}, deps({ score: fakeScore(() => r) }))
    return status("j1")
  }

  it("shortlists a 4.0 with no blockers at minScore 3.0", async () => {
    expect(await run(job("j1"), result({ score: 4 }))).toBe("shortlisted")
  })

  it("keeps a 4.5 with one blocker as scored", async () => {
    expect(
      await run(
        job("j1"),
        result({ score: 4.5, blockers: ["Requires 5+ years"] }),
      ),
    ).toBe("scored")
  })

  it("shortlists at exactly minScore and scores just below it", async () => {
    expect(await run(job("j1"), result({ score: 3 }))).toBe("shortlisted")
    expect(
      await run(
        job("j1", { searchProfile: { id: "p", minScore: 3.5 } }),
        result({ score: 3.4 }),
      ),
    ).toBe("scored")
  })

  it("uses the minScore of the job's own profile", async () => {
    db.jobs = [
      job("j1", { searchProfile: { id: "a", minScore: 4 } }),
      job("j2", { searchProfile: { id: "b", minScore: 3 } }),
    ]
    await scoreNewJobs(
      {},
      deps({ score: fakeScore(() => result({ score: 3.5 })) }),
    )
    expect([status("j1"), status("j2")]).toEqual(["scored", "shortlisted"])
  })

  it("falls back to 3.0 when the profile was deleted", async () => {
    expect(
      await run(job("j1", { searchProfile: null }), result({ score: 3 })),
    ).toBe("shortlisted")
    expect(
      await run(job("j1", { searchProfile: null }), result({ score: 2.9 })),
    ).toBe("scored")
  })

  it("counts scored (shortlisted included) and shortlisted", async () => {
    db.jobs = [job("j1"), job("j2"), job("j3")]
    const out = await scoreNewJobs(
      {},
      deps({
        score: fakeScore((j) =>
          j.title === "Title j2" ? result({ score: 2 }) : result({ score: 4 }),
        ),
      }),
    )
    expect(out).toMatchObject({ scored: 3, shortlisted: 2, closed: 0 })
  })
})

describe("scoreNewJobs stores the score", () => {
  it("stores requirements with kind and core, blockers, ghost signals, summary and model", async () => {
    db.jobs = [
      job("j1", { description: "short", location: null, seenCount: 3 }),
    ]
    const score = fakeScore(() =>
      result({ score: 4, blockers: ["b"], summary: "S", model: "m" }),
    )
    await scoreNewJobs({}, deps({ score }))
    const signals = [
      "Listed on 3 or more boards",
      "Very short description",
      "No location",
    ]
    expect(db.scores.get("j1")).toMatchObject({
      score: 4,
      blockers: ["b"],
      signals,
      summary: "S",
      model: "m",
    })
    expect(db.scores.get("j1")?.requirements).toEqual(result().requirements)
    expect((db.scores.get("j1")?.requirements as any[])[0]).toMatchObject({
      kind: "skill",
      core: true,
    })
    // the model call got the posting, the snapshot, the same signals and now
    expect(score).toHaveBeenCalledWith(
      { title: "Title j1", company: "Acme", description: "short" },
      { marker: "snapshot" },
      signals,
      NOW,
    )
  })

  it("loads the profile snapshot once per run, with the languages", async () => {
    db.jobs = [job("j1"), job("j2")]
    await scoreNewJobs({}, deps())
    expect(snapshotMock).toHaveBeenCalledTimes(1)
    // Without the languages every "Fluent English" must-have reads as uncovered.
    expect(snapshotMock).toHaveBeenCalledWith({ includeLanguages: true })
  })
})

describe("scoreNewJobs flags a run where no job has a core item", () => {
  it("counts the scored jobs whose scoring honoured no core item", async () => {
    db.jobs = [job("j1"), job("j2"), job("j3"), job("j4")]
    const out = await scoreNewJobs(
      {},
      deps({
        score: fakeScore((j) =>
          result({ coreCount: j.title === "Title j1" ? 2 : 0 }),
        ),
      }),
    )
    expect(out.scored).toBe(4)
    expect(out.noCoreItems).toBe(3)
  })

  it("does not count closed or failed jobs", async () => {
    db.jobs = [job("j1"), job("j2")]
    const live = vi.fn(async (j: { url: string }) =>
      j.url.endsWith("/j1") ? "closed" : "open",
    ) as unknown as Live
    const out = await scoreNewJobs(
      {},
      deps({
        live,
        score: fakeScore(() => {
          throw new Error("boom")
        }),
      }),
    )
    expect(out.noCoreItems).toBe(0)
  })

  it("is shown in the printed summary", () => {
    expect(
      formatSummary({
        scored: 3,
        shortlisted: 1,
        closed: 0,
        shortDescriptions: 0,
        noCoreItems: 2,
        languagesMissing: 0,
        partialRequirements: 0,
        unjudgedRequirements: 0,
        shortlistedAbove4: 0,
        errors: [],
      }),
    ).toContain("Scored with no core item: 2")
  })
})

describe("scoreNewJobs reports language requirements it could not judge", () => {
  const unjudgedLanguage = {
    text: "Fluent English",
    must: true,
    kind: "language",
    core: false,
    covered: false,
    judged: false,
    bulletId: null,
    evidence: null,
    note: "Add your languages to judge language requirements",
  }

  it("counts the scored jobs that had a language requirement left unjudged", async () => {
    db.jobs = [job("j1"), job("j2"), job("j3")]
    const out = await scoreNewJobs(
      {},
      deps({
        score: fakeScore((j) =>
          result({
            requirements:
              j.title === "Title j2"
                ? [...result().requirements]
                : [
                    ...result().requirements,
                    unjudgedLanguage,
                    unjudgedLanguage,
                  ],
          }),
        ),
      }),
    )
    // two jobs, however many such lines each has
    expect(out.languagesMissing).toBe(2)
    expect(out.scored).toBe(3)
  })

  it("is zero when every language line was judged", async () => {
    db.jobs = [job("j1")]
    const out = await scoreNewJobs({}, deps())
    expect(out.languagesMissing).toBe(0)
  })

  it("does not count closed or failed jobs", async () => {
    db.jobs = [job("j1")]
    const out = await scoreNewJobs(
      {},
      deps({
        score: fakeScore(() => {
          throw new Error("boom")
        }),
      }),
    )
    expect(out.languagesMissing).toBe(0)
  })

  it("is shown in the printed summary", () => {
    expect(
      formatSummary({
        scored: 3,
        shortlisted: 1,
        closed: 0,
        shortDescriptions: 0,
        noCoreItems: 0,
        languagesMissing: 2,
        partialRequirements: 0,
        unjudgedRequirements: 0,
        shortlistedAbove4: 0,
        errors: [],
      }),
    ).toContain("Language requirements not judged (add your languages): 2")
  })
})

describe("scoreNewJobs counts for calibrating the first real run", () => {
  const req = (over: Record<string, unknown>) => ({
    text: "x",
    must: true,
    kind: "skill",
    core: false,
    covered: true,
    bulletId: null,
    evidence: null,
    ...over,
  })

  it("counts partly credited requirements, unjudged requirements and shortlisted jobs at 4.0 or more", async () => {
    db.jobs = [job("j1"), job("j2"), job("j3"), job("j4")]
    const out = await scoreNewJobs(
      {},
      deps({
        score: fakeScore((j) => {
          switch (j.title) {
            case "Title j1": // shortlisted, 4.5, one partial and one unjudged
              return result({
                score: 4.5,
                requirements: [
                  req({ credit: 0.5, partial: true }),
                  req({ judged: false, covered: false }),
                  req({}),
                ],
              })
            case "Title j2": // shortlisted at exactly 4.0, two partials (0.75 and 0.25)
              return result({
                score: 4,
                requirements: [
                  req({ credit: 0.75, partial: true }),
                  req({ credit: 0.25, partial: true, covered: false }),
                ],
              })
            case "Title j3": // shortlisted at 3.5: not 4.0 or more
              return result({ score: 3.5 })
            default: // scored (a blocker), 4.8: never counted as shortlisted
              return result({ score: 4.8, blockers: ["b"] })
          }
        }),
      }),
    )
    expect(out).toMatchObject({
      scored: 4,
      shortlisted: 3,
      shortlistedAbove4: 2,
      partialRequirements: 3,
      unjudgedRequirements: 1,
    })
  })

  it("counts a credit of exactly 0 or 1 as neither partial nor missing credit", async () => {
    db.jobs = [job("j1")]
    const out = await scoreNewJobs(
      {},
      deps({
        score: fakeScore(() =>
          result({
            requirements: [
              req({ credit: 1 }),
              req({ credit: 0, covered: false }),
              req({}),
            ],
          }),
        ),
      }),
    )
    expect(out.partialRequirements).toBe(0)
  })

  it("keeps the existing counters, and adds nothing for jobs that were closed or failed", async () => {
    db.jobs = [job("j1"), job("j2")]
    const live = vi.fn(async (j: { url: string }) =>
      j.url.endsWith("/j1") ? "closed" : "open",
    ) as unknown as Live
    const out = await scoreNewJobs(
      {},
      deps({
        live,
        score: fakeScore(() => {
          throw new Error("boom")
        }),
      }),
    )
    expect(out).toMatchObject({
      closed: 1,
      partialRequirements: 0,
      unjudgedRequirements: 0,
      shortlistedAbove4: 0,
      noCoreItems: 0,
    })
  })

  it("has the counters as numbers only, never text", async () => {
    db.jobs = [job("j1")]
    const out = await scoreNewJobs({}, deps())
    for (const key of [
      "partialRequirements",
      "unjudgedRequirements",
      "shortlistedAbove4",
      "noCoreItems",
    ] as const) {
      expect(typeof out[key]).toBe("number")
    }
  })
})

describe("scoreNewJobs scores each posting once", () => {
  it("scores only 'new' jobs, never scored, shortlisted, dismissed, applied or filtered_out", async () => {
    db.jobs = [
      job("j1"),
      job("j2", { status: "scored" }),
      job("j3", { status: "shortlisted" }),
      job("j4", { status: "dismissed" }),
      job("j5", { status: "applied" }),
      job("j6", { status: "filtered_out" }),
    ]
    const score = fakeScore()
    const live = fakeLive()
    await scoreNewJobs({}, deps({ live, score }))
    expect(score).toHaveBeenCalledTimes(1)
    expect(live).toHaveBeenCalledTimes(1)
    expect(db.jobs.map((j) => j.status)).toEqual([
      "shortlisted",
      "scored",
      "shortlisted",
      "dismissed",
      "applied",
      "filtered_out",
    ])
  })

  it("does not re-score on a repeat run", async () => {
    db.jobs = [job("j1"), job("j2")]
    const score = fakeScore(() => result({ score: 2 }))
    await scoreNewJobs({}, deps({ score }))
    const second = await scoreNewJobs({}, deps({ score }))
    expect(score).toHaveBeenCalledTimes(2)
    expect(second).toMatchObject({ scored: 0, shortlisted: 0, closed: 0 })
  })

  it("does not overwrite a job dismissed while it was being scored", async () => {
    db.jobs = [job("j1")]
    const live = vi.fn(async () => {
      const row = db.jobs[0]
      row.status = "dismissed"
      return "open" as const
    }) as unknown as Live
    const out = await scoreNewJobs({}, deps({ live }))
    expect(status("j1")).toBe("dismissed")
    expect(out).toMatchObject({ scored: 0, shortlisted: 0 })
    // the score is stored only when the status update matched
    expect(db.scores.size).toBe(0)
    expect(prismaMock.jobScore.upsert).not.toHaveBeenCalled()
  })

  it("writes the score and the status in one transaction", async () => {
    db.jobs = [job("j1")]
    await scoreNewJobs({}, deps())
    expect(prismaMock.$transaction).toHaveBeenCalledTimes(1)
    expect(db.scores.has("j1")).toBe(true)
    expect(status("j1")).toBe("shortlisted")
  })

  it("rolls the status back when the score cannot be written, and records one error", async () => {
    db.jobs = [job("j1")]
    prismaMock.jobScore.upsert.mockRejectedValueOnce(new Error("db down"))
    const out = await scoreNewJobs({}, deps())
    expect(status("j1")).toBe("new")
    expect(db.scores.size).toBe(0)
    expect(out).toMatchObject({ scored: 0, shortlisted: 0 })
    expect(out.errors).toHaveLength(1)
  })

  it("does not overwrite the stored score of a job another run already scored", async () => {
    db.jobs = [job("j1")]
    db.scores.set("j1", { jobId: "j1", score: 4.8 })
    // another run shortlisted it between our read and our write
    const live = vi.fn(async () => {
      db.jobs[0].status = "shortlisted"
      return "open" as const
    }) as unknown as Live
    await scoreNewJobs({}, deps({ live }))
    expect(db.scores.get("j1")).toEqual({ jobId: "j1", score: 4.8 })
  })
})

describe("scoreNewJobs failures and limits", () => {
  it("leaves a job whose scoring throws as new, adds one error line, and continues", async () => {
    db.jobs = [job("j1"), job("j2")]
    const score = fakeScore((j) => {
      if (j.title === "Title j1") throw new Error("Model output was cut off")
      return result()
    })
    const out = await scoreNewJobs({}, deps({ score }))
    expect(status("j1")).toBe("new")
    expect(status("j2")).toBe("shortlisted")
    expect(out.errors).toHaveLength(1)
    expect(out.errors[0]).toContain("j1")
    expect(out.errors[0]).toContain("Model output was cut off")
    expect(db.scores.has("j1")).toBe(false)
    expect(out.scored).toBe(1)
  })

  it("strips file paths and hostnames from the error line", async () => {
    db.jobs = [job("j1")]
    const score = fakeScore(() => {
      throw new Error(
        "Can't reach db.internal.example.com:5432 from /Users/saad/tailr/src/lib/jobs/score-runner.ts:103:7",
      )
    })
    const out = await scoreNewJobs({}, deps({ score }))
    expect(out.errors[0]).toBe(
      "Scoring failed for job j1: Can't reach [host] from [path]",
    )
    expect(out.errors[0]).not.toMatch(/saad|example|5432|score-runner/)
  })

  it("keeps job text out of the error line", async () => {
    db.jobs = [
      job("j1", {
        title: "Secret Title",
        company: "Secret Co",
        description: "SECRET-DESC",
      }),
    ]
    const score = fakeScore(() => {
      throw new Error("x".repeat(500))
    })
    const out = await scoreNewJobs({}, deps({ score }))
    for (const word of ["Secret Title", "Secret Co", "SECRET-DESC"]) {
      expect(out.errors.join("\n")).not.toContain(word)
    }
    expect(out.errors[0].length).toBeLessThan(300)
  })

  it("defaults to 40 jobs, newest first", async () => {
    db.jobs = Array.from({ length: 45 }, (_, i) => job(`j${i + 1}`))
    const score = fakeScore()
    await scoreNewJobs({}, deps({ score }))
    expect(score).toHaveBeenCalledTimes(40)
    expect((db.findManyArgs[0] as any).take).toBe(40)
    expect((db.findManyArgs[0] as any).orderBy).toEqual({ fetchedAt: "desc" })
    // j1 is the newest, j41 to j45 are the oldest and wait for the next run
    expect(status("j1")).toBe("shortlisted")
    expect(status("j40")).toBe("shortlisted")
    expect(status("j41")).toBe("new")
  })

  it("honours a limit", async () => {
    db.jobs = [job("j1"), job("j2"), job("j3")]
    const score = fakeScore()
    await scoreNewJobs({ limit: 2 }, deps({ score }))
    expect(score).toHaveBeenCalledTimes(2)
  })

  it.each([0, -1, 1.5, Number.NaN])("rejects the limit %s", async (limit) => {
    await expect(scoreNewJobs({ limit }, deps())).rejects.toThrow(/limit/)
  })

  it("counts short descriptions (under 300 characters) among the scored jobs only", async () => {
    db.jobs = [
      job("j1", { description: "x".repeat(299) }), // scored, short
      job("j2", { description: "x".repeat(300) }), // scored, not short
      job("j3", { description: "short but closed" }),
      job("j4", { description: "short but fails" }),
    ]
    const live = vi.fn(async (j: { url: string }) =>
      j.url.endsWith("/j3") ? "closed" : "open",
    ) as unknown as Live
    const score = fakeScore((j) => {
      if (j.title === "Title j4") throw new Error("boom")
      return result()
    })
    const out = await scoreNewJobs({}, deps({ live, score }))
    expect(out.shortDescriptions).toBe(1)
    expect(out).toMatchObject({ scored: 2, closed: 1 })
  })
})

describe("runScoring and formatSummary", () => {
  it("does nothing when the readiness gate fails", async () => {
    assertReady.mockRejectedValueOnce(new ReadinessError(["Profile"]))
    db.jobs = [job("j1")]
    await expect(runScoring()).rejects.toBeInstanceOf(ReadinessError)
    expect(prismaMock.jobPosting.findMany).not.toHaveBeenCalled()
  })

  it("refuses an overlapping run and allows the next one", async () => {
    db.jobs = [job("j1")]
    let release!: () => void
    const gate = new Promise<void>((r) => {
      release = r
    })
    const live = vi.fn(async () => {
      await gate
      return "open" as const
    }) as unknown as Live
    const first = scoreNewJobs({}, deps({ live }))
    await vi.waitFor(() => expect(live).toHaveBeenCalled())
    await expect(scoreNewJobs({}, deps())).rejects.toBeInstanceOf(
      ScoreBusyError,
    )
    release()
    await first
    await expect(scoreNewJobs({}, deps())).resolves.toMatchObject({ scored: 0 })
  })

  it("prints counts and error lines only", () => {
    const lines = formatSummary({
      scored: 3,
      shortlisted: 2,
      closed: 1,
      shortDescriptions: 1,
      noCoreItems: 0,
      languagesMissing: 0,
      partialRequirements: 4,
      unjudgedRequirements: 2,
      shortlistedAbove4: 1,
      errors: ["Scoring failed for job j1: Model output was cut off"],
    })
    expect(lines).toEqual([
      "Scored: 3 (shortlisted: 2)",
      "Closed: 1",
      "Short descriptions (under 300 characters): 1",
      "Scored with no core item: 0",
      "Language requirements not judged (add your languages): 0",
      "Partly covered requirements: 4",
      "Requirements not judged: 2",
      "Shortlisted at 4.0 or more: 1",
      "Errors: 1",
      "  Scoring failed for job j1: Model output was cut off",
    ])
  })
})
