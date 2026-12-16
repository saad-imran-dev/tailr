import { prisma } from "@/lib/prisma"
import type { SearchProfile } from "@prisma/client"
import { assertReady } from "../readiness"
import {
  type AtsName,
  type Sponsorship,
  dedupeKey,
  detectAts,
  detectHours,
  detectLanguage,
  detectSponsorship,
} from "./detect"
import {
  countriesIn,
  fold,
  hasBroadScope,
  indeedCountry,
  locationsAgree,
  placeCodes,
  placeMatches,
  words,
} from "./geo"
import { fetchBoard } from "./sources/ats"
import { searchJobspy } from "./sources/jobspy"
import { fetchRemoteOk, fetchRemotive } from "./sources/remote"
import type { RawJob, SourceResult } from "./sources/types"

const MIN_DESCRIPTION_CHARS = 40
const MAX_DESCRIPTION_CHARS = 100_000
const LANGUAGE_SAMPLE_CHARS = 3000
const MAX_ERROR_CHARS = 200
const MAX_BOARD_ERRORS_SHOWN = 10
const BOARD_CONCURRENCY = 4
const JOBSPY_ALLOWED_SITES = ["indeed", "linkedin", "glassdoor"] as const
type JobspySite = (typeof JOBSPY_ALLOWED_SITES)[number]

// ------------------------------------------------------------- normalising

export type NormalizedJob = RawJob & {
  ats: AtsName
  language: "en" | "other" | "unknown"
  sponsorship: Sponsorship
  hoursPerWeek: number | null
  dedupeKey: string
}

export function normalizeJob(raw: RawJob): NormalizedJob {
  const text = `${raw.title}\n${raw.description}`
  return {
    ...raw,
    ats: detectAts(raw.applyUrl ?? raw.url),
    // Language detection needs a sample, not a whole posting.
    language: detectLanguage(text.slice(0, LANGUAGE_SAMPLE_CHARS)),
    sponsorship: detectSponsorship(text),
    hoursPerWeek: detectHours(text).hoursPerWeek,
    dedupeKey: dedupeKey(raw.company, raw.title),
  }
}

// --------------------------------------------------------------- filtering

export type FilterProfile = Pick<
  SearchProfile,
  | "queries"
  | "locations"
  | "countries"
  | "remote"
  | "excludeKeywords"
  | "excludeCompanies"
  | "languages"
  | "maxHoursPerWeek"
  | "requireSponsorshipSignal"
  | "workRightsNeedsSponsorship"
>

export type FilterVerdict = { pass: true } | { pass: false; reason: string }

const escapeRegex = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")

function keywordPattern(keyword: string): RegExp | null {
  const kw = fold(keyword).trim()
  if (!kw) return null
  const body = kw.split(/\s+/).map(escapeRegex).join("\\s+")
  return new RegExp(`(?<![\\p{L}\\p{N}])${body}(?![\\p{L}\\p{N}])`, "u")
}

// A query word matches a title word that is the same word with a plural,
// "-ing", "-ed" or "-ship(s)" ending. Two neighbouring title words also count
// joined, so the query "backend" finds "Back-End".
const TITLE_SUFFIXES = new Set(["", "s", "es", "ed", "ing", "ship", "ships"])

function titleHasQueryWord(title: string, queryWords: string[]): boolean {
  const parts = words(title).split(" ").filter(Boolean)
  const candidates = [...parts, ...parts.slice(1).map((w, i) => parts[i] + w)]
  return candidates.some((t) =>
    queryWords.some(
      (q) => t.startsWith(q) && TITLE_SUFFIXES.has(t.slice(q.length)),
    ),
  )
}

// Rows from the JobSpy sidecar come from a search that already named the
// location and country; boards, Remotive and RemoteOK list everything.
const isScoped = (job: NormalizedJob) => job.source.startsWith("jobspy")

