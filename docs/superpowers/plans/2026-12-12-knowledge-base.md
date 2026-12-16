> **SUPERSEDED** on 2026-12-16 by `docs/superpowers/specs/2026-12-16-career-engine-design.md`. Kept for history only.

# Evidence-Backed Career Knowledge Base Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Turn Tailr into a local knowledge base filled from GitHub and LinkedIn, with reviewed achievement bullets, source-checked tailored CVs, a JSON Resume export and an MCP server.

**Architecture:** Imports (LinkedIn ZIP, GitHub activity) write `pending` bullets linked to `Evidence` rows. Saad approves them on `/review`. Only `approved` bullets reach the snapshot, so every CV, export and MCP tool is built from reviewed data. Tailoring pre-filters the snapshot, requires a `sourceBulletId` on each output bullet and verifies the output in code. The JSON Resume export and the MCP server reuse the same lib functions.

**Tech Stack:** Next.js 15, Prisma 5 / Postgres, vitest, biome, Gemini (tailoring, cover letter), Claude API via `@anthropic-ai/sdk` (ingestion drafting), `jszip`, `csv-parse`, `@modelcontextprotocol/sdk`, `ajv` + `ajv-formats` (dev).

**Spec:** `docs/superpowers/specs/2026-12-12-knowledge-base-design.md`

## Global Constraints

- Local first: runs on the Mac with the docker-compose Postgres (`localhost:55432`). No auth, no hosting.
- Ingestion drafting uses `claude-sonnet-5-5` with `ANTHROPIC_API_KEY`, through `src/lib/llm/`. Tailoring and the cover letter stay on Gemini.
- Only Saad's commit and PR metadata and messages go to an LLM. Never file contents. `Evidence` stores metadata only.
- Client-name blocklist and secret stripping run **before** every LLM call. Matches become `an insurance carrier client`; secrets become `[redacted]`.
- `pending` and `rejected` bullets, and the holding experience, never appear in the snapshot, any CV or any export.
- Reviewed items are never overwritten by a re-import. Rejected bullets are never re-drafted.
- `saad-imran-dev.github.io` is excluded from every source.
- The seed must never wipe a non-empty database unless `--force` is passed.
- Follow existing patterns: vitest in `src/**/*.test.ts` with prisma mocked as in `src/lib/__tests__/profile-snapshot.test.ts` and `src/app/api/__tests__/crud-routes.test.ts`; biome (`npm run check` before each commit); zod for request validation. Work on branch `feat/knowledge-base`.

## Review Focus

1. Re-running either import after Saad has approved, edited or rejected items: no duplicates, no overwrites, no re-drafts.
2. LinkedIn export quirks: BOM, quoted multi-line descriptions, missing CSV files, `Finished On` empty (current role), year-only and `Mon YYYY` dates.
3. GitHub failures mid-run (403 rate limit, network): clear error, partial work kept, cursor not advanced.
4. A job description that matches no skills, or is empty: the CV still has content; empty is a 400.
5. Verification dropping every bullet of a role: the role is omitted and a warning is returned, never a blank role.

## File Structure

- `prisma/schema.prisma`, `prisma/seed.ts` – schema changes, guarded seed
- `src/lib/seed-guard.ts`, `src/lib/skills.ts` – small helpers
- `src/lib/ingest/` – `config.ts`, `sanitize.ts`, `linkedin/{parse,persist}.ts`, `github/{client,group,match,draft,run}.ts`
- `src/lib/llm/index.ts` – Claude JSON wrapper
- `src/lib/review.ts` – review queue queries and actions
- `src/lib/{prefilter,verify,evidence-search,pdf}.ts` – tailoring hardening, search, PDF rendering
- `src/lib/export/{json-resume,extras}.ts` – JSON Resume mapping
- `src/app/{import,review}/page.tsx`, `src/app/api/{import,review,export}/**` – UI and routes
- `mcp/{server,tools}.ts` – MCP server
- `scripts/export-json-resume.ts` – CLI

---

### Task 1: Housekeeping and guarded seed

**Files:**
- Create: `src/lib/seed-guard.ts`, `src/lib/__tests__/seed-guard.test.ts`
- Modify: `prisma/seed.ts`, `.env.example`, `README.md` (seed note only)

**Interfaces:**
- Produces: `assertSeedable(existingRows: number, argv: string[]): void`

