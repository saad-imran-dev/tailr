# Career Engine: Search and Shortlist (S2) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Saved, editable Search Profiles drive job discovery from several sources. Jobs are filtered, checked for liveness and ghost signals, scored by an evidence-based fit check, and shown on a `/jobs` shortlist. Nothing is submitted anywhere.

**Architecture:** Sources (a JobSpy Python sidecar, public Greenhouse/Lever/Ashby board APIs, Remotive/RemoteOK) return `RawJob`s. A normalizer adds language, sponsorship, hours, ATS and a dedupe key. Code filters apply each Search Profile's rules. Scoring sends only the posting text to Claude to extract requirements; code matches them against Saad's bullets and skills and computes the score.

**Tech Stack:** Next.js 15, Prisma 5 / Postgres, vitest, biome, zod, `franc-min` (language detection), `@anthropic-ai/sdk` via `src/lib/llm/`; FastAPI + `python-jobspy` in docker-compose.

**Spec:** `docs/superpowers/specs/2026-12-16-career-engine-design.md` (sections 2, 3, 8 and the quality rules). **Depends on** `docs/superpowers/plans/2026-12-16-spike-and-profile-slice.md` being built first: `completeJson` in `src/lib/llm/index.ts`, the `CvVariant` model, and bullets with `metric`. The next plan is `2026-12-16-packets-and-feedback-loop.md`.

## Global Constraints

- Part 1 is manual-first: nothing in this plan submits, fills or sends anything.
- Scraping politeness: no logins, no proxies, no stealth tooling. LinkedIn queries are at least 20 s apart, `results_wanted` at most 30 per site, one retry after 60 s on a 429, then give up for that query.
- English only: `SearchProfile.languages` accepts only `["en"]`.
- Only the posting text is sent to an LLM at scoring. Never the profile.
- LLM models: `claude-haiku-5-5` for requirement extraction. Existing Gemini code and `/generate` are untouched.
- Eligibility is per Search Profile: `workRightsAuthorized` and `workRightsNeedsSponsorship` are literal answers Saad types. A profile without both is not "ready".
- Follow existing patterns: vitest with `vi.hoisted` prisma mocks; injected `f: typeof fetch` for HTTP; zod for request bodies; biome (`npm run check`) before each commit. Branch `feat/career-engine`.
- Env vars: `JOBSPY_URL` (default `http://localhost:8099`), `ANTHROPIC_API_KEY`.

## Review Focus

1. A source failing (LinkedIn 429, Glassdoor 400, an ATS slug returning 404, the sidecar down) never aborts the run; errors are listed in the summary. (Tasks 4, 5, 6)
2. The same job from several boards or on re-runs yields one row, and reposts are not re-scored. (Task 6)
3. Liveness: a 404 or "no longer accepting" page marks a job closed; a network error or 403/429 leaves it unknown and not closed. (Task 7)
4. Empty, very short or non-English descriptions never crash a run and are filtered with a reason. (Tasks 3, 6)
5. A profile with no experience dates, no bullets, or a posting with no extractable requirements gives a valid score of 1.0 with a blocker, never NaN. (Task 7)

## File Structure

- `prisma/schema.prisma`: Part 1 models (all of Part 1, including those the next plan uses)
- `src/lib/search-profiles.ts`, `src/lib/readiness.ts`
- `src/lib/jobs/{detect,discover,live,ghost,fit,score-runner}.ts`, `src/lib/jobs/sources/{types,jobspy,ats,remote}.ts`
- `services/jobspy/{app.py,requirements.txt,Dockerfile,test_app.py}`
- `scripts/{seed-portals,jobs-discover,jobs-score}.ts`, `data/portals.seed.json`, `THIRD_PARTY_NOTICES.md`
- `src/app/search-profiles/page.tsx`, `src/app/jobs/page.tsx`, `src/app/api/{search-profiles,jobs}/**`

---

### Task 1: Schema for Part 1

**Files:** Modify `prisma/schema.prisma`; Modify `.env.example`.

