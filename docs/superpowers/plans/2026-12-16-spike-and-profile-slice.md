# Career Engine: Spike and Profile Slice (S1) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Commit the existing work, measure real job-channel coverage with a throwaway spike, then build the lite profile slice: LinkedIn import, a Shortcut/GitHub metrics and candidate-bullet generator with a review page, and named CV variants.

**Architecture:** Existing Tailr database and pages stay the single profile store. Collectors (`src/lib/collect/*`) fetch Shortcut and GitHub activity as stats and titles only. A sanitizer strips secrets and client names before Claude (`src/lib/llm/`) drafts candidate bullets into `saved/candidates.json`. A `/candidates` page lets Saad edit, add impact metrics and accept them as normal bullets. `CvVariant` rows hold 3–5 named CV selections.

**Tech Stack:** Next.js 15, Prisma 5 / Postgres, vitest, biome, zod, `@anthropic-ai/sdk`, `jszip`, `csv-parse`; Python 3 venv with `python-jobspy` and `langdetect` for the spike only.

**Spec:** `docs/superpowers/specs/2026-12-16-career-engine-design.md`. This plan covers the spike and S1 only. S2 (search profiles, discovery, scoring), S3 (apply engine) and S4 (email, insights) are planned after the spike report is reviewed, because the spike decides which adapters S3 builds.

## Global Constraints