- [ ] **Step 1:** `git checkout -b feat/knowledge-base`; run `npm test` and note the baseline result.
- [ ] **Step 2:** Run `git check-ignore .env saved`. Expected: both are printed. If `saved` is missing, add `/saved/` to `.gitignore`.
- [ ] **Step 3:** Commit the existing uncommitted work, excluding `docs/`: `git add .env.example .gitignore package.json package-lock.json src prisma && git commit -m "feat: PDF save route, GitHub project import, generate page updates"`.
- [ ] **Step 4: Write the failing tests** in `seed-guard.test.ts`: `assertSeedable(0, [])` does not throw; `assertSeedable(3, [])` throws an error matching `/--force/`; `assertSeedable(3, ["--force"])` does not throw.
- [ ] **Step 5:** Run `npx vitest run src/lib/__tests__/seed-guard.test.ts`. Expected: FAIL (module not found).
- [ ] **Step 6:** Implement `assertSeedable` in `src/lib/seed-guard.ts`. In `prisma/seed.ts`, before any `deleteMany`, call it with the sum of `count()` over profile, experience, project, skill and education, and `process.argv`.
- [ ] **Step 7:** Add `ANTHROPIC_API_KEY=` and `GITHUB_TOKEN_PERSONAL=` to `.env.example`. Add one README line: `npx prisma db seed -- --force` is required on a non-empty database.
- [ ] **Step 8:** Run `npx vitest run`. Expected: PASS. Then commit the guard, and commit the spec and this plan separately: `git add docs/superpowers && git commit -m "docs: knowledge base design and plan"`.

---

### Task 2: Schema, provenance, snapshot filters

The foundation task. After it, the app builds, tests pass and the snapshot only contains reviewed data.

**Files:**
- Modify: `prisma/schema.prisma`, `prisma/seed.ts`, `src/lib/profile-snapshot.ts`, `src/lib/types.ts`, `src/__fixtures__/profile.ts`, `src/app/api/projects/route.ts`, `src/app/api/projects/[id]/route.ts`, `src/app/api/projects/import-github/route.ts`, `src/app/api/{experiences,education,experience-bullets,project-bullets}/[id]/route.ts`, `src/app/api/experiences/route.ts`, `src/app/profile/page.tsx`
- Create: `src/lib/skills.ts`, `src/lib/__tests__/skills.test.ts`
- Test: `src/lib/__tests__/profile-snapshot.test.ts`, `src/app/api/__tests__/crud-routes.test.ts`

**Interfaces:**
- Produces (Prisma): enums `BulletStatus {pending approved rejected}`, `Origin {manual github linkedin}`, `EvidenceType {pr commit repo linkedin_row}`, `SkillCategory {LANGUAGE FRAMEWORK DATABASE CLOUD DEVOPS AI_ML PRACTICE OTHER}`.
  - `ExperienceBullet` and `ProjectBullet` gain `status BulletStatus @default(approved)`, `origin Origin @default(manual)`, `metric String?`, `flagged Boolean @default(false)`, `editedAt DateTime?`, `evidence Evidence[]`.
  - `Experience` gains `origin`, `externalId String? @unique`, `editedAt DateTime?`, `isHolding Boolean @default(false)`.
  - `Education`, `Project` and `Skill` gain `origin` and `externalId String? @unique`. `Education` and `Project` also gain `editedAt`.
  - `Evidence { id, type EvidenceType, url String?, repo String?, title String, occurredAt DateTime, externalId String @unique }`.
  - `SourceSync { id, source String, account String, lastSyncedAt DateTime, cursor String?, @@unique([source, account]) }`.
  - `Certification { id, name, issuer?, date DateTime?, url?, origin, externalId? @unique }`.
  - `Language { id, name @unique, proficiency String? }`.
  - `Preferences { id, targetRoles String[], locations String[], remote String?, workAuthorization String?, noticePeriod String?, salaryMin Int?, salaryMax Int?, salaryCurrency String? }`.
  - `Skill.category` becomes `SkillCategory`. `Project.techUsed` is removed and replaced by `skills Skill[] @relation("ProjectSkills")`.
- Produces (TS): `parseTechUsed(techUsed: string): string[]` (split on commas, trim, drop empties, de-duplicate case-insensitively, keep the first spelling); `techUsedConnect(techUsed: string)` returning `{ connectOrCreate: { where: { name }, create: { name, category: "OTHER", proficiency: 2, yearsExperience: 0, origin: "manual" } }[] }`.
- `ProfileSnapshot` is unchanged except `bullets[]` gains `metric: string | null`. `techUsed` stays a string derived from the project's skill names joined with `", "`.

- [ ] **Step 1: Write failing tests.** In `skills.test.ts`: `parseTechUsed("React, node ,react,,Go")` equals `["React","node","Go"]`. In `profile-snapshot.test.ts`:
  - the mocked bullets query is called with `where: { status: "approved" }` for both experiences and projects
  - experiences are queried with `where: { isHolding: false }`
  - a project with skills `[{name:"A"},{name:"B"}]` yields `techUsed: "A, B"`