**Interfaces:**
- Produces (Prisma, string fields hold the listed values):
  - `SearchProfile { id, name @unique, enabled Boolean @default(true), jobTypes String[], countries String[], locations String[], remote String @default("any") /* onsite|hybrid|remote|any */, queries String[], excludeKeywords String[], excludeCompanies String[], languages String[] @default(["en"]), maxHoursPerWeek Int?, requireSponsorshipSignal Boolean @default(false), workRightsAuthorized String?, workRightsNeedsSponsorship String?, availabilityAnswer String?, salaryFloor Int?, salaryAnswer String?, minScore Float @default(3.0), cvVariantIds String[], createdAt, updatedAt, jobs JobPosting[] }`
  - `JobPosting { id, searchProfileId String? (relation, onDelete SetNull), source, externalId @unique, url, applyUrl String?, ats @default("unknown"), company, title, location String?, remote Boolean?, language @default("unknown"), sponsorship @default("unknown"), hoursPerWeek Int?, description @db.Text, postedAt DateTime?, fetchedAt @default(now()), seenCount Int @default(1), dedupeKey @@index, status @default("new") /* new|filtered_out|scored|shortlisted|dismissed|applied */, filterReason String?, liveStatus @default("unknown"), liveCheckedAt DateTime?, score JobScore?, application Application? }`
  - `JobScore { id, jobId @unique (relation, onDelete Cascade), score Float, requirements Json, blockers String[], signals String[], summary @db.Text, model, createdAt }`
  - `CompanyPortal { id, company, ats /* greenhouse|lever|ashby */, slug, enabled @default(true), @@unique([ats, slug]) }`
  - `Application { id, jobId @unique (relation, onDelete Cascade), searchProfileId String?, cvVariantId String?, score Float?, status @default("prepared") /* prepared|applied|acknowledged|screen|assessment|interview|offer|rejected|no_response|withdrawn */, alias @unique, summaryText @db.Text @default(""), coverLetterText @db.Text @default(""), answers Json @default("[]"), pdfPath String?, warnings String[], appliedAt DateTime?, firstReplyAt DateTime?, createdAt @default(now()), events EmailEvent[] }`
  - `EmailEvent { id, messageId @unique, applicationId String? (relation, onDelete SetNull), folder, receivedAt, fromAddr, subject, snippet @db.Text, class, confidence Float, createdAt @default(now()) }`
  - `MailSync { id, folder @unique, uidValidity, lastUid Int @default(0) }`

- [ ] **Step 1:** Edit `schema.prisma` as specified. Add to `.env.example`: `JOBSPY_URL="http://localhost:8099"`, `APPLICATION_MAILBOX=""`, `IMAP_HOST=""`, `IMAP_PORT="993"`, `IMAP_USER=""`, `IMAP_PASSWORD=""`, `IMAP_FOLDERS="INBOX,[Gmail]/Spam"`.
- [ ] **Step 2:** Start Docker (`docker compose up -d`), then `npm run db:migrate -- --name career_engine_part1`. Expected: migration applied.
- [ ] **Step 3:** Run `npx prisma validate && npx tsc --noEmit && npx vitest run`. Expected: PASS. Commit: `feat: Part 1 schema (search profiles, jobs, applications, email)`.

---

### Task 2: Search Profiles and readiness

**Files:** Create `src/lib/search-profiles.ts`, `src/lib/readiness.ts`, `src/app/api/search-profiles/route.ts`, `src/app/api/search-profiles/[id]/route.ts`, `src/app/api/search-profiles/starters/route.ts`, `src/app/search-profiles/page.tsx`; Modify `src/app/layout.tsx` (nav "Search profiles", "Jobs"). Test: `src/lib/__tests__/search-profiles.test.ts`, `src/lib/__tests__/readiness.test.ts`, `src/app/api/__tests__/search-profiles-routes.test.ts`.