- Local first: Postgres from docker-compose (`localhost:55432`). No auth, no hosting. The database is sample data, so additive migrations are fine.
- Work on branch `feat/career-engine`. Run `npm run check` (biome) before each commit.
- All new LLM calls use Claude through `src/lib/llm/index.ts` (`ANTHROPIC_API_KEY`, default model `claude-sonnet-5-5`). The existing Gemini code (`src/lib/tailoring.ts`, `src/lib/cover-letter.ts`) and the `/generate` page are **not touched**.
- Only titles, short PR/story text and numeric stats go to an LLM. Never file contents. Secrets and client names are stripped first (`sanitizeText`), and outputs are sanitized again.
- Imports never overwrite existing rows. Natural-key duplicates are skipped.
- English only. Job-language settings and Italian generation are out of scope for this slice.
- Tests follow the existing patterns: vitest with `vi.hoisted` prisma mocks (`src/lib/__tests__/profile-snapshot.test.ts`, `src/app/api/__tests__/crud-routes.test.ts`). External HTTP is injected as `f: typeof fetch` and faked in tests.
- Env vars: `ANTHROPIC_API_KEY`, `SHORTCUT_API_TOKEN` (already set in Saad's shell), `GITHUB_TOKEN`, optional `GITHUB_TOKEN_PERSONAL`.

## Review Focus

1. LinkedIn export quirks: BOM, quoted multi-line descriptions, missing CSV files, empty `Finished On` (current role), year-only and `Mon YYYY` dates. (Task 4)
2. Running an import or accepting a candidate twice creates no duplicates. (Tasks 5, 11)
3. API failures: GitHub 403 rate limit, Shortcut 401, empty histories. A clear error, and no half-written candidates file. (Tasks 7, 8, 10)
4. A blocked client name or a secret in source text never reaches the LLM prompt or the saved output. (Tasks 6, 9)
5. The LLM returns malformed JSON, out-of-range source references or unknown fields: invalid items are dropped and the file stays valid. (Task 9)

## File Structure

- `prisma/schema.prisma`, `prisma/seed.ts`: schema additions, guarded seed
- `spikes/coverage/`: throwaway Python spike and its report
- `src/lib/linkedin/{parse,import}.ts`: ZIP parsing and import
- `src/lib/{sanitize,ingest-config}.ts`: sanitizer and config loader
- `src/lib/collect/{shortcut,github}.ts`: collectors
- `src/lib/llm/index.ts`: Claude JSON wrapper
- `src/lib/candidates/{draft,build,store}.ts`: drafting, orchestration, file store
- `scripts/gen-candidates.ts`: CLI
- `src/app/{import,candidates,cv-variants}/page.tsx` and `src/app/api/{import/linkedin,candidates,cv-variants}/**`

---

### Task 1: Housekeeping and guarded seed

**Files:**
- Create: `src/lib/seed-guard.ts`, `src/lib/__tests__/seed-guard.test.ts`
- Modify: `prisma/seed.ts`, `.env.example`, `README.md` (seed note), `.gitignore`

**Interfaces:**
- Produces: `assertSeedable(existingRows: number, argv: string[]): void`

- [ ] **Step 1:** Confirm `node --version` is v20 or newer (needed for `tsx --env-file`); if `node` is not on PATH, load it first (for example `source ~/.nvm/nvm.sh`). Then `git checkout -b feat/career-engine` and run `npm test`; record the baseline result.
- [ ] **Step 2:** Run `git check-ignore .env saved`. Expected: both printed.
- [ ] **Step 3:** Commit the existing uncommitted work, excluding `docs/`: `git add .env.example .gitignore package.json package-lock.json src prisma && git commit -m "feat: PDF save route, GitHub project import, generate page updates"`.
- [ ] **Step 4: Write failing tests** in `seed-guard.test.ts`: `assertSeedable(0, [])` does not throw; `assertSeedable(3, [])` throws matching `/--force/`; `assertSeedable(3, ["--force"])` does not throw.
- [ ] **Step 5:** Run `npx vitest run src/lib/__tests__/seed-guard.test.ts`. Expected: FAIL (module not found).
- [ ] **Step 6:** Implement `assertSeedable`. In `prisma/seed.ts`, before any `deleteMany`, call it with the sum of `count()` over profile, experience, project, skill and education, and `process.argv`.
- [ ] **Step 7:** Add `ANTHROPIC_API_KEY=""`, `SHORTCUT_API_TOKEN=""` and `GITHUB_TOKEN_PERSONAL=""` to `.env.example`. Add `ingest.config.json`, `spikes/coverage/.venv/` and `spikes/coverage/out/` to `.gitignore` *(as built: only `ingest.config.json`; the spike folder does not exist)*. Add one README line: `npx prisma db seed -- --force` is needed on a non-empty database.
- [ ] **Step 8:** Run `npx vitest run && npm run check`. Expected: PASS. Commit the guard, then `git add docs && git commit -m "docs: career engine design and plans"`.

---

### Task 2: Coverage spike (throwaway)

A spike gets no tests. It runs once, produces a report that Saad reads, and does not block Tasks 3–13.

**Files:**
- Create: `spikes/coverage/profiles.json`, `spikes/coverage/run.py`, `spikes/coverage/README.md`, `spikes/coverage/report.md` (generated)

**Interfaces:**
- Produces: `report.md` with, per search profile: rows per site, unique jobs after de-duplication, the share of jobs in English, counts by sponsorship signal, stated-hours counts, a table of apply-URL hosts with ATS names, and the decision-rule verdict.

- [ ] **Step 1:** Create a venv at `spikes/coverage/.venv` and install `python-jobspy` and `langdetect`. The system Python is 3.15, which may lack wheels for pandas or numpy; if install fails, use Python 3.12 (`uv venv --python 3.12` or pyenv) and say so in the README.
- [ ] **Step 2:** Write `profiles.json` with four profiles: `italy-internship-parttime`, `italy-fulltime-sponsor`, `eu-fulltime-sponsor` and `remote-foreign`. Each has `queries[]`, `locations[]` of `{location, country}` (Indeed's `country_indeed` name, for example `italy`, `germany`), `is_remote`, and a `max_hours_per_week` for the part-time profile. Defaults: internship/part-time queries such as "software engineer intern", "backend developer intern", "junior developer part-time" across Milan, Rome, Turin and Italy; full-time queries such as "backend engineer", "full stack developer" and "software engineer visa sponsorship"; EU locations Germany, Netherlands, Spain and Ireland; remote queries "backend engineer remote". Saad edits these.
- [ ] **Step 3:** Implement `run.py`: for each profile, query and location call `jobspy.scrape_jobs(site_name=["linkedin","indeed","glassdoor"], search_term, location, is_remote, results_wanted=30, hours_old=168, country_indeed)`. Check the installed version's signature for the description-fetch flag and enable it only for Indeed and Glassdoor by default (flag in `profiles.json` for LinkedIn). Sleep 20 s between LinkedIn calls; on a 429, wait 60 s and retry once; catch per-call exceptions into an `errors` list. Zero rows, or a site that fails, appears in the report and never crashes the run. Raw rows go to `spikes/coverage/out/` (git-ignored).
- [ ] **Step 4:** In the same script, classify each unique job (dedupe on lowercased company + title):
  - **language:** `langdetect` on descriptions of 200+ characters, else `unknown`
  - **sponsorship:** `offered` (phrases like "visa sponsorship", "we sponsor", "relocation support"), `not_offered` ("no sponsorship", "without sponsorship", "must have the right to work"), else `unknown`
  - **hours:** a regex for "N hours per week" and "part-time"
  - **ATS from the apply URL host** (`job_url_direct` when present): `greenhouse.io`, `lever.co`, `ashbyhq.com` are supported; also tally `myworkdayjobs.com`, `smartrecruiters.com`, `personio`, `teamtailor.com`, `workable.com`, `recruitee.com`, `join.com`, `bamboohr.com`, and `other:<host>`; jobs with no direct URL go to `no_direct_url` (never counted as supported)
- [ ] **Step 5:** Compute and print per profile: filter-passing jobs (English or unknown language, sponsorship not `not_offered`, hours unknown or at most `max_hours_per_week`), the supported share of passing jobs, supported jobs per week (passing supported count divided by 1, because `hours_old=168`), and the top 10 apply hosts. Print the spec's verdict per profile: 30% or more supported and at least 25 supported jobs a week means "build S3 as designed"; 10–30% means "adapters for the supported ones, manual queue for the rest"; under 10% means "manual packet queue only".
- [ ] **Step 6:** Run `spikes/coverage/.venv/bin/python spikes/coverage/run.py`. Expected: `report.md` exists and contains all four profiles, even if some have zero rows. Read it and fix script bugs only.
- [ ] **Step 7:** Commit: `git add spikes docs && git commit -m "spike: apply-channel coverage report"`. Then stop and show Saad the report; S2/S3 planning waits for it. *(As built: this step was never run and planning did not wait for it; see "As built (Part 1)" in the spec.)*

---

### Task 3: Schema additions and bullet metric

**Files:**
- Modify: `prisma/schema.prisma`, `src/app/api/experiences/[id]/bullets/route.ts`, `src/app/api/projects/[id]/bullets/route.ts`, `src/app/api/experience-bullets/[id]/route.ts`, `src/app/api/project-bullets/[id]/route.ts`
- Test: `src/app/api/__tests__/crud-routes.test.ts`

**Interfaces:**
- Produces (Prisma): `ExperienceBullet.metric String?`, `ProjectBullet.metric String?`; `Certification { id, name, issuer String?, date DateTime?, url String? }`; `Language { id, name String @unique, proficiency String? }`; `CvVariant { id, name String @unique, summary String @db.Text @default(""), skillOrder String[], experienceBulletIds String[], projectIds String[], createdAt, updatedAt }`.

- [ ] **Step 1: Write failing tests** in `crud-routes.test.ts`: `POST` to each bullets route with `metric: "40% fewer errors"` passes `metric: "40% fewer errors"` into the `create` data; `PUT` to each bullet `[id]` route with `metric: null` passes `metric: null` into `update`; a body without `metric` passes `metric: undefined`.
- [ ] **Step 2:** Run `npx vitest run src/app/api/__tests__/crud-routes.test.ts`. Expected: FAIL.
- [ ] **Step 3:** Edit `schema.prisma` as specified, and make the four routes accept an optional `metric` (string or null).
- [ ] **Step 4:** Start Docker Desktop, `docker compose up -d`, then `npm run db:migrate -- --name career_engine_profile`. Expected: migration applied, existing sample rows kept.
- [ ] **Step 5:** Run `npx prisma validate && npx tsc --noEmit && npx vitest run && npm run check`. Expected: PASS. Commit: `feat: bullet metric, certification, language and CV variant models`.

---

### Task 4: LinkedIn ZIP parser

**Files:**
- Create: `src/lib/linkedin/parse.ts`
- Test: `src/lib/linkedin/__tests__/parse.test.ts`
- Modify: `package.json` (add `jszip`, `csv-parse`)

**Interfaces:**
- Produces:
  - `type ParsedLinkedIn = { summary: string | null; location: string | null; positions: { company: string; role: string; location: string | null; startDate: Date; endDate: Date | null; description: string | null }[]; education: { institution: string; degree: string; startDate: Date | null; endDate: Date | null }[]; skills: string[]; certifications: { name: string; issuer: string | null; date: Date | null; url: string | null }[]; languages: { name: string; proficiency: string | null }[] }`
  - `parseLinkedInDate(s: string): Date | null` (`"Jan 2022"` becomes `2022-01-01T00:00:00Z`, `"2019"` becomes `2019-01-01T00:00:00Z`, `""` becomes `null`)
  - `parseLinkedInZip(buf: Buffer): Promise<ParsedLinkedIn>`

CSV files and columns (verify against Saad's real export in Task 13): `Profile.csv` (`Summary`, `Geo Location`), `Positions.csv` (`Company Name`, `Title`, `Description`, `Location`, `Started On`, `Finished On`), `Education.csv` (`School Name`, `Degree Name`, `Start Date`, `End Date`), `Skills.csv` (`Name`), `Certifications.csv` (`Name`, `Url`, `Authority`, `Started On`), `Languages.csv` (`Name`, `Proficiency`).

- [ ] **Step 1: Write failing tests** that build a ZIP in memory with `jszip`:
  - an empty `Finished On` gives `endDate: null`
  - a UTF-8 BOM before the first header is ignored
  - a quoted multi-line description keeps its line breaks
  - a ZIP without `Certifications.csv` gives `certifications: []`
  - `parseLinkedInDate("2019")` equals `new Date(Date.UTC(2019,0,1))` and `parseLinkedInDate("Jan 2022")` equals `new Date(Date.UTC(2022,0,1))`
  - a position with no `Started On` is left out of `positions`
  - a buffer that is not a ZIP rejects with an error matching `/zip/i`
- [ ] **Step 2:** Run `npx vitest run src/lib/linkedin`. Expected: FAIL.
- [ ] **Step 3:** Implement with `jszip` and `csv-parse/sync` (`bom: true`, `columns: true`, `relax_column_count: true`). Missing files give empty lists.
- [ ] **Step 4:** Run `npx vitest run && npm run check`. Expected: PASS. Commit: `feat: LinkedIn export parser`.

---

### Task 5: LinkedIn import, route and page

**Files:**
- Create: `src/lib/linkedin/import.ts`, `src/app/api/import/linkedin/route.ts`, `src/app/import/page.tsx`
- Modify: `src/app/layout.tsx` (nav links "Import", "Candidates", "CV variants")
- Test: `src/lib/linkedin/__tests__/import.test.ts`, `src/app/api/__tests__/import-linkedin.test.ts`

**Interfaces:**
- Consumes: `ParsedLinkedIn` (Task 4).
- Produces:
  - `type Counts = { created: number; skipped: number }`
  - `type ImportSummary = Record<"experiences" | "education" | "skills" | "certifications" | "languages", Counts>`
  - `importLinkedIn(parsed: ParsedLinkedIn): Promise<ImportSummary>`
  - `POST /api/import/linkedin`: multipart field `file`, returns `ImportSummary` (400 when the file is missing or is not a ZIP).

Matching rules (case-insensitive, trimmed): Experience by company + role + startDate; Education by institution + degree (a row without a start date is skipped, because `Education.startDate` is required); Skill by name; Certification by name + issuer; Language by name. A new Skill gets `category "Other"`, `proficiency 2`, `yearsExperience 0`. A new Experience gets `order` equal to its index in the file, and each non-empty line of its description (leading `•`, `-`, `*` stripped) becomes an `ExperienceBullet`. Existing experiences get no bullets and no edits. Profile `summary` and `location` are filled only when a Profile exists and the field is empty.

- [ ] **Step 1: Write failing tests** (prisma mocked, extending the mock with `certification` and `language`):
  - a new position creates an Experience and one bullet per description line
  - the same position already present is counted as `skipped` and creates nothing, and a second `importLinkedIn` call with the same data creates nothing
  - an education row without a start date is counted as `skipped`
  - existing Profile with a non-empty `summary` is not updated; with an empty one it is
  - route: no file returns 400; a valid ZIP returns the summary
- [ ] **Step 2:** Run `npx vitest run src/lib/linkedin src/app/api/__tests__/import-linkedin.test.ts`. Expected: FAIL.
- [ ] **Step 3:** Implement the importer and the route (`await req.formData()`, `Buffer.from(await file.arrayBuffer())`). Build `/import` with a file input and a summary table, following the style of `src/app/profile/page.tsx`. Add the nav links.
- [ ] **Step 4:** Run `npx tsc --noEmit && npx vitest run && npm run check`. Expected: PASS. Commit: `feat: LinkedIn import route and page`.

---

### Task 6: Sanitizer and ingest config

**Files:**
- Create: `src/lib/sanitize.ts`, `src/lib/ingest-config.ts`, `ingest.config.example.json`
- Test: `src/lib/__tests__/sanitize.test.ts`, `src/lib/__tests__/ingest-config.test.ts`

**Interfaces:**
- Produces:
  - `type IngestConfig = { blockedClientNames: string[]; orgCompanies: Record<string, string>; currentCompany: string | null; githubAccounts: { login: string; tokenEnv: string | null }[] }`
  - `loadIngestConfig(path = "ingest.config.json"): IngestConfig` (a missing file gives `blockedClientNames: []`, `orgCompanies: {}`, `currentCompany: null`, and `githubAccounts` of `muhammad-saad-imran` with `GITHUB_TOKEN` and `saad-imran-dev` with `GITHUB_TOKEN_PERSONAL`)
  - `sanitizeText(text: string, cfg: Pick<IngestConfig, "blockedClientNames">): { text: string; redacted: boolean }`

`sanitizeText` replaces with `[redacted]`: AWS access keys (`AKIA[0-9A-Z]{16}`), `ghp_`/`github_pat_` tokens, `Bearer` tokens, PEM private key blocks, and `(api[_-]?key|secret|token|password)\s*[:=]\s*\S+`. It replaces blocked names (case-insensitive, whole word) with `an insurance carrier client`. `redacted` is true when anything was replaced.

- [ ] **Step 1: Write failing tests:** each secret pattern is replaced with `[redacted]`; `sanitizeText("Built X for Acme Corp", {blockedClientNames:["Acme Corp"]})` returns `{ text: "Built X for an insurance carrier client", redacted: true }`; clean text returns `redacted: false`; `loadIngestConfig` on a missing path returns the defaults above; a present file overrides only the keys it contains.
- [ ] **Step 2:** Run `npx vitest run src/lib/__tests__/sanitize.test.ts src/lib/__tests__/ingest-config.test.ts`. Expected: FAIL.
- [ ] **Step 3:** Implement both. `ingest.config.example.json` shows every key with placeholder values. Add `ingest.config.json` to `.gitignore` if Task 1 did not.
- [ ] **Step 4:** Run `npx vitest run && npm run check`. Expected: PASS. Commit: `feat: sanitizer and ingest config`.

---

### Task 7: Shortcut collector

**Files:**
- Create: `src/lib/collect/shortcut.ts`
- Test: `src/lib/collect/__tests__/shortcut.test.ts`

**Interfaces:**
- Produces:
  - `type ShortcutStory = { id: number; name: string; type: string; estimate: number | null; completedAt: string; description: string; epic: string | null; labels: string[]; prUrls: string[] }`
  - `type ShortcutSummary = { stories: ShortcutStory[]; total: number; points: number; byType: Record<string, number>; firstCompletedAt: string | null; lastCompletedAt: string | null }`
  - `collectShortcut(token: string, f?: typeof fetch): Promise<ShortcutSummary>`
  - `groupStories(stories: ShortcutStory[]): { label: string; stories: ShortcutStory[] }[]` (group key is the epic name, else the first label, else the quarter such as `2025-Q3`; largest groups first)

API facts (verified in the spike): header `Shortcut-Token`; `GET https://api.app.shortcut.com/api/v3/member` gives `mention_name` at the top level; `GET /api/v3/search/stories?query=owner:{mention}%20is:done&page_size=25&detail=full` returns `{ data, next, total }` where `next` is a relative path; PR urls are in `branches[].pull_requests[].url`; epic names come from one `GET /api/v3/epics` call keyed by `epic_id`; `completed_at` and `labels[].name` are on each story.

- [ ] **Step 1: Write failing tests** with a routed fake `fetch`: two result pages are followed through `next`; totals, points (null estimates count as 0) and `byType` are computed; PR urls are collected; a story with `epic_id` gets the epic name; a 401 throws an error matching `/Shortcut auth failed/`; zero stories returns `total: 0` and `firstCompletedAt: null`; `groupStories` groups by epic, then label, then quarter.
- [ ] **Step 2:** Run `npx vitest run src/lib/collect/__tests__/shortcut.test.ts`. Expected: FAIL.
- [ ] **Step 3:** Implement. Do not write any file.
- [ ] **Step 4:** Run `npx vitest run && npm run check`. Expected: PASS. Commit: `feat: Shortcut collector`.

---

### Task 8: GitHub collector

**Files:**
- Create: `src/lib/collect/github.ts`
- Test: `src/lib/collect/__tests__/github.test.ts`

**Interfaces:**
- Produces:
  - `class GithubRateLimitError extends Error { resetAt: Date }`
  - `type PrStat = { repo: string; number: number; title: string; body: string; mergedAt: string; additions: number; deletions: number; changedFiles: number; isOrg: boolean }`
  - `type RepoStat = { fullName: string; description: string | null; languages: string[]; stars: number; isOrg: boolean }`
  - `type GithubSummary = { login: string; prs: PrStat[]; repos: RepoStat[]; totals: { mergedPrs: number; additions: number; deletions: number; repos: number } }`
  - `collectGithub(account: { login?: string; token?: string }, f?: typeof fetch): Promise<GithubSummary>`

Behavior: with a token, `GET /user` gives the login and `GET /user/orgs` the org logins; without one, `login` is required and only public data is read. Merged PRs come from `GET /search/issues?q=author:{login}+type:pr+is:merged+merged:{year}-01-01..{year}-12-31`, one query per calendar year from the account's creation year (the search API caps results at 1,000 per query), `per_page=100`. Keep PRs only in repos owned by the login or one of its orgs, skip forks (`GET /repos/{r}`), and fetch `GET /repos/{r}/pulls/{n}` for `additions`, `deletions` and `changed_files`. PR `body` is trimmed to 600 characters. `RepoStat`s are the repos that have kept PRs, plus every non-fork public repo for the personal account (`languages` from `GET /repos/{r}/languages`). No file contents are ever requested. A 403 with `x-ratelimit-remaining: 0` throws `GithubRateLimitError` with `resetAt` from `x-ratelimit-reset` (epoch seconds).

- [ ] **Step 1: Write failing tests** with a routed fake `fetch`: yearly queries are issued and results combined; a page of 100 items triggers the next page; PRs in repos owned by neither the login nor its orgs are dropped; fork repos are dropped; totals sum the PR stats; a 403 with `x-ratelimit-remaining: 0` throws `GithubRateLimitError` whose `resetAt` equals the header time; no request URL contains `/contents/` or `/git/blobs/`; a PR body longer than 600 characters is truncated.
- [ ] **Step 2:** Run `npx vitest run src/lib/collect/__tests__/github.test.ts`. Expected: FAIL.
- [ ] **Step 3:** Implement with a small concurrency of 4 for PR detail calls.
- [ ] **Step 4:** Run `npx vitest run && npm run check`. Expected: PASS. Commit: `feat: GitHub activity collector`.

---

### Task 9: Claude wrapper and candidate drafting

**Files:**
- Create: `src/lib/llm/index.ts`, `src/lib/candidates/draft.ts`
- Test: `src/lib/llm/__tests__/llm.test.ts`, `src/lib/candidates/__tests__/draft.test.ts`
- Modify: `package.json` (add `@anthropic-ai/sdk`)

**Interfaces:**
- Consumes: `sanitizeText`, `IngestConfig` (Task 6).
- Produces:
  - `completeJson<T>(req: { system: string; user: string; schema: z.ZodType<T>; model?: string }): Promise<T>` (default model `claude-sonnet-5-5`; strips code fences; throws `/ANTHROPIC_API_KEY/` when unset; throws when the output is not valid JSON or fails the schema)
  - `type SourceRef = { type: "shortcut" | "pr" | "repo"; ref: string; url?: string }`
  - `type Candidate = { id: string; theme: string; text: string; skills: string[]; sourceRefs: SourceRef[]; suggestedTarget: { kind: "experience" | "project"; hint: string } | null; redacted: boolean }`
  - `type ThemeInput = { theme: string; items: { title: string; body?: string; estimate?: number | null; ref: SourceRef }[]; stats: Record<string, string | number>; suggestedTarget: Candidate["suggestedTarget"] }`
  - `draftCandidates(input: ThemeInput, cfg: IngestConfig, llm?: typeof completeJson): Promise<Candidate[]>`

Behavior: at most 40 items per theme (highest `estimate` first); every title and body is sanitized before the prompt is built. The model returns `{ bullets: { text, skills, itemIndexes }[] }` (1–4 bullets, at most 6 skills each). `itemIndexes` index into `items`; out-of-range indexes are dropped, and a bullet left with none is dropped. `sourceRefs` come from the surviving items. The prompt forbids any number not present in `items` or `stats`. Output text is sanitized again, and `redacted` is true if any input or output was redacted. `id` is the first 12 hex characters of the sha1 of `theme + "|" + text`.

- [ ] **Step 1: Write failing tests** with a fake `llm`: the `user` prompt contains `an insurance carrier client` and not the blocked name; a token-like string in a PR body is absent from the prompt; a bullet whose output text contains the blocked name is saved with the replacement and `redacted: true`; `itemIndexes: [0, 99]` keeps only the ref for item 0; a bullet with only invalid indexes is dropped; two calls with the same theme and text give the same `id`; `completeJson` with an unset key throws `/ANTHROPIC_API_KEY/`; malformed model output makes `draftCandidates` reject with an error matching `/schema|JSON/i` (the caller handles it).
- [ ] **Step 2:** Run `npx vitest run src/lib/llm src/lib/candidates/__tests__/draft.test.ts`. Expected: FAIL.
- [ ] **Step 3:** Implement the wrapper with `@anthropic-ai/sdk` (`messages.create`, `max_tokens` 2000) and the drafter.
- [ ] **Step 4:** Run `npx vitest run && npm run check`. Expected: PASS. Commit: `feat: Claude wrapper and candidate drafting`.

---

### Task 10: Candidate generator script

**Files:**
- Create: `src/lib/candidates/build.ts`, `src/lib/candidates/store.ts`, `scripts/gen-candidates.ts`
- Modify: `package.json` (script `"gen:candidates": "tsx --env-file=.env scripts/gen-candidates.ts"`)
- Test: `src/lib/candidates/__tests__/build.test.ts`

**Interfaces:**
- Consumes: `ShortcutSummary`, `groupStories` (Task 7); `GithubSummary` (Task 8); `draftCandidates`, `Candidate`, `ThemeInput` (Task 9); `IngestConfig` (Task 6).
- Produces:
  - `type CandidatesFile = { generatedAt: string; activityMetrics: { label: string; value: string; source: string }[]; candidates: Candidate[]; warnings: string[] }`
  - `const CANDIDATES_PATH = "saved/candidates.json"`, `const STATE_PATH = "saved/candidates-state.json"` (state is `{ decided: string[] }`)
  - `buildActivityMetrics(sc: ShortcutSummary | null, gh: GithubSummary[]): CandidatesFile["activityMetrics"]`
  - `generateCandidates(deps: { shortcut: ShortcutSummary | null; github: GithubSummary[]; cfg: IngestConfig; decided: string[]; draft?: typeof draftCandidates }): Promise<CandidatesFile>`
  - store: `readCandidates(): Promise<CandidatesFile | null>`, `readState(): Promise<{ decided: string[] }>`, `writeCandidates(file: CandidatesFile): Promise<void>` (writes a temp file in `saved/` and renames it), `markDecided(id: string): Promise<void>` (appends to state and removes the candidate from the file)

Metrics (deterministic, no LLM): "Stories completed", "Story points", "Features / bugs / chores", "Period" (first to last completion) from Shortcut; per GitHub account "Merged PRs", "Lines added / removed", "Repos". Themes: Shortcut groups (top 12 by size, `suggestedTarget` is `{kind:"experience", hint: cfg.currentCompany}` or null); work-account PRs grouped by repo (`hint` is `cfg.orgCompanies[owner] ?? owner`); personal-account repos each become one project theme (`{kind:"project", hint: repo name}`) with the description and languages as stats. Candidates whose `id` is in `decided` are dropped.

- [ ] **Step 1: Write failing tests** with fixtures and a fake `draft`: `buildActivityMetrics` gives `Stories completed = "525"` and `Story points = "1,108"` for a fixture of that size; a candidate id present in `decided` is not returned; a `draft` that throws for one theme adds one warning and the other themes still produce candidates; with `shortcut: null` and no GitHub data the result has empty candidates and a warning; `writeCandidates` writes a temp file then renames (assert no `.tmp` is left and the final JSON parses).
- [ ] **Step 2:** Run `npx vitest run src/lib/candidates`. Expected: FAIL.
- [ ] **Step 3:** Implement `build.ts` and `store.ts`. In `scripts/gen-candidates.ts`: load `.env`-provided variables, call `collectShortcut` (skipped with a printed warning when `SHORTCUT_API_TOKEN` is unset) and `collectGithub` for each `cfg.githubAccounts` entry: with its `tokenEnv` variable set, call `collectGithub({ token })`; without one, call `collectGithub({ login })` so only public repos are read. Any collector error aborts before anything is written. Then `generateCandidates` and `writeCandidates`, and print counts and warnings.
- [ ] **Step 4:** Run `npx tsc --noEmit && npx vitest run && npm run check`. Expected: PASS. Commit: `feat: candidate generator script`.

---

### Task 11: Candidates review page

**Files:**
- Create: `src/app/api/candidates/route.ts`, `src/app/api/candidates/decide/route.ts`, `src/app/candidates/page.tsx`
- Test: `src/app/api/__tests__/candidates-routes.test.ts`

**Interfaces:**
- Consumes: `readCandidates`, `readState`, `markDecided` (Task 10).
- Produces:
  - `GET /api/candidates` returns `{ file: CandidatesFile | null; targets: { experiences: { id: string; company: string; role: string }[]; projects: { id: string; name: string }[] } }`
  - `POST /api/candidates/decide` body `{ id: string; action: "accept" | "reject"; text?: string; skills?: string[]; metric?: string | null; target?: { kind: "experience" | "project"; id: string } }`: accept creates one bullet and marks the candidate decided; reject only marks it. Returns 404 for an unknown id, 409 for one already decided, 400 for an accept without `target` or with empty text.

An accepted bullet uses the edited `text`, `order` equal to the parent's current bullet count, `metric`, and skills by `connectOrCreate` on `name` with `category "Other"`, `proficiency 2`, `yearsExperience 0` (follow how `src/app/api/experiences/[id]/bullets/route.ts` creates bullets).

- [ ] **Step 1: Write failing tests** (prisma and the store mocked): accept creates exactly one bullet with the edited text and metric and marks it decided; a second accept of the same id returns 409 and `create` is called once in total; reject calls `markDecided` and creates nothing; accept without `target` is 400; an unknown id is 404; `GET` returns `file: null` when nothing was generated.
- [ ] **Step 2:** Run `npx vitest run src/app/api/__tests__/candidates-routes.test.ts`. Expected: FAIL.
- [ ] **Step 3:** Implement the routes with zod body validation. Build `/candidates`: the activity metrics table on top; each candidate with an editable text area, a skills field (comma-separated), a metric input, a target select (pre-selected when `suggestedTarget.hint` is a case-insensitive substring of an experience company or a project name), a "redacted" badge, links for each source ref, and Accept and Reject buttons. Show a message when no file exists, telling Saad to run `npm run gen:candidates`.
- [ ] **Step 4:** Run `npx tsc --noEmit && npx vitest run && npm run check`. Expected: PASS. Commit: `feat: candidates review page`.

---

### Task 12: CV variants

**Files:**
- Create: `src/app/api/cv-variants/route.ts`, `src/app/api/cv-variants/[id]/route.ts`, `src/app/cv-variants/page.tsx`
- Test: `src/app/api/__tests__/cv-variants-routes.test.ts`

**Interfaces:**
- Consumes: `CvVariant` model (Task 3).
- Produces: `GET /api/cv-variants`; `POST /api/cv-variants` `{ name: string }`; `PUT /api/cv-variants/[id]` `{ name?, summary?, skillOrder?, experienceBulletIds?, projectIds? }`; `DELETE /api/cv-variants/[id]`.

A new variant defaults to: `summary` from `Profile.summary` (empty string when no profile), `skillOrder` all skill names ordered by category then name, `experienceBulletIds` every experience bullet id, `projectIds` every project id.

- [ ] **Step 1: Write failing tests** (prisma mocked with `cvVariant`, `skill`, `experienceBullet`, `project`, `profile`): `POST` with `{name:"Backend"}` creates a variant with all defaults filled; a duplicate name returns 409 (Prisma `P2002`); an empty name returns 400; `PUT` replaces the given arrays only; `DELETE` removes by id.
- [ ] **Step 2:** Run `npx vitest run src/app/api/__tests__/cv-variants-routes.test.ts`. Expected: FAIL.
- [ ] **Step 3:** Implement the routes with zod validation. Build `/cv-variants`: a list with "Add variant" (name), and for each variant an editor for name, summary, skill order (one skill per line), checkboxes for bullets grouped by experience, and checkboxes for projects, with a Save button. Follow the style of `src/app/profile/page.tsx`.
- [ ] **Step 4:** Run `npx tsc --noEmit && npx vitest run && npm run check`. Expected: PASS. Commit: `feat: CV variants`.

---

### Task 13: README and end-to-end check

**Files:**
- Modify: `README.md`

- [ ] **Step 1:** Update the README: the new pages (`/import`, `/candidates`, `/cv-variants`), the commands `npm run gen:candidates` and the spike, the env vars, the `ingest.config.json` setup, and the note that `/generate` is unchanged.
- [ ] **Step 2: End to end** (needs `ANTHROPIC_API_KEY`; the LinkedIn ZIP once Saad has it): `docker compose up -d`; copy `ingest.config.example.json` to `ingest.config.json` and fill in `blockedClientNames` and `currentCompany`; run `npm run gen:candidates` and confirm `saved/candidates.json` has activity metrics and candidates; `npm run dev`; open `/candidates`, accept one candidate with a typed metric and confirm it appears on `/profile`, accept it again and confirm nothing is duplicated; upload the LinkedIn ZIP at `/import`, then upload it again and confirm the second summary shows only `skipped`; create three variants at `/cv-variants`. Fix any CSV header differences found in the real export with a matching parser test.
- [ ] **Step 3:** Run `npx tsc --noEmit && npx vitest run && npm run check`. Expected: PASS. Commit: `docs: README for profile slice`.
