import { beforeEach, describe, expect, it, vi } from "vitest"

type Row = Record<string, unknown> & { id: string; externalId: string }

const { prisma, db, readiness } = vi.hoisted(() => {
  const db = {
    profiles: [] as Record<string, unknown>[],
    portals: [] as Record<string, unknown>[],
    jobs: [] as Row[],
    nextId: 1,
  }
  const matches = (row: Row, where: Record<string, unknown>) =>
    Object.entries(where).every(([key, cond]) => {
      const value = row[key]
      if (cond && typeof cond === "object") {
        const c = cond as { in?: unknown[]; not?: unknown }
        if (c.in) return c.in.includes(value)
        if ("not" in c) return value !== c.not
      }
      return value === cond
    })
  const prisma = {
    searchProfile: { findMany: vi.fn(async () => db.profiles) },
    companyPortal: { findMany: vi.fn(async () => db.portals) },
    jobPosting: {
      findMany: vi.fn(async ({ where }: { where: Record<string, unknown> }) =>
        db.jobs.filter((r) => matches(r, where)).map((r) => ({ ...r })),
      ),
      findFirst: vi.fn(
        async ({ where }: { where: Record<string, unknown> }) => {
          const row = db.jobs.find((r) => matches(r, where))
          return row ? { ...row } : null
        },
      ),
      create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
        const row = {
          seenCount: 1,
          applyUrl: null,
          filterReason: null,
          ...data,
          id: `j${db.nextId++}`,
        } as unknown as Row
        db.jobs.push(row)
        return { ...row }
      }),
      update: vi.fn(
        async ({
          where,
          data,
        }: { where: { id: string }; data: Record<string, unknown> }) => {
          const row = db.jobs.find((r) => r.id === where.id)
          if (!row) throw new Error("no such row")
          for (const [key, value] of Object.entries(data)) {
            const inc = (value as { increment?: number } | null)?.increment
            row[key] = inc !== undefined ? Number(row[key] ?? 0) + inc : value
          }
          return { ...row }
        },
      ),
    },
  }
  return { prisma, db, readiness: { assertReady: vi.fn(async () => {}) } }
})
vi.mock("@/lib/prisma", () => ({ prisma }))
vi.mock("@/lib/readiness", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/readiness")>()
  return { ...actual, assertReady: readiness.assertReady }
})

import { ReadinessError } from "@/lib/readiness"
import {
  type FilterProfile,
  type NormalizedJob,
  applyFilters,
  formatSummary,
  normalizeJob,
  parseJobspySites,
  runDiscovery,
} from "../discover"
import type { RawJob, SourceResult } from "../sources/types"

const LONG =
  "We are looking for a backend engineer to join our growing team and help us build reliable services for thousands of customers every day, working with TypeScript and PostgreSQL."

const raw = (over: Partial<RawJob> = {}): RawJob => ({
  source: "jobspy_indeed",
  externalId: "indeed:1",
  url: "https://it.indeed.com/viewjob?jk=1",
  applyUrl: "https://careers.acme.com/jobs/1",
  company: "Acme",
  title: "Backend Engineer",
  location: "Milan, Italy",
  remote: false,
  description: LONG,
  postedAt: null,
  salary: null,
  ...over,
})

const profile = (over: Partial<FilterProfile> = {}): FilterProfile => ({
  queries: ["backend engineer"],
  locations: ["Milan"],
  countries: ["Italy"],
  remote: "any",
  excludeKeywords: [],
  excludeCompanies: [],
  languages: ["en"],
  maxHoursPerWeek: null,
  requireSponsorshipSignal: false,
  workRightsNeedsSponsorship: null,
  ...over,
})

const job = (over: Partial<RawJob> = {}): NormalizedJob =>
  normalizeJob(raw(over))
const verdict = (j: NormalizedJob, p: FilterProfile) => applyFilters(j, p)

describe("normalizeJob", () => {
  it("adds the ATS (from applyUrl first), language, sponsorship, hours and dedupe key", () => {
    const n = normalizeJob(
      raw({
        applyUrl: "https://boards.greenhouse.io/acme/jobs/1",
        title: "Backend Engineer (m/f/d)",
        company: "ACME, Inc.",
        description: `${LONG} We offer visa sponsorship. Around 10-20 hours per week.`,
      }),
    )
    expect(n.ats).toBe("greenhouse")
    expect(n.language).toBe("en")
    expect(n.sponsorship).toBe("offered")
    expect(n.hoursPerWeek).toBe(20)
    expect(n.dedupeKey).toBe("acme inc|backend engineer")
  })

  it("falls back to the url for the ATS and keeps unknowns unknown", () => {
    const n = normalizeJob(
      raw({
        applyUrl: null,
        url: "https://jobs.lever.co/acme/1",
        description: "short",
      }),
    )
    expect(n.ats).toBe("lever")
    expect(n.language).toBe("unknown")
    expect(n.sponsorship).toBe("unknown")
    expect(n.hoursPerWeek).toBeNull()
  })

  it("keeps every RawJob field", () => {
    const r = raw({
      postedAt: new Date("2026-01-01"),
      salary: { min: 1, max: 2, currency: "EUR" },
    })
    expect(normalizeJob(r)).toMatchObject(r)
  })

  it("reads the sponsorship signal from the whole description, even a long one", () => {
    const n = normalizeJob(
      raw({ description: `${"filler ".repeat(5000)} no visa sponsorship` }),
    )
    expect(n.sponsorship).toBe("not_offered")
  })
})