**Interfaces:**
- Produces:
  - `SearchProfileInput` (zod): `name` non-empty; `jobTypes` subset of `internship|part_time|student_job|full_time`; `remote` one of `onsite|hybrid|remote|any`; `languages` `z.array(z.literal("en")).min(1)`; `minScore` 1–5; `maxHoursPerWeek` 1–60 optional; `salaryFloor` ≥ 0 optional; list fields trimmed non-empty strings.
  - `STARTER_PROFILES: SearchProfileInput[]`: `italy-internship-parttime` (jobTypes internship/part_time/student_job, locations Milan, Rome, Turin and Italy, `maxHoursPerWeek 20`), `italy-fulltime-sponsor` (full_time, Italy, `requireSponsorshipSignal true`), `eu-fulltime-sponsor` (full_time, Germany, Netherlands, Spain, Ireland, `requireSponsorshipSignal true`), `remote-foreign` (remote). Queries are generic ("backend engineer", "full stack developer", "software engineer intern") and Saad edits them. Work-rights answers are left unset.
  - `profileReadiness(): Promise<{ ready: boolean; missing: string[] }>`; missing items are exactly `"Profile"`, `"A role with at least 3 bullets"`, `"A CV variant"`, `"A search profile with work-rights answers"` (an enabled profile with both `workRights*` fields non-empty).
  - `class ReadinessError extends Error { missing: string[] }` and `assertReady(): Promise<void>` (throws `ReadinessError` when `profileReadiness().ready` is false)
  - Routes: `GET/POST /api/search-profiles`, `PUT/DELETE /api/search-profiles/[id]`, `POST /api/search-profiles/starters` (creates those missing by name, returns created names).

- [ ] **Step 1: Write failing tests:** zod rejects `languages: ["it"]` and `minScore: 6`; `POST starters` twice creates each profile once; duplicate name on POST is 409; `profileReadiness` returns all four missing items on an empty database, and `{ ready: true, missing: [] }` when a profile exists, a role has 3 bullets, a `CvVariant` exists and an enabled profile has both answers; an enabled profile with only one answer does not count.
- [ ] **Step 2:** Run `npx vitest run src/lib/__tests__ src/app/api/__tests__/search-profiles-routes.test.ts`. Expected: FAIL.
- [ ] **Step 3:** Implement. Build `/search-profiles`: list, form for every field (arrays as one entry per line), an "Add starter profiles" button, and an inline notice on profiles missing work-rights answers.
- [ ] **Step 4:** Run `npx tsc --noEmit && npx vitest run && npm run check`. Expected: PASS. Commit: `feat: search profiles and readiness gate`.

---

### Task 3: Posting detectors

**Files:** Create `src/lib/jobs/detect.ts`. Test: `src/lib/jobs/__tests__/detect.test.ts`. Modify `package.json` (add `franc-min`).

**Interfaces:**
- Produces:
  - `type Sponsorship = "offered" | "not_offered" | "unknown"`; `detectSponsorship(text: string): Sponsorship`. `offered` phrases: "visa sponsorship", "we sponsor", "sponsorship available", "relocation (support|package|assistance)", "work permit support". `not_offered`: "no (visa )?sponsorship", "unable to sponsor", "cannot sponsor", "do not (offer|provide) (visa )?sponsorship", "without (the need for )?sponsorship", "must (already )?(have|hold) the (legal )?right to work", "must be (legally )?authori[sz]ed to work". `not_offered` wins when both match.
  - `detectHours(text: string): { hoursPerWeek: number | null; partTime: boolean }` (`"10-20 hours per week"` gives 20; `"part-time"` sets `partTime`).
  - `detectLanguage(text: string): "en" | "other" | "unknown"` (`unknown` under 80 characters).
  - `type AtsName = "greenhouse" | "lever" | "ashby" | "workday" | "smartrecruiters" | "personio" | "teamtailor" | "workable" | "recruitee" | "join" | "bamboohr" | "linkedin" | "indeed" | "glassdoor" | "other" | "unknown"`; `detectAts(url: string | null): AtsName` (by host suffix: `greenhouse.io`, `lever.co`, `ashbyhq.com`, `myworkdayjobs.com`, `smartrecruiters.com`, `personio.de`/`personio.com`, `teamtailor.com`, `workable.com`, `recruitee.com`, `join.com`, `bamboohr.com`, `linkedin.com`, `indeed.com`, `glassdoor.com`; `null` is `unknown`; any other host is `other`).
  - `dedupeKey(company: string, title: string): string` (lowercase, punctuation removed, whitespace collapsed, a trailing `(m/f/d)`, `(f/m/x)` or `(remote)` removed, joined as `company|title`).