// Whether the job's place fits the profile. Remote = null is unknown, never a
// reason by itself.
//  - A scoped row is rejected only when its location clearly names a different
//    country than every profile country; text the table cannot read passes.
//  - An unscoped row needs a positive match with the profile's countries or
//    locations (Europe, EU, EMEA and Worldwide text, and an empty location, pass).
//  - The contradiction rule applies to remote jobs too ("Remote - US" fails a
//    profile that lists countries and none is the US); a profile without
//    countries applies none.
function locationOk(job: NormalizedJob, p: FilterProfile): boolean {
  const location = job.location ?? ""
  const named = countriesIn(location)
  const broad = hasBroadScope(location)
  const countryCodes = placeCodes(p.countries)
  const contradicts =
    countryCodes.size > 0 &&
    named.size > 0 &&
    !broad &&
    ![...named].some((c) => countryCodes.has(c))
  const isRemote = job.remote === true || fold(location).includes("remote")

  if (p.remote === "remote") return isRemote && !contradicts
  if (p.remote === "any" && isRemote) return !contradicts
  if (isScoped(job)) return !contradicts

  const terms = [...p.locations, ...p.countries].filter((t) => t.trim())
  if (terms.length === 0 || location.trim() === "" || broad) return true
  const wanted = new Set([...countryCodes, ...placeCodes(p.locations)])
  return [...named].some((c) => wanted.has(c)) || placeMatches(location, terms)
}

export function applyFilters(
  job: NormalizedJob,
  p: FilterProfile,
): FilterVerdict {
  const fail = (reason: string): FilterVerdict => ({ pass: false, reason })

  if (job.description.trim().length < MIN_DESCRIPTION_CHARS) {
    return fail("no_description")
  }

  const company = ` ${words(job.company)} `
  for (const entry of p.excludeCompanies) {
    const w = words(entry)
    if (w && company.includes(` ${w} `)) return fail("excluded_company")
  }

  const haystack = fold(`${job.title}\n${job.description}`)
  for (const keyword of p.excludeKeywords) {
    if (keywordPattern(keyword)?.test(haystack)) return fail("excluded_keyword")
  }

  // The title must hold a word (3+ letters) of some query, as a whole word:
  // "intern" matches Intern, Interns and Internship but not International. A
  // profile with no usable query words does not filter by title.
  const queryWords = p.queries.flatMap((q) =>
    words(q)
      .split(" ")
      .filter((w) => w.length >= 3),
  )
  if (queryWords.length > 0 && !titleHasQueryWord(job.title, queryWords)) {
    return fail("no_title_match")
  }

  if (job.language !== "unknown" && !p.languages.includes(job.language)) {
    return fail("language")
  }

  if (!locationOk(job, p)) return fail("location")

  const needsSponsorship = /^\s*yes/i.test(p.workRightsNeedsSponsorship ?? "")
  if (
    (job.sponsorship === "not_offered" && needsSponsorship) ||
    (p.requireSponsorshipSignal && job.sponsorship !== "offered")
  ) {
    return fail("sponsorship")
  }

  if (
    p.maxHoursPerWeek != null &&
    job.hoursPerWeek != null &&
    job.hoursPerWeek > p.maxHoursPerWeek
  ) {
    return fail("hours")
  }
  return { pass: true }
}

// ----------------------------------------------------------------- sources

// Which job sites the sidecar is asked for: JOBSPY_SITES, comma-separated;
// unknown names are ignored and an empty result means Indeed only. (LinkedIn
// spacing and scrape deadlines are enforced inside the sidecar.)
export function parseJobspySites(value: string | undefined): JobspySite[] {
  const sites: JobspySite[] = []
  for (const part of (value ?? "").split(",")) {
    const name = part.trim().toLowerCase()
    if (
      (JOBSPY_ALLOWED_SITES as readonly string[]).includes(name) &&
      !sites.includes(name as JobspySite)
    ) {
      sites.push(name as JobspySite)
    }
  }
  return sites.length > 0 ? sites : ["indeed"]
}