describe("applyFilters: each reason", () => {
  it("passes a good job", () => {
    expect(verdict(job(), profile())).toEqual({ pass: true })
  })

  it.each([
    ["", true],
    ["   ", true],
    ["x".repeat(10), true],
    ["x".repeat(39), true],
    ["x".repeat(40), false],
  ])(
    "no_description for a %j-style description (%s)",
    (description, filtered) => {
      const out = verdict(
        job({ description: description || "" }),
        profile({ queries: [] }),
      )
      expect(out.pass).toBe(!filtered)
      if (filtered)
        expect(out).toEqual({ pass: false, reason: "no_description" })
    },
  )

  it("excluded_company: whole-word, case- and punctuation-insensitive", () => {
    const p = profile({ excludeCompanies: ["acme", "  ", "Big Corp"] })
    expect(verdict(job({ company: "ACME, Inc." }), p)).toEqual({
      pass: false,
      reason: "excluded_company",
    })
    expect(verdict(job({ company: "The Big Corp Group" }), p)).toEqual({
      pass: false,
      reason: "excluded_company",
    })
    expect(verdict(job({ company: "Acmesoft" }), p).pass).toBe(true)
    expect(verdict(job({ company: "Bigger Corporation" }), p).pass).toBe(true)
  })

  it("excluded_keyword: whole words in the title or the description", () => {
    const p = profile({ excludeKeywords: ["php", "sales manager"] })
    expect(verdict(job({ title: "Backend Engineer (PHP)" }), p)).toEqual({
      pass: false,
      reason: "excluded_keyword",
    })
    expect(
      verdict(
        job({ description: `${LONG} You will report to the Sales Manager.` }),
        p,
      ),
    ).toEqual({
      pass: false,
      reason: "excluded_keyword",
    })
    expect(
      verdict(job({ description: `${LONG} We use phpunit and graphpad.` }), p)
        .pass,
    ).toBe(true)
  })

  it("excluded_keyword handles symbols and accents", () => {
    const p = profile({ excludeKeywords: ["c++", "Zürich"] })
    expect(verdict(job({ title: "Backend Engineer C++" }), p).pass).toBe(false)
    expect(
      verdict(job({ description: `${LONG} Based in zurich.` }), p).pass,
    ).toBe(false)
    expect(
      verdict(job({ description: `${LONG} We use c and c#.` }), p).pass,
    ).toBe(true)
  })

  it("no_title_match: the title must hold a 3+ letter word of some query", () => {
    const p = profile({
      queries: ["backend engineer", "software engineer intern"],
    })
    expect(verdict(job({ title: "Senior Backend Developer" }), p).pass).toBe(
      true,
    )
    expect(verdict(job({ title: "Engineering Manager" }), p).pass).toBe(true) // "engineer" is in "engineering"
    expect(verdict(job({ title: "Software Intern" }), p).pass).toBe(true)
    expect(verdict(job({ title: "Marketing Lead" }), p)).toEqual({
      pass: false,
      reason: "no_title_match",
    })
  })

  it("no_title_match ignores short words and an empty or unusable query list", () => {
    expect(
      verdict(job({ title: "Marketing Lead" }), profile({ queries: [] })).pass,
    ).toBe(true)
    expect(
      verdict(
        job({ title: "Marketing Lead" }),
        profile({ queries: ["C", "go"] }),
      ).pass,
    ).toBe(true)
    expect(
      verdict(
        job({ title: "Go Developer" }),
        profile({ queries: ["devops go"] }),
      ).pass,
    ).toBe(false)
  })

  it("language: only 'other' is filtered; unknown and listed languages pass", () => {
    const italian =
      "Cerchiamo uno sviluppatore backend che si unisca al nostro team in crescita per costruire servizi affidabili per migliaia di clienti ogni giorno."
    expect(verdict(job({ description: italian }), profile())).toEqual({
      pass: false,
      reason: "language",
    })
    expect(
      verdict(job({ description: `${"x".repeat(41)}` }), profile()).pass,
    ).toBe(true) // unknown (short)
    expect(verdict(job(), profile()).pass).toBe(true)
    // an Italian posting passes a profile that lists "other"? only listed codes pass
    expect(
      verdict(
        job({ description: italian }),
        profile({ languages: ["en", "other"] }),
      ).pass,
    ).toBe(true)
  })

  describe("location", () => {
    it("onsite and hybrid need a profile location or country in the location text", () => {
      for (const remote of ["onsite", "hybrid"] as const) {
        const p = profile({
          remote,
          locations: ["Milan"],
          countries: ["Italy"],
        })
        expect(verdict(job({ location: "Milan, Lombardy" }), p).pass).toBe(true)
        expect(verdict(job({ location: "Rome, ITALY" }), p).pass).toBe(true)
        expect(verdict(job({ location: "Berlin, Germany" }), p)).toEqual({
          pass: false,
          reason: "location",
        })
        expect(verdict(job({ location: null }), p)).toEqual({
          pass: false,
          reason: "location",
        })
      }
    })

    it("onsite ignores accents and case, and passes when the profile lists no place", () => {
      const p = profile({
        remote: "onsite",
        locations: ["Zürich"],
        countries: [],
      })
      expect(verdict(job({ location: "ZURICH, CH" }), p).pass).toBe(true)
      expect(
        verdict(
          job({ location: "Berlin" }),
          profile({ remote: "onsite", locations: [], countries: [] }),
        ).pass,
      ).toBe(true)
    })

    it("remote needs the remote flag or the word 'remote' in the location", () => {
      const p = profile({ remote: "remote" })
      expect(verdict(job({ remote: true, location: "Anywhere" }), p).pass).toBe(
        true,
      )
      expect(
        verdict(job({ remote: null, location: "Remote - EMEA" }), p).pass,
      ).toBe(true)
      expect(
        verdict(job({ remote: false, location: "Milan, Italy (Remote)" }), p)
          .pass,
      ).toBe(true)
      expect(verdict(job({ remote: false, location: "Milan" }), p)).toEqual({
        pass: false,
        reason: "location",
      })
    })

    it("remote = null is unknown, never a reason by itself", () => {
      const p = profile({ remote: "remote" })
      expect(
        verdict(job({ remote: null, location: "REMOTE (US)" }), p).pass,
      ).toBe(true)
      expect(verdict(job({ remote: null, location: null }), p).pass).toBe(false) // nothing says remote
      const any = profile({
        remote: "any",
        locations: ["Milan"],
        countries: ["Italy"],
      })
      expect(verdict(job({ remote: null, location: "Milan" }), any).pass).toBe(
        true,
      )
    })

    it("any accepts either a remote job or a job at a profile location", () => {
      const p = profile({
        remote: "any",
        locations: ["Milan"],
        countries: ["Italy"],
      })
      expect(verdict(job({ remote: true, location: "Berlin" }), p).pass).toBe(
        true,
      )
      expect(verdict(job({ remote: false, location: "Milan" }), p).pass).toBe(
        true,
      )
      expect(verdict(job({ remote: false, location: "Berlin" }), p)).toEqual({
        pass: false,
        reason: "location",
      })
    })
  })

  describe("sponsorship", () => {
    const refused = `${LONG} Unfortunately we cannot sponsor visas.`
    const offered = `${LONG} We offer visa sponsorship.`

    it("not_offered is filtered when the profile says it needs sponsorship (starts with yes)", () => {
      for (const answer of ["Yes", "yes, for the EU", "  YES"]) {
        const p = profile({ workRightsNeedsSponsorship: answer })
        expect(verdict(job({ description: refused }), p)).toEqual({
          pass: false,
          reason: "sponsorship",
        })
      }
    })

    it("not_offered passes when the profile does not need sponsorship", () => {
      for (const answer of [
        "No",
        "no, I am an EU citizen",
        "",
        null,
        "maybe yes",
      ]) {
        const p = profile({ workRightsNeedsSponsorship: answer })
        expect(verdict(job({ description: refused }), p).pass).toBe(true)
      }
    })

    it("a needs-sponsorship profile still passes offered and unknown", () => {
      const p = profile({ workRightsNeedsSponsorship: "Yes" })
      expect(verdict(job({ description: offered }), p).pass).toBe(true)
      expect(verdict(job(), p).pass).toBe(true)
    })

    it("requireSponsorshipSignal needs 'offered'", () => {
      const p = profile({ requireSponsorshipSignal: true })
      expect(verdict(job({ description: offered }), p).pass).toBe(true)
      expect(verdict(job(), p)).toEqual({ pass: false, reason: "sponsorship" })
      expect(verdict(job({ description: refused }), p)).toEqual({
        pass: false,
        reason: "sponsorship",
      })
    })
  })

  describe("hours", () => {
    it("filters a job above maxHoursPerWeek and leaves unknown hours alone", () => {
      const p = profile({ maxHoursPerWeek: 20 })
      expect(
        verdict(job({ description: `${LONG} 10-30 hours per week.` }), p),
      ).toEqual({ pass: false, reason: "hours" })
      expect(
        verdict(job({ description: `${LONG} 20 hours per week.` }), p).pass,
      ).toBe(true)
      expect(
        verdict(job({ description: `${LONG} Part-time role.` }), p).pass,
      ).toBe(true)
      expect(verdict(job(), p).pass).toBe(true)
      expect(
        verdict(
          job({ description: `${LONG} 40 hours per week.` }),
          profile({ maxHoursPerWeek: null }),
        ).pass,
      ).toBe(true)
    })
  })

  it("applies the filters in the documented order", () => {
    const everything = profile({
      excludeCompanies: ["acme"],
      excludeKeywords: ["backend"],
      queries: ["designer"],
      languages: ["it"],
      remote: "onsite",
      locations: ["Rome"],
      countries: [],
      requireSponsorshipSignal: true,
      maxHoursPerWeek: 5,
    })
    const j = job({ description: `${LONG} 40 hours per week.` })
    const reasons: string[] = []
    let p = { ...everything }
    const steps: [Partial<FilterProfile>, string][] = [
      [{}, "excluded_company"],
      [{ excludeCompanies: [] }, "excluded_keyword"],
      [{ excludeKeywords: [] }, "no_title_match"],
      [{ queries: [] }, "language"],
      [{ languages: ["en"] }, "location"],
      [{ remote: "any", locations: [], countries: [] }, "sponsorship"],
      [{ requireSponsorshipSignal: false }, "hours"],
    ]
    for (const [change, expected] of steps) {
      p = { ...p, ...change }
      const out = verdict(j, p)
      reasons.push(out.pass ? "pass" : out.reason)
      expect(reasons.at(-1)).toBe(expected)
    }
    expect(verdict(job({ description: "short" }), everything)).toEqual({
      pass: false,
      reason: "no_description",
    })
  })
})