- [ ] **Step 1: Write failing tests:** "We offer visa sponsorship" is `offered`; "No sponsorship available" is `not_offered`; text with both "visa sponsorship" and "unable to sponsor" is `not_offered`; "10-20 hours per week" gives 20; "Part-time role" gives `partTime: true` and `hoursPerWeek: null`; an English paragraph is `en`, an Italian paragraph `other`, "Hi" is `unknown`; `detectAts("https://boards.greenhouse.io/x/jobs/1")` is `greenhouse`, `detectAts(null)` is `unknown`, `detectAts("https://careers.acme.com/x")` is `other`; `dedupeKey("ACME, Inc.", "Backend Engineer (m/f/d)")` equals `dedupeKey("Acme Inc", "backend engineer")`.
- [ ] **Step 2:** Run `npx vitest run src/lib/jobs/__tests__/detect.test.ts`. Expected: FAIL.
- [ ] **Step 3:** Implement the five functions. `franc-min` returns ISO 639-3 (`eng` is English).
- [ ] **Step 4:** Run `npx vitest run && npm run check`. Expected: PASS. Commit: `feat: job posting detectors`.

---

### Task 4: JobSpy sidecar and client

**Files:** Create `services/jobspy/{app.py,requirements.txt,Dockerfile,test_app.py}`, `src/lib/jobs/sources/types.ts`, `src/lib/jobs/sources/jobspy.ts`. Modify `docker-compose.yml` (service `jobspy`, port 8099). Test: `src/lib/jobs/sources/__tests__/jobspy.test.ts`.

**Interfaces:**
- Produces (`types.ts`):
  - `type RawJob = { source: string; externalId: string; url: string; applyUrl: string | null; company: string; title: string; location: string | null; remote: boolean | null; description: string; postedAt: Date | null; salary: { min: number | null; max: number | null; currency: string | null } | null }`
  - `type SourceResult = { jobs: RawJob[]; errors: string[] }`
- Produces (`jobspy.ts`):
  - `type JobspyQuery = { searchTerm: string; location: string; country: string; remote: boolean; sites: ("linkedin" | "indeed" | "glassdoor")[]; resultsWanted: number; hoursOld: number }`
  - `searchJobspy(q: JobspyQuery, f?: typeof fetch, baseUrl?: string): Promise<SourceResult>`
- Sidecar `POST /search` takes the same fields in snake_case and returns `{ rows: [{ site, id, job_url, job_url_direct, title, company, location, is_remote, description, date_posted, min_amount, max_amount, currency }], errors: string[] }`. It pins `python-jobspy`, retries once after 60 s on a 429, and never returns an HTTP error for a site failure (it lists it in `errors`).

- [ ] **Step 1: Write failing tests** (`jobspy.test.ts`, fake `fetch`): a row maps to `source: "jobspy_indeed"`, `externalId: "indeed:abc"`, `applyUrl` from `job_url_direct`; a row without `job_url_direct` has `applyUrl: null`; a rejected `fetch` (sidecar down) returns `{ jobs: [], errors: [<message>] }` and does not throw; a non-200 response returns an error entry; `errors` from the sidecar are passed through.
- [ ] **Step 2:** Run `npx vitest run src/lib/jobs/sources`. Expected: FAIL.
- [ ] **Step 3:** Implement the client and the sidecar. `test_app.py` (pytest, JobSpy mocked) checks the row mapping and that a failing site becomes an `errors` entry.
- [ ] **Step 4:** Run `npx vitest run && npm run check`, then `docker compose up -d --build jobspy` and `curl -s -X POST localhost:8099/search -H 'content-type: application/json' -d '{"search_term":"backend engineer","location":"Italy","country":"italy","remote":false,"sites":["indeed"],"results_wanted":3,"hours_old":168}'`. Expected: JSON with `rows`. Commit: `feat: JobSpy sidecar and client`.

---

### Task 5: Board and remote sources, portal seed

**Files:** Create `src/lib/jobs/sources/ats.ts`, `src/lib/jobs/sources/remote.ts`, `scripts/seed-portals.ts`, `data/portals.seed.json`, `THIRD_PARTY_NOTICES.md`, fixtures in `src/lib/jobs/sources/__fixtures__/`. Modify `package.json` (scripts `portals:seed`). Test: `src/lib/jobs/sources/__tests__/ats.test.ts`, `remote.test.ts`.