// The Indeed country for one search location: the country the location names
// (through the table, so "Munchen" is Germany and "Roma" is Italy), else the
// profile's first country, else "worldwide".
function jobspyCountry(location: string, countries: string[]): string {
  for (const code of countriesIn(location)) {
    const name = indeedCountry(code)
    if (name) return name
  }
  for (const c of countries) {
    for (const code of countriesIn(c)) {
      const name = indeedCountry(code)
      if (name) return name
    }
    const name = fold(c).trim()
    if (/^[a-z][a-z /]{1,29}$/.test(name)) return name
  }
  return "worldwide"
}

const errorText = (label: string, err: unknown) =>
  `${label}: ${(err instanceof Error ? err.message : "failed").slice(0, MAX_ERROR_CHARS)}`

// A source that throws becomes an error entry; the run goes on.
async function safely(
  label: string,
  call: () => Promise<SourceResult>,
): Promise<SourceResult> {
  try {
    return await call()
  } catch (err) {
    return { jobs: [], errors: [errorText(label, err)] }
  }
}

const BOARD_TYPES = ["greenhouse", "lever", "ashby"] as const
type BoardType = (typeof BOARD_TYPES)[number]

async function fetchAllBoards(
  portals: { ats: string; slug: string; company: string }[],
  board: typeof fetchBoard,
): Promise<SourceResult> {
  const jobs: RawJob[] = []
  const errors: string[] = []
  let next = 0
  const worker = async () => {
    while (next < portals.length) {
      const portal = portals[next++]
      const label = `${portal.ats}:${portal.slug}`
      if (!(BOARD_TYPES as readonly string[]).includes(portal.ats)) {
        errors.push(`${label}: unsupported board type`)
        continue
      }
      const result = await safely(label, () =>
        board({
          ats: portal.ats as BoardType,
          slug: portal.slug,
          company: portal.company,
        }),
      )
      jobs.push(...result.jobs)
      errors.push(...result.errors)
    }
  }
  await Promise.all(
    Array.from({ length: Math.min(BOARD_CONCURRENCY, portals.length) }, worker),
  )
  return { jobs, errors }
}

function summariseBoardErrors(errors: string[]): string[] {
  if (errors.length <= MAX_BOARD_ERRORS_SHOWN) return errors
  return [
    ...errors.slice(0, MAX_BOARD_ERRORS_SHOWN),
    `...and ${errors.length - MAX_BOARD_ERRORS_SHOWN} more board errors`,
  ]
}

// -------------------------------------------------------------------- run

export type DiscoverySummary = {
  profiles: {
    name: string
    fetched: number
    created: number
    duplicates: number
    requalified: number
    filteredOut: Record<string, number>
    errors: string[]
  }[]
}

export type DiscoveryDeps = {
  jobspy?: typeof searchJobspy
  board?: typeof fetchBoard
  remotive?: typeof fetchRemotive
  remoteok?: typeof fetchRemoteOk
  env?: Record<string, string | undefined>
}

export class DiscoveryBusyError extends Error {
  constructor() {
    super("A discovery run is already in progress")
    this.name = "DiscoveryBusyError"
  }
}

let running = false

export async function runDiscovery(
  deps: DiscoveryDeps = {},
): Promise<DiscoverySummary> {
  if (running) throw new DiscoveryBusyError()
  running = true
  try {
    return await run(deps)
  } finally {
    running = false
  }
}

const isHttpUrl = (url: string | null): url is string =>
  url !== null && /^https?:\/\//i.test(url)