describe("parseJobspySites (R21)", () => {
  it.each([
    [undefined, ["indeed"]],
    ["", ["indeed"]],
    ["   ", ["indeed"]],
    [",,", ["indeed"]],
    ["nonsense", ["indeed"]],
    ["indeed", ["indeed"]],
    ["indeed,linkedin", ["indeed", "linkedin"]],
    [" LinkedIn , Indeed ,glassdoor", ["linkedin", "indeed", "glassdoor"]],
    ["indeed,monster,linkedin,zip", ["indeed", "linkedin"]],
    ["indeed,indeed,Indeed", ["indeed"]],
    ["glassdoor", ["glassdoor"]],
  ])("%j gives %j", (value, expected) => {
    expect(parseJobspySites(value)).toEqual(expected)
  })
})

// ------------------------------------------------------------------ runDiscovery

const searchProfile = (over: Record<string, unknown> = {}) => ({
  id: "sp1",
  name: "italy",
  enabled: true,
  jobTypes: ["internship"],
  countries: ["Italy"],
  locations: ["Milan"],
  remote: "onsite",
  queries: ["backend engineer"],
  excludeKeywords: [],
  excludeCompanies: [],
  languages: ["en"],
  maxHoursPerWeek: null,
  requireSponsorshipSignal: false,
  workRightsAuthorized: "Yes",
  workRightsNeedsSponsorship: "No",
  ...over,
})