**Interfaces:**
- Consumes: `RawJob`, `SourceResult` (Task 4).
- Produces:
  - `fetchBoard(portal: { ats: "greenhouse" | "lever" | "ashby"; slug: string; company: string }, f?: typeof fetch): Promise<SourceResult>`
  - `fetchRemotive(query: string, f?: typeof fetch): Promise<SourceResult>`, `fetchRemoteOk(f?: typeof fetch): Promise<SourceResult>`
  - `htmlToText(html: string): string` (tags removed, entities decoded, whitespace collapsed)

Endpoints: Greenhouse `https://boards-api.greenhouse.io/v1/boards/{slug}/jobs?content=true` (`jobs[].{id,title,absolute_url,location.name,content,updated_at}`); Lever `https://api.lever.co/v0/postings/{slug}?mode=json` (array of `{id,text,hostedUrl,applyUrl,categories.location,descriptionPlain,createdAt}`); Ashby `https://api.ashbyhq.com/posting-api/job-board/{slug}?includeCompensation=true` (`jobs[].{id,title,location,isRemote,jobUrl,applyUrl,descriptionPlain,publishedAt}`); Remotive `https://remotive.com/api/remote-jobs?search={query}`; RemoteOK `https://remoteok.com/api` (first array item is a legal notice, skip it). Verify the response shapes against live responses and save trimmed samples as fixtures. All jobs from a board are returned; location filtering happens in Task 6.

- [ ] **Step 1: Write failing tests** against fixtures: each source maps to `RawJob`s with `source` `greenhouse|lever|ashby|remotive|remoteok`, `externalId` `{source}:{id}`, text from HTML via `htmlToText`; a 404 for a slug returns `{ jobs: [], errors: [<slug message>] }`; the RemoteOK legal notice item is skipped; Lever `createdAt` (ms) becomes `postedAt`.
- [ ] **Step 2:** Run `npx vitest run src/lib/jobs/sources`. Expected: FAIL.
- [ ] **Step 3:** Implement. For the seed, fetch career-ops `templates/portals.example.yml` (MIT, `https://github.com/career-ops-hq/career-ops`), keep the Greenhouse, Lever and Ashby entries, verify each slug returns HTTP 200 from its API, and write the verified ones to `data/portals.seed.json` (`[{company, ats, slug}]`). If the file is unavailable or in a different shape, seed up to 30 slugs you verify live. `scripts/seed-portals.ts` upserts `CompanyPortal` by `(ats, slug)`. `THIRD_PARTY_NOTICES.md` carries career-ops' MIT notice.
- [ ] **Step 4:** Run `npx vitest run && npm run check && npm run portals:seed`. Expected: PASS and a row count printed. Commit: `feat: ATS board and remote job sources`.

---

### Task 6: Discovery runner and filters

**Files:** Create `src/lib/jobs/discover.ts`, `scripts/jobs-discover.ts`, `src/app/api/jobs/discover/route.ts`. Modify `package.json` (script `jobs:discover`). Test: `src/lib/jobs/__tests__/discover.test.ts`, `src/app/api/__tests__/jobs-discover.test.ts`.

**Interfaces:**
- Consumes: sources (Tasks 4–5), detectors (Task 3), `profileReadiness` (Task 2).
- Produces:
  - `type NormalizedJob = RawJob & { ats: AtsName; language: "en" | "other" | "unknown"; sponsorship: Sponsorship; hoursPerWeek: number | null; dedupeKey: string }`
  - `normalizeJob(raw: RawJob): NormalizedJob` (ATS from `applyUrl ?? url`; detectors on `title + description`)
  - `applyFilters(job: NormalizedJob, p: SearchProfile): { pass: true } | { pass: false; reason: string }`
  - `type DiscoverySummary = { profiles: { name: string; fetched: number; created: number; duplicates: number; filteredOut: Record<string, number>; errors: string[] }[] }`
  - `runDiscovery(deps?: { jobspy?: typeof searchJobspy; board?: typeof fetchBoard; remotive?: typeof fetchRemotive; remoteok?: typeof fetchRemoteOk; sleep?: (ms: number) => Promise<void> }): Promise<DiscoverySummary>`; throws `ReadinessError` (carries `missing: string[]`) when the gate is not ready.
  - `POST /api/jobs/discover` returns the summary, or 409 `{ missing }`.