- [ ] **Step 2:** In `crud-routes.test.ts` add: updating a bullet, experience, education or project via its `[id]` route passes `editedAt: expect.any(Date)` to `prisma.*.update`; `POST /api/projects` with `techUsed: "A, B"` passes `skills: { connectOrCreate: [...2 items] }`.
- [ ] **Step 3:** Run `npx vitest run`. Expected: the new tests FAIL.
- [ ] **Step 4:** Edit `schema.prisma` as specified. The DB is disposable sample data, so the migration is destructive. Start Docker Desktop, then `docker compose up -d`, `npm run db:reset` and `npm run db:migrate -- --name knowledge_base`.
- [ ] **Step 5:** Implement `src/lib/skills.ts`. Update `loadProfileSnapshot()` (the approved/holding filters, `metric`, `techUsed` from skills). Update the project routes (POST and `[id]` PUT use `techUsedConnect`; PUT uses `set: []` first; responses map skills back to a `techUsed` string, including the `import-github` route). Make the `[id]` update handlers listed above set `editedAt: new Date()`. In `GET /api/experiences`, exclude `isHolding` rows.
- [ ] **Step 6:** Update `prisma/seed.ts` and `src/__fixtures__/profile.ts` to the new shape (category enum values, projects seeded with `skills`). Change the skill category input in `src/app/profile/page.tsx` to a `<select>` over the enum values.
- [ ] **Step 7:** Run `npx tsc --noEmit && npx vitest run && npm run check`. Expected: all PASS. Run `npm run db:seed` on the empty DB. Expected: succeeds.
- [ ] **Step 8:** Commit: `git commit -am "feat: provenance, review status and evidence schema"` (add new files first).

---

### Task 3: LinkedIn ZIP import

**Files:**
- Create: `src/lib/ingest/linkedin/{parse,persist}.ts`, `src/app/api/import/linkedin/route.ts`, `src/app/import/page.tsx`
- Test: `src/lib/ingest/linkedin/__tests__/{parse,persist}.test.ts`, `src/app/api/__tests__/import-linkedin.test.ts`
- Modify: `package.json` (add `jszip`, `csv-parse`)

**Interfaces:**
- Produces:
  - `linkedInExternalId(...parts: string[]): string` (sha1 hex of the trimmed, lower-cased parts joined with `|`)
  - `parseLinkedInZip(buf: Buffer): Promise<ParsedLinkedIn>`, where `ParsedLinkedIn = { profile: { summary: string; location: string | null } | null; positions: { externalId; company; role; location: string | null; startDate: Date; endDate: Date | null; description: string | null }[]; education: { externalId; institution; degree: string; field: string | null; startDate: Date; endDate: Date | null }[]; skills: string[]; certifications: { externalId; name; issuer: string | null; date: Date | null; url: string | null }[]; languages: { name; proficiency: string | null }[] }`
  - `type Counts = { created: number; updated: number; skipped: number }`
  - `type ImportSummary = Record<"experiences"|"education"|"skills"|"certifications"|"languages"|"bullets", Counts>`
  - `importLinkedIn(parsed: ParsedLinkedIn): Promise<ImportSummary>`
  - `POST /api/import/linkedin` takes multipart field `file` and returns `ImportSummary`.