const ok = (jobs: RawJob[], errors: string[] = []): SourceResult => ({
  jobs,
  errors,
})

function deps(over: Record<string, unknown> = {}) {
  const jobspy = vi.fn(async (_q: unknown) => ok([]))
  const board = vi.fn(async (_p: unknown) => ok([]))
  const remotive = vi.fn(async (_q: string) => ok([]))
  const remoteok = vi.fn(async () => ok([]))
  return { jobspy, board, remotive, remoteok, env: {}, ...over } as Parameters<
    typeof runDiscovery
  >[0] & {
    jobspy: typeof jobspy
    board: typeof board
    remotive: typeof remotive
    remoteok: typeof remoteok
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  db.profiles = [searchProfile()]
  db.portals = []
  db.jobs = []
  db.nextId = 1
  readiness.assertReady.mockResolvedValue(undefined)
})

describe("runDiscovery: readiness and setup", () => {
  it("throws ReadinessError, carrying what is missing, before any source is called", async () => {
    readiness.assertReady.mockRejectedValue(
      new ReadinessError(["Profile", "A CV variant"]),
    )
    const d = deps()
    const err = await runDiscovery(d).catch((e) => e)
    expect(err).toBeInstanceOf(ReadinessError)
    expect(err.missing).toEqual(["Profile", "A CV variant"])
    expect(d.jobspy).not.toHaveBeenCalled()
    expect(d.board).not.toHaveBeenCalled()
    expect(prisma.jobPosting.create).not.toHaveBeenCalled()
  })

  it("returns an empty summary when no profile is enabled", async () => {
    db.profiles = []
    db.portals = [
      { ats: "greenhouse", slug: "acme", company: "Acme", enabled: true },
    ]
    const d = deps()
    expect(await runDiscovery(d)).toEqual({ profiles: [] })
    expect(d.board).not.toHaveBeenCalled()
  })

  it("only reads enabled profiles and portals", async () => {
    await runDiscovery(deps())
    expect(prisma.searchProfile.findMany).toHaveBeenCalledWith({
      where: { enabled: true },
      orderBy: { name: "asc" },
    })
    expect(prisma.companyPortal.findMany).toHaveBeenCalledWith({
      where: { enabled: true },
    })
  })

  it("refuses a second run while one is in progress", async () => {
    let release = () => {}
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const slow = deps({
      jobspy: vi.fn(async () => {
        await gate
        return ok([])
      }),
    })
    const first = runDiscovery(slow)
    await vi.waitFor(() => expect(slow.jobspy).toHaveBeenCalled())
    await expect(runDiscovery(deps())).rejects.toThrow(/already in progress/)
    release()
    await first
    await expect(runDiscovery(deps())).resolves.toBeTruthy()
  })
})

describe("runDiscovery: the JobSpy calls (R21, R23)", () => {
  it("makes one call per query and location, with the sites from JOBSPY_SITES (default indeed)", async () => {
    db.profiles = [
      searchProfile({
        queries: ["backend engineer", "full stack developer"],
        locations: ["Milan", "Rome"],
      }),
    ]
    const d = deps()
    await runDiscovery(d)
    expect(d.jobspy).toHaveBeenCalledTimes(4)
    const calls = d.jobspy.mock.calls.map(
      (c) => c[0] as Record<string, unknown>,
    )
    expect(calls.map((c) => [c.searchTerm, c.location])).toEqual([
      ["backend engineer", "Milan"],
      ["backend engineer", "Rome"],
      ["full stack developer", "Milan"],
      ["full stack developer", "Rome"],
    ])
    for (const c of calls) {
      expect(c).toMatchObject({
        sites: ["indeed"],
        resultsWanted: 30,
        hoursOld: 168,
        country: "italy",
        remote: false,
      })
    }
  })

  it("passes the sites parsed from JOBSPY_SITES and ignores unknown values", async () => {
    const d = deps({ env: { JOBSPY_SITES: "indeed, LinkedIn,monster" } })
    await runDiscovery(d)
    expect((d.jobspy.mock.calls[0][0] as { sites: string[] }).sites).toEqual([
      "indeed",
      "linkedin",
    ])
  })

  it("falls back to indeed for an empty or all-unknown JOBSPY_SITES", async () => {
    for (const value of ["", "zip,monster"]) {
      const d = deps({ env: { JOBSPY_SITES: value } })
      await runDiscovery(d)
      expect((d.jobspy.mock.calls[0][0] as { sites: string[] }).sites).toEqual([
        "indeed",
      ])
    }
  })

  it("does not sleep or wait between calls: all calls start without delay", async () => {
    db.profiles = [searchProfile({ locations: ["Milan", "Rome", "Turin"] })]
    vi.useFakeTimers()
    try {
      const d = deps()
      const done = runDiscovery(d)
      await vi.advanceTimersByTimeAsync(0) // no timers advanced: any sleep would hang here
      await done
      expect(d.jobspy).toHaveBeenCalledTimes(3)
      expect(vi.getTimerCount()).toBe(0)
    } finally {
      vi.useRealTimers()
    }
  })

  it("asks for remote results only for a remote profile, and falls back to 'worldwide' without a country", async () => {
    db.profiles = [
      searchProfile({
        remote: "remote",
        countries: [],
        locations: ["Anywhere"],
      }),
    ]
    const d = deps()
    await runDiscovery(d)
    expect(d.jobspy.mock.calls[0][0]).toMatchObject({
      remote: true,
      country: "worldwide",
    })
  })

  it("makes no JobSpy call for a profile without queries or locations", async () => {
    db.profiles = [
      searchProfile({ id: "a", name: "a", queries: [] }),
      searchProfile({ id: "b", name: "b", locations: [] }),
    ]
    const d = deps()
    await runDiscovery(d)
    expect(d.jobspy).not.toHaveBeenCalled()
  })

  it("makes identical searches only once across profiles", async () => {
    db.profiles = [
      searchProfile({ id: "a", name: "a" }),
      searchProfile({ id: "b", name: "b" }),
    ]
    const d = deps()
    await runDiscovery(d)
    expect(d.jobspy).toHaveBeenCalledTimes(1)
  })
})