Filter order and reasons: `no_description` (empty or under 40 characters); `excluded_company`; `excluded_keyword` (title or description); `no_title_match` (the title contains a word of length 3+ from some `queries` entry); `language` (language is not in `p.languages` and is not `unknown`); `location` (profile `remote` is `onsite`/`hybrid`: location text must contain a country or location of the profile, case-insensitive; `remote`: job `remote` true or location contains "remote"; `any`: either); `sponsorship` (job says `not_offered` while the profile's `workRightsNeedsSponsorship` starts with "yes", or `requireSponsorshipSignal` is true and the signal is not `offered`); `hours` (`maxHoursPerWeek` set and the job's `hoursPerWeek` exceeds it). Jobs that pass are created with status `new`; others with `filtered_out` and `filterReason`.

Run behavior: for each enabled profile and each `queries × locations` pair, one `jobspy` call (sites linkedin, indeed, glassdoor; `resultsWanted` 30; `hoursOld` 168), with `sleep(20000)` between calls; boards are fetched once per run for all enabled `CompanyPortal`s and shared by every profile; Remotive and RemoteOK run for profiles with `remote` of `remote` or `any`. Dedupe: skip an existing `externalId`; if an existing non-dismissed job has the same `dedupeKey`, increment its `seenCount`, fill its `applyUrl` if it was empty, and count a duplicate. Each source call is wrapped so errors go into the profile's `errors` and the run continues. The job's `searchProfileId` is the profile that first found it.

- [ ] **Step 1: Write failing tests** (prisma and sources faked):
  - each filter reason with a minimal profile and job
  - a 429-style error from `jobspy` and a throwing `board` are recorded in `errors` and the run still creates jobs from the other sources
  - the same job returned by two sources creates one row with `seenCount` 2
  - running discovery twice creates no new rows the second time
  - a job with a 10-character description is `filtered_out` with `no_description`
  - `runDiscovery` throws `ReadinessError` when not ready, and the route returns 409 with `missing`
  - `sleep` is called between jobspy calls
- [ ] **Step 2:** Run `npx vitest run src/lib/jobs/__tests__/discover.test.ts src/app/api/__tests__/jobs-discover.test.ts`. Expected: FAIL.
- [ ] **Step 3:** Implement. The CLI prints the summary.
- [ ] **Step 4:** Run `npx tsc --noEmit && npx vitest run && npm run check`. Expected: PASS. Commit: `feat: job discovery runner and filters`.

---

### Task 7: Liveness, ghost signals and evidence-based fit

**Files:** Create `src/lib/jobs/live.ts`, `src/lib/jobs/ghost.ts`, `src/lib/jobs/fit.ts`. Test: `src/lib/jobs/__tests__/{live,ghost,fit}.test.ts`.