CSV headers used (verify against Saad's real export when it arrives): `Profile.csv` (`Summary`, `Geo Location`), `Positions.csv` (`Company Name`, `Title`, `Description`, `Location`, `Started On`, `Finished On`), `Education.csv` (`School Name`, `Degree Name`, `Start Date`, `End Date`), `Skills.csv` (`Name`), `Certifications.csv` (`Name`, `Url`, `Authority`, `Started On`), `Languages.csv` (`Name`, `Proficiency`).

- [ ] **Step 1: Write failing parse tests** that build a ZIP in memory with `jszip`:
  - a position with empty `Finished On` gives `endDate: null`
  - a UTF-8 BOM before the first header is ignored
  - a quoted multi-line description is preserved
  - a missing `Certifications.csv` gives `certifications: []`
  - `"2019"` parses to `2019-01-01Z` and `"Jan 2022"` to `2022-01-01Z`
  - `linkedInExternalId("Aperture","Software Engineer","2022-01") === linkedInExternalId(" aperture ","software engineer","2022-01")`
- [ ] **Step 2: Write failing persist tests** (prisma mocked):
  - a new position creates an `Experience` with `origin: "linkedin"` and its `externalId`, and each non-empty line of the description becomes a `pending` bullet with a linked `Evidence` row of type `linkedin_row` whose `externalId` is `` `${positionExternalId}#${sha1(lineText)}` ``
  - an existing experience with `editedAt` set is not updated (counted as `skipped`)
  - a bullet line whose Evidence `externalId` already exists is not created again, even if that bullet is `rejected`
  - skills are upserted by name with `category OTHER`, `proficiency 2`, `yearsExperience 0`, `origin linkedin`
  - `Profile.csv` data only fills an empty `summary` or `location` on an existing Profile and never creates one
- [ ] **Step 3:** Run `npx vitest run src/lib/ingest/linkedin`. Expected: FAIL.
- [ ] **Step 4:** Implement `parse.ts` with `jszip` and `csv-parse` (`bom: true`, `columns: true`). Tolerate missing files. Implement `persist.ts` per the tests.
- [ ] **Step 5:** Implement the route (400 on a missing or non-ZIP file) and a minimal `/import` page with a file input and a summary table. Add a route test that returns the summary for a posted ZIP and a 400 for no file.
- [ ] **Step 6:** Run `npx vitest run && npm run check`. Expected: PASS. Commit: `feat: LinkedIn export import`.

---

### Task 4: GitHub collection, grouping and role matching

**Files:**
- Create: `src/lib/ingest/config.ts`, `src/lib/ingest/github/{client,group,match}.ts`, `ingest.config.example.json`
- Modify: `.gitignore` (add `ingest.config.json`)
- Test: `src/lib/ingest/github/__tests__/{client,group,match}.test.ts`

**Interfaces:**
- Produces:
  - `type IngestConfig = { orgCompanies: Record<string, string>; blockedClientNames: string[] }`
  - `loadIngestConfig(path = "ingest.config.json"): IngestConfig` (a missing file gives empty lists)
  - `type GithubAccount = { token: string }`
  - `loadAccountsFromEnv(env = process.env): GithubAccount[]` (`GITHUB_TOKEN`, optional `GITHUB_TOKEN_PERSONAL`; throws if neither is set)
  - `type Activity = { externalId: string; type: "pr" | "commit"; repo: string; isOrg: boolean; title: string; body: string; url: string; occurredAt: Date; additions: number; deletions: number; changedFiles: number; extensions: string[]; labels: string[] }`
  - `type RepoInfo = { fullName: string; description: string | null; languages: string[]; readmeExcerpt: string }`
  - `class GithubRateLimitError extends Error { resetAt: Date }`
  - `collectActivity(account: GithubAccount, since: Date | null, f?: typeof fetch): Promise<{ login: string; activities: Activity[]; repos: Record<string, RepoInfo> }>`
  - `type ActivityGroup = { key: string; repo: string; quarter: string; isOrg: boolean; activities: Activity[]; repoInfo: RepoInfo }`
  - `groupActivity(a: Activity[], repos: Record<string, RepoInfo>): ActivityGroup[]`
  - `type Target = { kind: "experience"; experienceId: string } | { kind: "project"; externalId: string; name: string } | { kind: "holding" }`
  - `matchGroup(g: ActivityGroup, experiences: { id: string; company: string; startDate: Date; endDate: Date | null; isHolding: boolean }[], cfg: IngestConfig, now?: Date): Target`
- External ids: PR `github:pr:{owner/repo}#{number}`, commit `github:commit:{owner/repo}@{sha}`, project `github:repo:{owner/repo}`.

How collection works: `GET /user` for the login and `GET /user/orgs` for the org logins; `GET /search/issues?q=author:{login}+type:pr+is:merged+merged:>{since}` for PRs, paginated with `per_page=100`; per PR, `GET /repos/{r}/pulls/{n}` (additions, deletions, changed_files, created_at, merged_at) and `.../pulls/{n}/files` (file extensions only; never patches); `GET /search/commits?q=author:{login}+author-date:>{since}` for commits. Drop commits authored inside a collected PR's created-to-merged window in the same repo. Repo info comes from `GET /repos/{r}`, `/languages` and `/readme` (first 2,000 characters decoded). Skip repos where `fork` is true, or whose owner is neither the login nor one of the user's orgs. `isOrg` is true when the owner is not the login.

- [ ] **Step 1: Write failing client tests** with a routed fake `fetch`:
  - search results paginate until a page has fewer than 100 items
  - a `403` response with `x-ratelimit-remaining: 0` throws `GithubRateLimitError` with `resetAt` from `x-ratelimit-reset`
  - fork repos and repos owned by neither the user nor their orgs are skipped
  - a commit inside a PR's window is dropped; one outside it is kept
  - no request body or response field named `patch` is read into an `Activity`
- [ ] **Step 2: Write failing group/match tests:** `2026-03-31` is `2026-Q1` and `2026-04-01` is `2026-Q2`; groups split by repo and quarter; a non-org repo gives a `project` target; an org group dated inside one of two same-company experiences picks that one (promotion case); an org group matching no experience gives `holding`; `orgCompanies: {ApertureInsurance: "Aperture"}` makes the org match the company named "Aperture".
- [ ] **Step 3:** Run `npx vitest run src/lib/ingest/github`. Expected: FAIL.
- [ ] **Step 4:** Implement the three modules and the config loader. `ingest.config.example.json` shows `orgCompanies` and `blockedClientNames` with placeholder values. Company matching is case-insensitive substring containment in either direction.
- [ ] **Step 5:** Run `npx vitest run && npm run check`. Expected: PASS. Commit: `feat: GitHub activity collection, grouping and role matching`.

---

### Task 5: Sanitizing and Claude drafting

**Files:**
- Create: `src/lib/llm/index.ts`, `src/lib/ingest/sanitize.ts`, `src/lib/ingest/github/draft.ts`
- Test: `src/lib/ingest/__tests__/sanitize.test.ts`, `src/lib/ingest/github/__tests__/draft.test.ts`, `src/lib/llm/__tests__/llm.test.ts`
- Modify: `package.json` (add `@anthropic-ai/sdk`)

**Interfaces:**
- Consumes: `ActivityGroup`, `IngestConfig` (Task 4).
- Produces:
  - `completeJson<T>(req: { system: string; user: string; schema: z.ZodType<T> }): Promise<T>` (model `claude-sonnet-5-5`, key `ANTHROPIC_API_KEY`; throws a clear error if unset or if the output fails the schema)
  - `sanitizeText(text: string, cfg: Pick<IngestConfig, "blockedClientNames">): { text: string; redacted: boolean }`
  - `type DraftedBullet = { text: string; skills: string[]; metric: string | null; evidenceIds: string[]; flagged: boolean }`
  - `draftBullets(group: ActivityGroup, cfg: IngestConfig, llm?: typeof completeJson): Promise<DraftedBullet[]>`

`sanitizeText` replaces AWS access keys (`AKIA[0-9A-Z]{16}`), `ghp_`/`github_pat_` tokens, `Bearer` tokens, PEM private key blocks and `(api[_-]?key|secret|token|password)\s*[:=]\s*\S+` with `[redacted]`. It replaces blocked names (case-insensitive, whole word) with `an insurance carrier client`. `redacted` is true if anything was replaced.

- [ ] **Step 1: Write failing tests.**
  - sanitize: each secret pattern is replaced; `"Built X for Acme Corp"` with block list `["Acme Corp"]` becomes `"Built X for an insurance carrier client"` with `redacted: true`; clean text returns `redacted: false`
  - draft: with a fake `llm`, the `user` prompt passed contains the sanitized text and not the blocked name; every `evidenceIds` entry not in the group's activities is removed; `flagged` is true when input or output text was redacted; the drafted bullet text is sanitized again before return; the LLM's zod schema allows 1–5 bullets with at most 6 skills each
  - llm: a missing `ANTHROPIC_API_KEY` throws `/ANTHROPIC_API_KEY/`; output that fails the schema throws
- [ ] **Step 2:** Run `npx vitest run src/lib/ingest src/lib/llm`. Expected: FAIL.
- [ ] **Step 3:** Implement the three modules. The prompt asks for 2–5 STAR-style achievement bullets, each stating impact where the evidence supports it, only claims supported by the supplied titles, bodies and stats, and `evidenceIds` taken from the given list. It includes repo description, languages, README excerpt, the stats and the sanitized text.
- [ ] **Step 4:** Run `npx vitest run && npm run check`. Expected: PASS. Commit: `feat: sanitized Claude drafting for ingestion`.

---

### Task 6: GitHub ingest run, persistence and import UI

**Files:**
- Create: `src/lib/ingest/github/run.ts`, `src/app/api/import/github/route.ts`
- Modify: `src/app/import/page.tsx`, `src/lib/github.ts` (delete it and its use in `src/app/api/projects/import-github/route.ts`, which is replaced by this task; remove the route and its button in `src/app/profile/page.tsx`)
- Test: `src/lib/ingest/github/__tests__/run.test.ts`, `src/app/api/__tests__/import-github.test.ts`

**Interfaces:**
- Consumes: Task 4 and 5 interfaces.
- Produces:
  - `type GithubIngestSummary = { groups: number; bullets: number; skipped: number; holding: number; errors: string[] }`
  - `runGithubIngest(opts: { accounts: GithubAccount[]; cfg: IngestConfig; collect?: typeof collectActivity; draft?: typeof draftBullets }): Promise<GithubIngestSummary>`
  - `POST /api/import/github` returns the summary (500 with the message on `GithubRateLimitError`, including `resetAt`).

Behavior per account: read `SourceSync(source "github", account login).cursor` as `since`; collect; drop activities whose `externalId` already exists in `Evidence` and is linked to any bullet (any status); group; match each group; upsert the target (project by `externalId`, origin `github`, description from `RepoInfo`; holding via an `Experience` with `isHolding: true`, company `Unassigned activity`, `externalId "holding"`); draft; create `pending` bullets with `origin: "github"`, `flagged`, `metric`, connected `Evidence` (upserted by `externalId`) and skills via `connectOrCreate` (category `OTHER`, proficiency 2, years 0, origin `github`). After all groups succeed, set the cursor to the latest `occurredAt` as an ISO string. If any group fails, record it in `errors`, keep the others, and leave the cursor unchanged.

- [ ] **Step 1: Write failing tests** (prisma, `collect` and `draft` faked):
  - a group creates `pending` github bullets with connected evidence and creates the project for a personal repo
  - evidence already linked to a rejected bullet is excluded, so `draft` is not called for it
  - one group's `draft` throwing yields `errors.length === 1`, the other group is still saved, and the cursor is not updated
  - success updates the cursor to the max `occurredAt`
  - an org group with no covering experience goes to the holding experience and counts in `holding`
  - the route returns the summary and maps `GithubRateLimitError` to a 429 with the reset time
- [ ] **Step 2:** Run `npx vitest run src/lib/ingest/github/__tests__/run.test.ts src/app/api/__tests__/import-github.test.ts`. Expected: FAIL.
- [ ] **Step 3:** Implement `run.ts` and the route. Add a "Run GitHub import" button and the result summary to `/import`. Remove the old import code listed above.
- [ ] **Step 4:** Run `npx tsc --noEmit && npx vitest run && npm run check`. Expected: PASS. Commit: `feat: GitHub ingestion run with provenance and cursor`.

---

### Task 7: Review queue

**Files:**
- Create: `src/lib/review.ts`, `src/app/review/page.tsx`, `src/app/api/review/route.ts`, `src/app/api/review/bulk/route.ts`, `src/app/api/review/move/route.ts`
- Modify: `src/app/layout.tsx` (nav link), `src/app/api/{experience-bullets,project-bullets}/[id]/route.ts` (accept `status`)
- Test: `src/lib/__tests__/review.test.ts`, `src/app/api/__tests__/review-routes.test.ts`

**Interfaces:**
- Produces:
  - `type ReviewBullet = { id: string; kind: "experience" | "project"; text: string; skills: string[]; metric: string | null; flagged: boolean; origin: "manual" | "github" | "linkedin"; evidence: { type: string; url: string | null; title: string; repo: string | null; occurredAt: string }[] }`
  - `type ReviewGroup = { kind: "experience" | "project"; id: string; title: string; isHolding: boolean; bullets: ReviewBullet[] }`
  - `loadReviewQueue(): Promise<ReviewGroup[]>` (only `pending` bullets, holding groups first)
  - `setBulletStatus(items: { id: string; kind: "experience" | "project" }[], status: "approved" | "rejected"): Promise<number>`
  - `moveHoldingBullet(bulletId: string, targetExperienceId: string): Promise<void>` (rejects when the target is itself a holding experience)
  - Routes: `GET /api/review`, `POST /api/review/bulk` `{items, status}`, `POST /api/review/move` `{bulletId, targetExperienceId}`.

- [ ] **Step 1: Write failing tests:** `loadReviewQueue` returns only pending bullets with their evidence and puts holding groups first; `setBulletStatus` approving a holding-experience bullet throws `/move/`; `setBulletStatus` returns the number updated; `moveHoldingBullet` updates `experienceId` and rejects a holding target; the bulk route returns 400 for an empty `items` array or a bad status.
- [ ] **Step 2:** Run `npx vitest run src/lib/__tests__/review.test.ts src/app/api/__tests__/review-routes.test.ts`. Expected: FAIL.
- [ ] **Step 3:** Implement the lib and routes with zod body validation. The bullet `[id]` update routes now accept an optional `status`, so "edit then approve" is one PUT with `{text, status: "approved"}`.
- [ ] **Step 4:** Build `/review`: groups with bullets, flagged badge, evidence links, per-bullet approve / edit-and-approve / reject, an approve-all button per group, and a move-to-experience select for holding bullets. Follow the styling of `src/app/profile/page.tsx`.
- [ ] **Step 5:** Run `npx vitest run && npm run check`. Expected: PASS. Commit: `feat: review queue for pending bullets`.

---

### Task 8: Tailoring hardening

**Files:**
- Create: `src/lib/prefilter.ts`, `src/lib/verify.ts`, tests in `src/lib/__tests__/{prefilter,verify}.test.ts`
- Modify: `src/lib/types.ts`, `src/lib/tailoring.ts`, `src/lib/prompts.ts`, `src/templates/cv-template.tsx`, `src/lib/cover-letter.ts` (only if it reads bullets), `src/app/generate/page.tsx`, `src/app/api/tailor/route.ts`
- Test: update `src/lib/__tests__/{tailoring,prompts}.test.ts`, `src/app/api/__tests__/tailor-route.test.ts`

**Interfaces:**
- Produces:
  - `TailoredCV` bullets change to `{ text: string; sourceBulletId: string }[]` for experiences and projects, and add `warnings: string[]`. The model's output schema does not contain `warnings`; code fills it.
  - `prefilterSnapshot(snap: ProfileSnapshot, jd: string, opts?: { perRole?: number }): ProfileSnapshot` (default `perRole` 8). Score is the count of JD terms (lower-cased words of 3+ characters, minus stop words) found in the bullet text, plus 3 for each bullet skill whose name appears in the JD. Keep the top `perRole` bullets per experience and project. When no bullet scores above 0, keep the first `perRole` bullets in profile order.
  - `verifyTailored(cv: TailoredCV, snap: ProfileSnapshot): TailoredCV`: drops any bullet whose `sourceBulletId` is not in `snap`, adding a warning; adds a warning for each number in a bullet (`/\d[\d,.]*%?/g`) that does not appear in its source bullet text or `metric`; removes `selectedSkills` not in `snap.skills` (case-insensitive), adding a warning; omits any experience or project left with no bullets, adding a warning.
  - `reconcileKeywords(cv: TailoredCV, jd: string, skillNames: string[]): { matchedKeywords: string[]; missingKeywords: string[] }`: matched is the union of the model's matched keywords that appear in the JD and profile skill names that appear in both the JD and the CV; missing is the model's missing keywords that appear in the JD and are not profile skills.
  - `tailorCV(profile, jobDescription)` keeps its signature. Order: prefilter, Gemini call, zod parse, `verifyTailored` against the full snapshot, `reconcileKeywords`. `/api/tailor` returns 400 for an empty or whitespace-only `jobDescription`.

- [ ] **Step 1: Write failing tests.**
  - prefilter: a bullet containing JD terms ranks above one without; a JD matching nothing still returns `perRole` bullets in profile order; a role with more than `perRole` bullets is truncated
  - verify: unknown `sourceBulletId` is dropped with a warning; `"cut latency by 40%"` against a source containing "40%" has no warning, against a source without it has one warning; an unknown skill is removed with a warning; an experience whose bullets are all dropped is omitted with a warning
  - tailoring: with Gemini mocked to return all-invalid IDs, the result has no experiences and has warnings, and `tailorCV` does not throw
  - prompts: the system prompt mentions `sourceBulletId` and forbids new numbers
  - route: an empty `jobDescription` returns 400
- [ ] **Step 2:** Run `npx vitest run`. Expected: new tests FAIL.
- [ ] **Step 3:** Implement the modules and the type/schema changes. Update the prompt to require `sourceBulletId` per bullet and no invented numbers or skills. Let `npx tsc --noEmit` find the consumers of the old `string[]` bullets (the template, the PDF route, the cover letter).
- [ ] **Step 4:** On `/generate`, show `warnings` in a visible panel above the CV, and keep matched and missing keywords.
- [ ] **Step 5:** Run `npx tsc --noEmit && npx vitest run && npm run check`. Expected: PASS. Commit: `feat: source-checked tailoring with prefilter and verification`.

---

### Task 9: JSON Resume export

**Files:**
- Create: `src/lib/export/{json-resume,extras}.ts`, `src/app/api/export/json-resume/route.ts`, `src/app/api/export/json-resume/tailored/route.ts`, `scripts/export-json-resume.ts`, `src/__fixtures__/json-resume.schema.json`
- Test: `src/lib/export/__tests__/json-resume.test.ts`, `src/app/api/__tests__/export-routes.test.ts`
- Modify: `package.json` (devDependencies `ajv`, `ajv-formats`; script `"export": "tsx scripts/export-json-resume.ts"`)

**Interfaces:**
- Produces:
  - `type ExportExtras = { certifications: { name: string; issuer: string | null; date: string | null; url: string | null }[]; languages: { name: string; proficiency: string | null }[]; preferences: Record<string, unknown> | null }`
  - `loadExportExtras(): Promise<ExportExtras>`
  - `snapshotToJsonResume(snap: ProfileSnapshot, extras: ExportExtras): JsonResume`
  - `tailoredToJsonResume(cv: TailoredCV, snap: ProfileSnapshot, extras: ExportExtras): JsonResume`
  - `GET /api/export/json-resume`; `POST /api/export/json-resume/tailored` with `{ jobDescription }`.
- Mapping: `basics` from the profile (name, email, phone, summary, location as `{ address }`, profiles for GitHub and LinkedIn), `work` from experiences (`name`, `position`, `startDate`, `endDate`, `highlights` from bullet text), `projects`, `education` (`institution`, `studyType`, `area`), `skills` grouped by category (`{ name: category, keywords }`), `certificates`, `languages`, and `meta: { version: "v1.0.0", lastModified, tailr: { preferences, warnings } }`. `preferences` is never sent to an LLM; it appears only in exports.

- [ ] **Step 1:** Download the official schema into `src/__fixtures__/json-resume.schema.json` from `https://raw.githubusercontent.com/jsonresume/resume-schema/master/schema.json` and check it opens as JSON.
- [ ] **Step 2: Write failing tests:** both mappers' output validates against the fixture schema with `ajv` (`strict: false`, plus `ajv-formats`); the full export has `work[].highlights` equal to the approved bullet texts; the tailored export carries `meta.tailr.warnings`; the export of a snapshot with no profile returns empty `basics` fields instead of throwing; `POST .../tailored` returns 400 for an empty job description.
- [ ] **Step 3:** Run `npx vitest run src/lib/export src/app/api/__tests__/export-routes.test.ts`. Expected: FAIL.
- [ ] **Step 4:** Implement the mappers, loader and routes. The CLI writes full JSON to stdout or `--out <file>`, and the tailored version when `--jd <file>` is given.
- [ ] **Step 4b: Preferences entry.** Add failing tests in `export-routes.test.ts`: `GET /api/preferences` returns the single row or `null`; `PUT /api/preferences` upserts it (find the first row, update or create) and returns 400 when `salaryMin > salaryMax`. Implement `src/app/api/preferences/route.ts` with zod validation, and add a "Job preferences" form section to `src/app/profile/page.tsx` for the `Preferences` fields.
- [ ] **Step 5:** Run `npx vitest run && npm run check`. Expected: PASS. Smoke-check with `npm run export -- --out /tmp/resume.json` against the seeded DB and confirm the file is valid JSON. Commit: `feat: JSON Resume export`.

---

### Task 10: MCP server

**Files:**
- Create: `mcp/server.ts`, `mcp/tools.ts`, `mcp/__tests__/server.test.ts`, `src/lib/evidence-search.ts`, `src/lib/pdf.ts`, `src/lib/__tests__/evidence-search.test.ts`
- Modify: `src/app/api/save/route.ts` (use `renderPdf`), `vitest.config.ts` (`include` adds `"mcp/**/*.test.ts"`), `package.json` (`@modelcontextprotocol/sdk`; script `"mcp": "tsx mcp/server.ts"`), `README.md`

**Interfaces:**
- Consumes: `loadProfileSnapshot`, `tailorCV`, `tailoredToJsonResume`, `snapshotToJsonResume`, `loadExportExtras`, `generateCoverLetter`.
- Produces:
  - `searchEvidence(query: string, limit?: number): Promise<{ bulletId: string; text: string; evidence: { type: string; url: string | null; title: string; repo: string | null; occurredAt: string }[] }[]>` (default limit 20; approved bullets whose text, or whose evidence title or repo, contains the query case-insensitively)
  - `renderPdf(html: string, outPath: string): Promise<void>` (the Puppeteer code extracted from `/api/save`)
  - `renderCvHtml(cv: TailoredCV, profile: ProfileSnapshot["profile"]): string` (`renderToStaticMarkup` of the existing template in `src/templates/cv-template.tsx`)
  - Tools in `mcp/tools.ts`: `getProfile()`, `searchEvidenceTool({query})`, `tailorCvTool({jobDescription})` returning `{ jsonResume, pdfPath, coverLetter, warnings }` with the PDF written under `saved/`, `getPreferences()`.
  - `mcp/server.ts` registers the four tools as `get_profile`, `search_evidence`, `tailor_cv`, `get_preferences` over stdio. It writes nothing to stdout except protocol messages.

- [ ] **Step 1: Write failing tests.** `searchEvidence` queries only `approved` bullets and matches on bullet text and evidence fields. In `mcp/__tests__/server.test.ts`, connect an SDK `Client` to the server with `InMemoryTransport.createLinkedPair()` (lib functions mocked): `listTools` returns the four names; `tailor_cv` with an empty `jobDescription` returns an error result; `tailor_cv` returns `pdfPath` ending in `.pdf` and the warnings from `tailorCV`.
- [ ] **Step 2:** Run `npx vitest run src/lib/__tests__/evidence-search.test.ts mcp`. Expected: FAIL.
- [ ] **Step 3:** Extract `renderPdf` and update `/api/save` to use it. Confirm `src/app/api/__tests__` still passes. Implement the search, the tools and the server. Wrap each tool in a handler that returns `{ isError: true, content }` on failure instead of crashing the server.
- [ ] **Step 4:** Add a README section: how to run the server and register it with `claude mcp add tailr -- npx tsx <absolute path>/mcp/server.ts`, plus the LinkedIn export, `ANTHROPIC_API_KEY` and `ingest.config.json` setup.
- [ ] **Step 5:** Run `npx tsc --noEmit && npx vitest run && npm run check`. Expected: PASS. Commit: `feat: MCP server for profile, evidence search and tailoring`.

---

### Task 11: Validate existing CRUD routes and end-to-end check

**Files:**
- Create: `src/lib/validation.ts`
- Modify: the CRUD routes under `src/app/api/{profile,skills,experiences,experience-bullets,projects,project-bullets,education}/**/route.ts`
- Test: `src/app/api/__tests__/crud-routes.test.ts`

**Interfaces:**
- Produces: `parseBody<T>(req: Request, schema: z.ZodType<T>): Promise<{ ok: true; data: T } | { ok: false; response: Response }>` (400 with `{ error: "Invalid request", issues }`), plus one zod schema per route body, exported from `validation.ts`.

- [ ] **Step 1: Write failing tests:** `POST /api/skills` with `proficiency: 6` returns 400; with a category outside `SkillCategory` returns 400; `POST /api/education` without `institution` returns 400; `PUT /api/experience-bullets/[id]` with `status: "bogus"` returns 400; valid bodies still pass in the existing tests.
- [ ] **Step 2:** Run `npx vitest run src/app/api/__tests__/crud-routes.test.ts`. Expected: new tests FAIL.
- [ ] **Step 3:** Implement `validation.ts`, then apply `parseBody` in each route's POST and PUT. Skill `proficiency` is an integer 1–5.
- [ ] **Step 4:** Run `npx tsc --noEmit && npx vitest run && npm run check`. Expected: PASS. Commit: `feat: validate CRUD request bodies`.
- [ ] **Step 5: End-to-end** (needs Saad's LinkedIn ZIP, `ANTHROPIC_API_KEY`, and `GITHUB_TOKEN` in `.env`; copy `ingest.config.example.json` to `ingest.config.json` and fill it in): `docker compose up -d`, `npm run db:reset && npm run dev`. On `/import`, upload the ZIP and run the GitHub import. On `/review`, approve and reject some bullets. Re-run both imports and confirm no duplicates, approved and rejected items untouched. On `/generate`, paste a real job description and confirm every bullet traces back to a source and warnings show. Register the MCP server and call `tailor_cv` from Claude Code. Fix any CSV header differences found in the real export (Task 3 header list) with a matching test.