describe("runDiscovery: sources, errors and rows", () => {
  it("creates a row for a passing job and a filtered_out row with its reason", async () => {
    const d = deps({
      jobspy: vi.fn(async () =>
        ok([
          raw({ externalId: "indeed:1" }),
          raw({
            externalId: "indeed:2",
            title: "Marketing Lead",
            company: "Other",
          }),
          raw({
            externalId: "indeed:3",
            description: "too short",
            company: "Third",
          }),
        ]),
      ),
    })
    const summary = await runDiscovery(d)
    expect(summary.profiles).toEqual([
      {
        name: "italy",
        fetched: 3,
        created: 1,
        duplicates: 0,
        requalified: 0,
        filteredOut: { no_title_match: 1, no_description: 1 },
        errors: [],
      },
    ])
    const rows = Object.fromEntries(db.jobs.map((r) => [r.externalId, r]))
    expect(rows["indeed:1"]).toMatchObject({
      status: "new",
      filterReason: null,
      searchProfileId: "sp1",
      ats: "other",
    })
    expect(rows["indeed:2"]).toMatchObject({
      status: "filtered_out",
      filterReason: "no_title_match",
    })
    expect(rows["indeed:3"]).toMatchObject({
      status: "filtered_out",
      filterReason: "no_description",
    })
  })

  it("stores the detected fields on the row", async () => {
    const d = deps({
      jobspy: vi.fn(async () =>
        ok([
          raw({
            applyUrl: "https://boards.greenhouse.io/acme/jobs/1",
            description: `${LONG} We offer visa sponsorship. 10-20 hours per week.`,
            postedAt: new Date("2026-12-01"),
          }),
        ]),
      ),
    })
    await runDiscovery(d)
    expect(db.jobs[0]).toMatchObject({
      source: "jobspy_indeed",
      externalId: "indeed:1",
      ats: "greenhouse",
      language: "en",
      sponsorship: "offered",
      hoursPerWeek: 20,
      dedupeKey: "acme|backend engineer",
      postedAt: new Date("2026-12-01"),
    })
  })

  it("keeps a source failing (sidecar down, 429, a board 404) from aborting the run", async () => {
    db.portals = [
      { ats: "greenhouse", slug: "good", company: "Good Co", enabled: true },
      { ats: "greenhouse", slug: "gone", company: "Gone Co", enabled: true },
      { ats: "lever", slug: "boom", company: "Boom Co", enabled: true },
    ]
    db.profiles = [searchProfile({ remote: "any" })]
    const d = deps({
      jobspy: vi.fn(async () => ({
        jobs: [],
        errors: ["jobspy: fetch failed"],
      })),
      board: vi.fn(async (p: { slug: string }) => {
        if (p.slug === "gone")
          return { jobs: [], errors: ["greenhouse:gone: not found (404)"] }
        if (p.slug === "boom") throw new Error("socket hang up")
        return ok([
          raw({
            source: "greenhouse",
            externalId: "greenhouse:9",
            company: "Good Co",
            location: "Milan",
          }),
        ])
      }),
      remotive: vi.fn(async () => {
        throw new Error("429 Too Many Requests")
      }),
      remoteok: vi.fn(async () =>
        ok([
          raw({
            source: "remoteok",
            externalId: "remoteok:5",
            company: "Remote Co",
            remote: true,
            location: "Remote",
          }),
        ]),
      ),
    })
    const summary = await runDiscovery(d)
    const [p] = summary.profiles
    expect(p.errors).toEqual(
      expect.arrayContaining([
        "jobspy: fetch failed",
        "greenhouse:gone: not found (404)",
        expect.stringContaining("lever:boom"),
        expect.stringContaining("remotive"),
      ]),
    )
    expect(p.errors.some((e) => e.includes("socket hang up"))).toBe(true)
    expect(p.errors.some((e) => e.includes("429"))).toBe(true)
    expect(p.created).toBe(2)
    expect(db.jobs.map((r) => r.externalId).sort()).toEqual([
      "greenhouse:9",
      "remoteok:5",
    ])
  })

  it("survives a jobspy function that throws", async () => {
    db.portals = [{ ats: "ashby", slug: "ok", company: "Ok", enabled: true }]
    const d = deps({
      jobspy: vi.fn(async () => {
        throw new Error("sidecar down")
      }),
      board: vi.fn(async () =>
        ok([
          raw({ source: "ashby", externalId: "ashby:1", location: "Milan" }),
        ]),
      ),
    })
    const [p] = (await runDiscovery(d)).profiles
    expect(p.errors).toEqual([expect.stringMatching(/jobspy.*sidecar down/)])
    expect(p.created).toBe(1)
  })

  it("never lets an error message grow without limit", async () => {
    const d = deps({
      jobspy: vi.fn(async () => {
        throw new Error("x".repeat(5000))
      }),
    })
    const [p] = (await runDiscovery(d)).profiles
    expect(p.errors[0].length).toBeLessThan(400)
  })

  it("fetches boards once for every profile and shares the result", async () => {
    db.profiles = [
      searchProfile({ id: "a", name: "a" }),
      searchProfile({
        id: "b",
        name: "b",
        locations: ["Rome"],
        countries: ["Italy"],
      }),
    ]
    db.portals = [
      { ats: "greenhouse", slug: "acme", company: "Acme", enabled: true },
    ]
    const d = deps({
      board: vi.fn(async () =>
        ok([
          raw({
            source: "greenhouse",
            externalId: "greenhouse:1",
            location: "Milan",
          }),
        ]),
      ),
    })
    const summary = await runDiscovery(d)
    expect(d.board).toHaveBeenCalledTimes(1)
    expect(d.board.mock.calls[0][0]).toEqual({
      ats: "greenhouse",
      slug: "acme",
      company: "Acme",
    })
    const [a, b] = summary.profiles
    expect([a.fetched, b.fetched]).toEqual([1, 1])
    expect(db.jobs).toHaveLength(1)
    expect(db.jobs[0].searchProfileId).toBe("a") // the first profile found it
  })

  it("records a board error on every profile and skips a portal with an unknown ATS", async () => {
    db.profiles = [
      searchProfile({ id: "a", name: "a" }),
      searchProfile({ id: "b", name: "b" }),
    ]
    db.portals = [
      { ats: "greenhouse", slug: "gone", company: "Gone", enabled: true },
      { ats: "workday", slug: "x", company: "X", enabled: true },
    ]
    const d = deps({
      board: vi.fn(async () => ({
        jobs: [],
        errors: ["greenhouse:gone: not found (404)"],
      })),
    })
    const summary = await runDiscovery(d)
    expect(d.board).toHaveBeenCalledTimes(1)
    for (const p of summary.profiles) {
      expect(p.errors).toContain("greenhouse:gone: not found (404)")
      expect(p.errors.some((e) => e.includes("workday"))).toBe(true)
    }
  })

  it("summarises many board errors instead of repeating them all", async () => {
    db.portals = Array.from({ length: 30 }, (_, i) => ({
      ats: "greenhouse",
      slug: `s${i}`,
      company: `C${i}`,
      enabled: true,
    }))
    const d = deps({
      board: vi.fn(async (p: { slug: string }) => ({
        jobs: [],
        errors: [`greenhouse:${p.slug}: not found (404)`],
      })),
    })
    const [p] = (await runDiscovery(d)).profiles
    expect(p.errors.length).toBeLessThan(15)
    expect(p.errors.at(-1)).toMatch(/and 2\d more board errors/)
  })

  it("runs Remotive for each query and RemoteOK once, only for remote or any profiles", async () => {
    db.profiles = [
      searchProfile({
        id: "a",
        name: "a",
        remote: "remote",
        queries: ["backend engineer", "node"],
      }),
      searchProfile({
        id: "b",
        name: "b",
        remote: "any",
        queries: ["backend engineer"],
      }),
      searchProfile({
        id: "c",
        name: "c",
        remote: "onsite",
        queries: ["python"],
      }),
    ]
    const d = deps()
    await runDiscovery(d)
    expect(d.remotive.mock.calls.map((c) => c[0]).sort()).toEqual([
      "backend engineer",
      "node",
    ])
    expect(d.remoteok).toHaveBeenCalledTimes(1)
  })

  it("does not call the remote sources for onsite and hybrid profiles only", async () => {
    db.profiles = [searchProfile({ remote: "hybrid" })]
    const d = deps()
    await runDiscovery(d)
    expect(d.remotive).not.toHaveBeenCalled()
    expect(d.remoteok).not.toHaveBeenCalled()
  })

  it("filters Remotive and RemoteOK jobs by title, language and remote rules", async () => {
    db.profiles = [
      searchProfile({
        remote: "remote",
        locations: [],
        queries: ["backend engineer"],
      }),
    ]
    const d = deps({
      remotive: vi.fn(async () =>
        ok([
          raw({
            source: "remotive",
            externalId: "remotive:1",
            title: "Backend Engineer",
            remote: true,
            location: "Worldwide",
            company: "R1",
          }),
          raw({
            source: "remotive",
            externalId: "remotive:2",
            title: "Chef",
            remote: true,
            location: "Worldwide",
            company: "R2",
          }),
        ]),
      ),
    })
    const [p] = (await runDiscovery(d)).profiles
    expect(p.created).toBe(1)
    expect(p.filteredOut).toEqual({ no_title_match: 1 })
  })

  it("rejects, as an invalid job, a row with an unusable url, and drops an unsafe apply url", async () => {
    const d = deps({
      jobspy: vi.fn(async () =>
        ok([
          raw({ externalId: "indeed:1", url: "" }),
          raw({
            externalId: "indeed:2",
            url: "javascript:alert(1)",
            company: "B",
          }),
          raw({
            externalId: "indeed:3",
            applyUrl: "javascript:alert(1)",
            company: "C",
          }),
        ]),
      ),
    })
    const [p] = (await runDiscovery(d)).profiles
    expect(p.filteredOut).toEqual({ invalid_job: 2 })
    expect(p.created).toBe(1)
    const ok3 = db.jobs.find((r) => r.externalId === "indeed:3")
    expect(ok3?.applyUrl).toBeNull()
  })

  it("caps a huge description before storing it", async () => {
    const d = deps({
      jobspy: vi.fn(async () =>
        ok([raw({ description: `${LONG} ${"y".repeat(500_000)}` })]),
      ),
    })
    await runDiscovery(d)
    expect(String(db.jobs[0].description).length).toBeLessThanOrEqual(100_000)
  })
})