**Interfaces:**
- Consumes: `ProfileSnapshot` (`src/lib/types.ts`), `completeJson` (`src/lib/llm/index.ts`), `AtsName`.
- Produces:
  - `checkLive(job: { url: string; applyUrl: string | null; ats: AtsName }, f?: typeof fetch): Promise<"open" | "closed" | "unknown">`: for `greenhouse`, `lever`, `ashby`, `workday`, `smartrecruiters`, `personio`, `teamtailor`, `workable`, `recruitee`, `join`, `bamboohr`, `other`: GET the `applyUrl ?? url`; 404 or 410, or body text matching `/no longer (accepting|available)|position has been filled|job (has )?expired|page not found/i`, is `closed`; 200 otherwise is `open`; errors, 403, 429 and 5xx are `unknown`. `linkedin`, `indeed`, `glassdoor` and `unknown` return `unknown` without a request.
  - `ghostSignals(job: { postedAt: Date | null; description: string; location: string | null; seenCount: number }, now: Date): string[]`: `"Posted over 45 days ago"`, `"Listed on 3 or more boards"` (`seenCount >= 3`), `"Very short description"` (under 300 characters), `"No location"`.
  - `type Requirement = { text: string; must: boolean }`; `type MatchedRequirement = Requirement & { covered: boolean; bulletId: string | null; evidence: string | null }`
  - `matchRequirement(req: Requirement, snapshot: ProfileSnapshot): MatchedRequirement`: tokens are lowercase words of 3+ characters minus stop words. A bullet covers the requirement when it shares 2 or more tokens, or when a skill named in the requirement appears in the bullet's `skills` or text. The highest-overlap bullet is the evidence (`bulletId`, its text). A requirement naming a skill that the profile lists but no bullet mentions is covered with `bulletId: null` and `evidence: "Skill: <name>"`.
  - `totalExperienceYears(experiences: { startDate: string; endDate: string | null }[], now: Date): number` (union of intervals, so overlapping roles are not double-counted; a null end date is `now`)
  - `requiredYears(text: string): number | null` (largest N in "N+ years", "N years of", "at least N years")
  - `computeScore(input: { matched: MatchedRequirement[]; requiredYears: number | null; experienceYears: number; signals: string[] }): { score: number; blockers: string[] }`: coverage is covered must-haves over must-haves (over all requirements when none is a must-have); with no requirements the score is `1.0` with blocker `"No requirements could be extracted"`. `score = clamp(1 + 4 * coverage - (signals.length > 0 ? 0.5 : 0) - (yearsBlocker ? 1 : 0), 1, 5)`, rounded to one decimal. `yearsBlocker` is `requiredYears > experienceYears + 1`, with the blocker text `"Requires N+ years; you have X.Y"`.
  - `scoreJob(job: { title: string; company: string; description: string }, snapshot: ProfileSnapshot, signals: string[], now: Date, llm?: typeof completeJson): Promise<{ score: number; requirements: MatchedRequirement[]; blockers: string[]; summary: string; model: string }>`: one `completeJson` call with `claude-haiku-5-5`, schema `{ requirements: { text: string; must: boolean }[] (max 15), summary: string }`, sending only the title, company and description.

- [ ] **Step 1: Write failing tests:**
  - `checkLive`: a 404 gives `closed`; a 200 page containing "This position is no longer accepting applications" gives `closed`; a 200 normal page gives `open`; a rejected fetch and a 429 give `unknown`; a LinkedIn URL gives `unknown` and `fetch` is not called
  - `ghostSignals`: a 60-day-old, 3-board, 100-character posting returns three signals; a fresh full posting returns `[]`
  - `matchRequirement`: "Experience with PostgreSQL and TypeScript" is covered by a bullet that mentions both, with that bullet's id; a requirement about "Kubernetes" with no bullet or skill is not covered; a listed skill with no bullet is covered with `bulletId: null`
  - `totalExperienceYears`: two overlapping roles count the union once; a null end date counts to `now`; an empty list gives 0
  - `requiredYears("5+ years of experience")` is 5, and `"no years mentioned"` gives null
  - `computeScore`: 3 of 4 must-haves covered gives `4.0`; a "5+ years" requirement against 2.0 years of experience adds a blocker and lowers the score by 1; empty requirements give `1.0` and the blocker; the score is never `NaN` and stays between 1 and 5
  - `scoreJob` with a fake `llm`: the prompt contains the posting text and none of the snapshot's bullets or name
- [ ] **Step 2:** Run `npx vitest run src/lib/jobs/__tests__`. Expected: FAIL.
- [ ] **Step 3:** Implement the three modules.
- [ ] **Step 4:** Run `npx vitest run && npm run check`. Expected: PASS. Commit: `feat: liveness, ghost signals and evidence-based job fit`.

---

### Task 8: Scoring runner and job routes

**Files:** Create `src/lib/jobs/score-runner.ts`, `scripts/jobs-score.ts`, `src/app/api/jobs/route.ts`, `src/app/api/jobs/score/route.ts`, `src/app/api/jobs/[id]/dismiss/route.ts`. Modify `package.json` (script `jobs:score`). Test: `src/lib/jobs/__tests__/score-runner.test.ts`, `src/app/api/__tests__/jobs-routes.test.ts`.