async function run(deps: DiscoveryDeps): Promise<DiscoverySummary> {
  await assertReady() // throws ReadinessError, before any source is called

  const jobspy = deps.jobspy ?? searchJobspy
  const board = deps.board ?? fetchBoard
  const remotive = deps.remotive ?? fetchRemotive
  const remoteok = deps.remoteok ?? fetchRemoteOk
  const sites = parseJobspySites((deps.env ?? process.env).JOBSPY_SITES)

  const profiles = await prisma.searchProfile.findMany({
    where: { enabled: true },
    orderBy: { name: "asc" },
  })
  if (profiles.length === 0) return { profiles: [] }

  // Boards are fetched once and shared by every profile; so are identical
  // searches. The sidecar paces LinkedIn itself, so nothing here waits.
  const portals = await prisma.companyPortal.findMany({
    where: { enabled: true },
  })
  const boards = await fetchAllBoards(portals, board)
  const boardErrors = summariseBoardErrors(boards.errors)

  const cache = new Map<string, Promise<SourceResult>>()
  const cached = (key: string, call: () => Promise<SourceResult>) => {
    let hit = cache.get(key)
    if (!hit) {
      hit = call()
      cache.set(key, hit)
    }
    return hit
  }

  // external id -> the stored row (null for an alias of another stored job)
  const known = new Map<string, { id: string; status: string } | null>()
  const createdThisRun = new Set<string>()
  const summary: DiscoverySummary = { profiles: [] }

  for (const p of profiles) {
    const stats: DiscoverySummary["profiles"][number] = {
      name: p.name,
      fetched: 0,
      created: 0,
      duplicates: 0,
      requalified: 0,
      filteredOut: {},
      errors: [...boardErrors],
    }

    const ingest = async (result: SourceResult) => {
      stats.errors.push(...result.errors)
      await ingestJobs(result.jobs, p, stats, known, createdThisRun)
    }

    if (p.queries.length > 0) {
      for (const query of p.queries) {
        for (const location of p.locations) {
          const q = {
            searchTerm: query,
            location,
            country: jobspyCountry(location, p.countries),
            remote: p.remote === "remote",
            sites,
            resultsWanted: 30,
            hoursOld: 168,
          }
          await ingest(
            await cached(`jobspy:${JSON.stringify(q)}`, () =>
              safely("jobspy", () => jobspy(q)),
            ),
          )
        }
      }
    }

    await ingest({ jobs: boards.jobs, errors: [] })

    if (p.remote === "remote" || p.remote === "any") {
      for (const query of p.queries) {
        await ingest(
          await cached(`remotive:${query}`, () =>
            safely("remotive", () => remotive(query)),
          ),
        )
      }
      await ingest(
        await cached("remoteok", () => safely("remoteok", () => remoteok())),
      )
    }
    summary.profiles.push(stats)
  }
  return summary
}

type KnownJobs = Map<string, { id: string; status: string } | null>
type ProfileStats = DiscoverySummary["profiles"][number]
type StoredJob = NonNullable<
  Awaited<ReturnType<typeof prisma.jobPosting.findFirst>>
>