describe("runDiscovery: dedupe", () => {
  const firstSource = () =>
    raw({
      source: "jobspy_indeed",
      externalId: "indeed:1",
      applyUrl: null,
      company: "Acme",
      title: "Backend Engineer",
    })
  const secondSource = () =>
    raw({
      source: "greenhouse",
      externalId: "greenhouse:77",
      url: "https://boards.greenhouse.io/acme/jobs/77",
      applyUrl: "https://boards.greenhouse.io/acme/jobs/77",
      company: "ACME",
      title: "Backend Engineer (m/f/d)",
      location: "Milan",
    })

  it("creates ONE row for the same job from two sources, bumping seenCount and filling applyUrl", async () => {
    db.portals = [
      { ats: "greenhouse", slug: "acme", company: "Acme", enabled: true },
    ]
    const d = deps({
      jobspy: vi.fn(async () => ok([firstSource()])),
      board: vi.fn(async () => ok([secondSource()])),
    })
    const [p] = (await runDiscovery(d)).profiles
    expect(db.jobs).toHaveLength(1)
    expect(db.jobs[0]).toMatchObject({
      externalId: "indeed:1",
      seenCount: 2,
      applyUrl: "https://boards.greenhouse.io/acme/jobs/77",
    })
    expect(p).toMatchObject({ fetched: 2, created: 1, duplicates: 1 })
  })

  it("does not overwrite an applyUrl the first source already had", async () => {
    db.portals = [
      { ats: "greenhouse", slug: "acme", company: "Acme", enabled: true },
    ]
    const d = deps({
      jobspy: vi.fn(async () =>
        ok([{ ...firstSource(), applyUrl: "https://careers.acme.com/1" }]),
      ),
      board: vi.fn(async () => ok([secondSource()])),
    })
    await runDiscovery(d)
    expect(db.jobs[0].applyUrl).toBe("https://careers.acme.com/1")
  })

  it("creates nothing new on a second run, and seenCount does not grow", async () => {
    db.portals = [
      { ats: "greenhouse", slug: "acme", company: "Acme", enabled: true },
    ]
    const make = () =>
      deps({
        jobspy: vi.fn(async () => ok([firstSource()])),
        board: vi.fn(async () => ok([secondSource()])),
      })
    await runDiscovery(make())
    const before = JSON.stringify(db.jobs)
    const [second] = (await runDiscovery(make())).profiles
    expect(db.jobs).toHaveLength(1)
    expect(JSON.stringify(db.jobs)).toBe(before)
    expect(second).toMatchObject({ fetched: 2, created: 0, duplicates: 2 })
    expect(prisma.jobPosting.create).toHaveBeenCalledTimes(1)
  })

  it("counts a source once per run even when several profiles fetch the same job", async () => {
    db.profiles = [
      searchProfile({ id: "a", name: "a" }),
      searchProfile({ id: "b", name: "b" }),
    ]
    db.portals = [
      { ats: "greenhouse", slug: "acme", company: "Acme", enabled: true },
    ]
    const d = deps({
      jobspy: vi.fn(async () => ok([firstSource()])),
      board: vi.fn(async () => ok([secondSource()])),
    })
    await runDiscovery(d)
    expect(db.jobs).toHaveLength(1)
    expect(db.jobs[0].seenCount).toBe(2)
  })

  it("ignores a dismissed job with the same dedupe key", async () => {
    db.jobs = [
      {
        id: "old",
        externalId: "indeed:old",
        dedupeKey: "acme|backend engineer",
        status: "dismissed",
        seenCount: 1,
        applyUrl: null,
      } as Row,
    ]
    const [p] = (
      await runDiscovery(
        deps({ jobspy: vi.fn(async () => ok([firstSource()])) }),
      )
    ).profiles
    expect(p.created).toBe(1)
    expect(db.jobs.find((r) => r.id === "old")?.seenCount).toBe(1)
  })

  it("does not recreate a job whose external id is already stored, even if dismissed", async () => {
    db.jobs = [
      {
        id: "old",
        externalId: "indeed:1",
        dedupeKey: "x|y",
        status: "dismissed",
        seenCount: 1,
      } as Row,
    ]
    const [p] = (
      await runDiscovery(
        deps({ jobspy: vi.fn(async () => ok([firstSource()])) }),
      )
    ).profiles
    expect(p).toMatchObject({ created: 0, duplicates: 1 })
    expect(db.jobs).toHaveLength(1)
  })

  it("keeps the first profile as the finder of a job", async () => {
    db.profiles = [
      searchProfile({ id: "p1", name: "a" }),
      searchProfile({ id: "p2", name: "b" }),
    ]
    await runDiscovery(deps({ jobspy: vi.fn(async () => ok([firstSource()])) }))
    expect(db.jobs[0].searchProfileId).toBe("p1")
  })

  it("re-qualifies a filtered_out job when another profile's filters accept it", async () => {
    db.profiles = [
      searchProfile({
        id: "p1",
        name: "a",
        locations: ["Rome"],
        countries: ["Italy"],
        remote: "onsite",
        queries: ["backend"],
      }),
      searchProfile({
        id: "p2",
        name: "b",
        locations: ["Berlin"],
        countries: ["Germany"],
        remote: "onsite",
        queries: ["backend"],
      }),
    ]
    db.portals = [
      { ats: "greenhouse", slug: "acme", company: "Acme", enabled: true },
    ]
    const berlin = raw({
      source: "greenhouse",
      externalId: "greenhouse:5",
      location: "Berlin, Germany",
    })
    const d = deps({
      board: vi.fn(async () => ok([berlin])),
      jobspy: vi.fn(async () => ok([])),
    })
    const [first, second] = (await runDiscovery(d)).profiles
    expect(first.filteredOut).toEqual({ location: 1 })
    expect(second).toMatchObject({ created: 0, duplicates: 1, requalified: 1 })
    expect(db.jobs).toHaveLength(1)
    expect(db.jobs[0]).toMatchObject({
      status: "new",
      filterReason: null,
      searchProfileId: "p2",
    })
  })

  it("re-qualifies through a dedupe-key match too (the same job under another id)", async () => {
    db.profiles = [
      searchProfile({ id: "p1", name: "a", queries: ["marketing"] }),
      searchProfile({ id: "p2", name: "b", queries: ["backend"] }),
    ]
    const d = deps({
      jobspy: vi.fn(async (q: unknown) =>
        ok([
          raw({
            externalId:
              (q as { searchTerm: string }).searchTerm === "marketing"
                ? "indeed:1"
                : "indeed:2",
          }),
        ]),
      ),
    })
    const [first, second] = (await runDiscovery(d)).profiles
    expect(first.filteredOut).toEqual({ no_title_match: 1 })
    expect(second).toMatchObject({ created: 0, duplicates: 1, requalified: 1 })
    expect(db.jobs).toHaveLength(1)
    expect(db.jobs[0]).toMatchObject({
      externalId: "indeed:1",
      status: "new",
      searchProfileId: "p2",
    })
  })

  it("re-evaluates a stored filtered_out job on the next run, for example after a profile edit", async () => {
    db.profiles = [searchProfile({ queries: ["marketing"] })]
    const d1 = deps({ jobspy: vi.fn(async () => ok([firstSource()])) })
    await runDiscovery(d1)
    expect(db.jobs[0]).toMatchObject({
      status: "filtered_out",
      filterReason: "no_title_match",
    })

    db.profiles = [searchProfile({ queries: ["backend"] })]
    const [p] = (
      await runDiscovery(
        deps({ jobspy: vi.fn(async () => ok([firstSource()])) }),
      )
    ).profiles
    expect(p).toMatchObject({ created: 0, duplicates: 1, requalified: 1 })
    expect(db.jobs[0]).toMatchObject({ status: "new", filterReason: null })

    const [again] = (
      await runDiscovery(
        deps({ jobspy: vi.fn(async () => ok([firstSource()])) }),
      )
    ).profiles
    expect(again).toMatchObject({ created: 0, duplicates: 1, requalified: 0 })
  })

  it("does not re-qualify a dismissed or already accepted job", async () => {
    db.jobs = [
      {
        id: "d",
        externalId: "indeed:1",
        dedupeKey: "acme|backend engineer",
        status: "dismissed",
        seenCount: 1,
      } as unknown as Row,
    ]
    const [p] = (
      await runDiscovery(
        deps({ jobspy: vi.fn(async () => ok([firstSource()])) }),
      )
    ).profiles
    expect(p.requalified).toBe(0)
    expect(db.jobs[0].status).toBe("dismissed")
  })

  it("leaves a passing job's status alone when a later profile also matches", async () => {
    db.profiles = [
      searchProfile({ id: "p1", name: "a" }),
      searchProfile({ id: "p2", name: "b", locations: ["Rome"] }),
    ]
    const d = deps({ jobspy: vi.fn(async () => ok([firstSource()])) })
    await runDiscovery(d)
    expect(db.jobs[0]).toMatchObject({ status: "new", searchProfileId: "p1" })
  })
})