**Interfaces:**
- Consumes: Task 7 functions, `loadProfileSnapshot`, `profileReadiness`.
- Produces:
  - `type ScoreRunSummary = { scored: number; shortlisted: number; closed: number; errors: string[] }`
  - `scoreNewJobs(opts?: { limit?: number }, deps?: { live?: typeof checkLive; score?: typeof scoreJob; now?: () => Date }): Promise<ScoreRunSummary>` (default limit 40)
  - `GET /api/jobs?status=&profileId=&minScore=&q=` returns `{ ready: boolean; missing: string[]; jobs: JobRow[] }`, where `JobRow` is the job with its `score` (default `status=shortlisted`) and `jobs` is empty when not ready; `POST /api/jobs/score` returns the summary (409 `{ missing }` when not ready); `POST /api/jobs/[id]/dismiss` sets status `dismissed`.

Behavior: take `new` jobs newest first. `checkLive`; if `closed`, set status `filtered_out`, `filterReason "closed"`, `liveStatus "closed"` and skip scoring. Otherwise compute `ghostSignals`, `scoreJob`, store the `JobScore` (`signals` are the ghost signals), set `liveStatus` and `liveCheckedAt`, then `shortlisted` when `score >= profile.minScore` and `blockers` is empty, else `scored`. A failure on one job (LLM error) leaves it `new`, adds one line to `errors`, and the run continues.

- [ ] **Step 1: Write failing tests** (prisma and deps faked): a closed job is `filtered_out` with `filterReason "closed"` and `score` is not called; a job at 4.0 with no blockers and a profile `minScore` of 3.0 becomes `shortlisted`; a 4.5 score with one blocker becomes `scored`; an `unknown` liveness does not close it; a `score` that throws leaves that job `new`, records an error, and the next job is still scored; a repeat run does not re-score `scored` jobs; `GET /api/jobs` filters by status and `minScore`; dismiss sets `dismissed`.
- [ ] **Step 2:** Run `npx vitest run src/lib/jobs/__tests__/score-runner.test.ts src/app/api/__tests__/jobs-routes.test.ts`. Expected: FAIL.
- [ ] **Step 3:** Implement. The CLI prints the summary.
- [ ] **Step 4:** Run `npx tsc --noEmit && npx vitest run && npm run check`. Expected: PASS. Commit: `feat: job scoring runner and routes`.

---

### Task 9: Jobs page

**Files:** Create `src/app/jobs/page.tsx`. Modify `src/app/layout.tsx` if the nav link is not there.

- [ ] **Step 1:** Build `/jobs` following the style of `src/app/profile/page.tsx`:
  - When `GET /api/jobs` returns `ready: false`, show the checklist from `missing` with links: Profile → `/profile`, role with bullets → `/candidates` and `/profile`, CV variant → `/cv-variants`, search profile → `/search-profiles`.
  - Otherwise show filters (search profile, status with default "shortlisted", minimum score, text) and a table: title and company, location, score badge, ATS badge, source, liveness, ghost-signal chips, blockers, and an expandable requirement list (covered with the evidence text, or missing).
  - Actions per row: "Open posting" (new tab to `applyUrl ?? url`), "Dismiss". Page-level buttons: "Discover now" (`POST /api/jobs/discover`) and "Score new" (`POST /api/jobs/score`), each showing the returned summary.
  - Footer: "Remote listings from Remotive and RemoteOK" with a link to `https://remoteok.com`.
- [ ] **Step 2:** Run `npx tsc --noEmit && npm run check`. Expected: PASS. Manually check the page renders (`npm run dev`, open `/jobs`) in both the not-ready and ready states.
- [ ] **Step 3:** Commit: `feat: jobs shortlist page`.

---

### Task 10: README and end-to-end check

**Files:** Modify `README.md`.

- [ ] **Step 1:** Document the new pages and commands (`npm run jobs:discover`, `npm run jobs:score`, `npm run portals:seed`, the jobspy service), the env vars, and the manual-first flow.
- [ ] **Step 2: End to end** (needs the S1 profile slice done, `ANTHROPIC_API_KEY`, Docker): `docker compose up -d --build`; open `/search-profiles`, add the starter profiles, edit queries, set work-rights answers on at least one; `npm run portals:seed`; `npm run jobs:discover` and read the summary and `errors`; `npm run jobs:score`; open `/jobs` and check that scores, coverage evidence, ghost chips and liveness look right on five real jobs; run discovery again and confirm no new duplicates.
- [ ] **Step 3:** Run `npx tsc --noEmit && npx vitest run && npm run check`. Expected: PASS. Commit: `docs: README for search and shortlist`.