async function ingestJobs(
  jobs: RawJob[],
  p: SearchProfile,
  stats: ProfileStats,
  known: KnownJobs,
  createdThisRun: Set<string>,
) {
  // One lookup for the whole batch; ids seen earlier in this run are remembered.
  const toCheck = jobs
    .map((j) => j.externalId)
    .filter((id) => id && !known.has(id))
  if (toCheck.length > 0) {
    const rows = await prisma.jobPosting.findMany({
      where: { externalId: { in: toCheck } },
      select: { id: true, externalId: true, status: true },
    })
    for (const row of rows)
      known.set(row.externalId, { id: row.id, status: row.status })
  }

  const judge = (raw: RawJob): FilterVerdict =>
    isHttpUrl(raw.url)
      ? applyFilters(normalizeJob(raw), p)
      : { pass: false, reason: "invalid_job" }

  // A stored row is judged on its own data, never on a newer copy of the job.
  const rowToRaw = (row: StoredJob): RawJob => ({
    source: row.source,
    externalId: row.externalId,
    url: row.url,
    applyUrl: row.applyUrl,
    company: row.company,
    title: row.title,
    location: row.location,
    remote: row.remote,
    description: row.description,
    postedAt: row.postedAt,
    salary: null,
  })

  // A posting the scoring run found closed stays closed: another profile's
  // discovery must not bring a dead job back.
  const CLOSED = "closed"

  // Only a row that is still filtered_out can change: a job the user has since
  // dismissed, scored, shortlisted or applied to is never touched.
  const requalify = async (id: string): Promise<boolean> => {
    const { count } = await prisma.jobPosting.updateMany({
      where: { id, status: "filtered_out" },
      data: { status: "new", filterReason: null, searchProfileId: p.id },
    })
    return count === 1
  }

  for (const raw of jobs) {
    if (!raw.externalId) continue
    stats.fetched++

    // Already stored (or counted as an alias of a stored job). A copy that an
    // earlier profile filtered out is given to this profile if its filters accept it.
    if (known.has(raw.externalId)) {
      stats.duplicates++
      const row = known.get(raw.externalId)
      if (row?.status === "filtered_out") {
        const stored = await prisma.jobPosting.findFirst({
          where: { id: row.id },
        })
        if (
          stored?.status === "filtered_out" &&
          stored.filterReason !== CLOSED &&
          judge(rowToRaw(stored)).pass &&
          (await requalify(row.id))
        ) {
          row.status = "new"
          stats.requalified++
        }
      }
      continue
    }
    known.set(raw.externalId, null)

    const job = normalizeJob(raw)
    const verdict = judge(raw)
    const applyUrl = isHttpUrl(raw.applyUrl) ? raw.applyUrl : null

    // The same job from another source: same company and title, and the place
    // agrees (the same title in Berlin and in Milan is two jobs).
    const sameKey = await prisma.jobPosting.findMany({
      where: { dedupeKey: job.dedupeKey, status: { not: "dismissed" } },
      orderBy: { fetchedAt: "asc" },
    })
    const same = sameKey.find((row) =>
      locationsAgree(row.location, job.location, row.remote, job.remote),
    )
    if (same) {
      stats.duplicates++
      const update: Record<string, unknown> = {}
      // Only sources met in the run that created the row count, so running
      // discovery again never inflates seenCount into a false ghost signal.
      if (createdThisRun.has(same.id)) update.seenCount = { increment: 1 }
      if (!same.applyUrl && applyUrl) update.applyUrl = applyUrl
      if (Object.keys(update).length > 0) {
        await prisma.jobPosting.update({ where: { id: same.id }, data: update })
      }
      if (
        same.status === "filtered_out" &&
        same.filterReason !== CLOSED &&
        judge(rowToRaw(same)).pass &&
        (await requalify(same.id))
      ) {
        stats.requalified++
        for (const row of known.values())
          if (row?.id === same.id) row.status = "new"
      }
      continue
    }

    const created = await prisma.jobPosting.create({
      data: {
        searchProfileId: p.id,
        source: job.source,
        externalId: job.externalId,
        url: job.url,
        applyUrl,
        ats: job.ats,
        company: job.company,
        title: job.title,
        location: job.location,
        remote: job.remote,
        language: job.language,
        sponsorship: job.sponsorship,
        hoursPerWeek: job.hoursPerWeek,
        description: job.description.slice(0, MAX_DESCRIPTION_CHARS),
        postedAt: job.postedAt,
        dedupeKey: job.dedupeKey,
        status: verdict.pass ? "new" : "filtered_out",
        filterReason: verdict.pass ? null : verdict.reason,
      },
    })
    known.set(raw.externalId, { id: created.id, status: created.status })
    createdThisRun.add(created.id)
    if (verdict.pass) {
      stats.created++
    } else {
      stats.filteredOut[verdict.reason] =
        (stats.filteredOut[verdict.reason] ?? 0) + 1
    }
  }
}

// ----------------------------------------------------------------- output

// Counts and error lines only: no job text.
export function formatSummary(summary: DiscoverySummary): string[] {
  if (summary.profiles.length === 0) {
    return ["No enabled search profile: nothing was searched."]
  }
  const lines: string[] = []
  for (const p of summary.profiles) {
    const filtered = Object.entries(p.filteredOut)
      .map(([reason, n]) => `${reason} ${n}`)
      .join(", ")
    lines.push(
      `${p.name}: fetched ${p.fetched}, created ${p.created}, duplicates ${p.duplicates}, re-qualified ${p.requalified}, filtered out ${filtered || "none"}`,
    )
    for (const error of p.errors.slice(0, 20)) lines.push(`  error: ${error}`)
    if (p.errors.length > 20)
      lines.push(`  ...and ${p.errors.length - 20} more errors`)
  }
  return lines
}