describe("runDiscovery: the summary matches the rows", () => {
  it("fetched = created + filtered out + duplicates, and created and filtered rows match the table", async () => {
    db.portals = [
      { ats: "greenhouse", slug: "acme", company: "Acme", enabled: true },
    ]
    const d = deps({
      jobspy: vi.fn(async () =>
        ok([
          raw({ externalId: "i:1", company: "A1" }),
          raw({ externalId: "i:2", company: "A2" }),
          raw({ externalId: "i:3", company: "A3", title: "Chef" }),
          raw({ externalId: "i:4", company: "A4", description: "tiny" }),
          raw({ externalId: "i:2", company: "A2" }),
        ]),
      ),
      board: vi.fn(async () =>
        ok([
          raw({
            source: "greenhouse",
            externalId: "g:1",
            company: "A1",
            location: "Milan",
          }),
        ]),
      ),
    })
    const [p] = (await runDiscovery(d)).profiles
    const filtered = Object.values(p.filteredOut).reduce((a, b) => a + b, 0)
    expect(p.fetched).toBe(6)
    expect(p.fetched).toBe(p.created + filtered + p.duplicates)
    expect(p).toMatchObject({
      created: 2,
      duplicates: 2,
      filteredOut: { no_title_match: 1, no_description: 1 },
    })
    expect(db.jobs.filter((r) => r.status === "new")).toHaveLength(p.created)
    expect(db.jobs.filter((r) => r.status === "filtered_out")).toHaveLength(
      filtered,
    )
    expect(db.jobs).toHaveLength(p.created + filtered)
  })

  it("reports each profile separately", async () => {
    db.profiles = [
      searchProfile({ id: "a", name: "alpha" }),
      searchProfile({ id: "b", name: "beta", locations: ["Rome"] }),
    ]
    const d = deps({
      jobspy: vi.fn(async (q: unknown) => {
        const location = (q as { location: string }).location
        return ok([
          raw({ externalId: `indeed:${location}`, company: location }),
        ])
      }),
    })
    const summary = await runDiscovery(d)
    expect(
      summary.profiles.map((p) => [p.name, p.fetched, p.created, p.duplicates]),
    ).toEqual([
      ["alpha", 1, 1, 0],
      ["beta", 1, 1, 0],
    ])
    expect(db.jobs.map((r) => [r.externalId, r.searchProfileId])).toEqual([
      ["indeed:Milan", "a"],
      ["indeed:Rome", "b"],
    ])
  })
})

describe("formatSummary", () => {
  it("prints counts and errors only", () => {
    const lines = formatSummary({
      profiles: [
        {
          name: "italy",
          fetched: 10,
          created: 4,
          duplicates: 3,
          requalified: 1,
          filteredOut: { language: 2, hours: 1 },
          errors: ["jobspy: fetch failed"],
        },
      ],
    })
    const text = lines.join("\n")
    expect(text).toContain("italy")
    expect(text).toContain("fetched 10")
    expect(text).toContain("created 4")
    expect(text).toContain("duplicates 3")
    expect(text).toContain("language 2")
    expect(text).toContain("jobspy: fetch failed")
  })

  it("says so when there is nothing to report", () => {
    expect(formatSummary({ profiles: [] }).join("\n")).toMatch(
      /no enabled search profile/i,
    )
  })

  it("shows a long error list in part", () => {
    const errors = Array.from({ length: 40 }, (_, i) => `e${i}`)
    const text = formatSummary({
      profiles: [
        {
          name: "p",
          fetched: 0,
          created: 0,
          duplicates: 0,
          requalified: 0,
          filteredOut: {},
          errors,
        },
      ],
    }).join("\n")
    expect(text).toContain("e0")
    expect(text).not.toContain("e39")
    expect(text).toMatch(/more errors/)
  })
})
