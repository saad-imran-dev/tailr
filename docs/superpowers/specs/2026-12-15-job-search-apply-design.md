> **SUPERSEDED** on 2026-12-16 by `docs/superpowers/specs/2026-12-16-career-engine-design.md`. Kept for history only.

# Tailr Phase 2: AI Job Search and Application

> **Phase 1, the knowledge base, is designed and planned:** spec `tailr/docs/superpowers/specs/2026-12-12-knowledge-base-design.md`, plan `tailr/docs/superpowers/plans/2026-12-12-knowledge-base.md`. Phase 2 builds on it and starts only after Phase 1 ships.

## Context
Phase 1 makes Tailr an evidence-backed knowledge base that produces verified, tailored CVs. Saad now wants Tailr to **find jobs and apply to them** too, inside Tailr and built from open-source code rather than a paid service. He is targeting **remote roles at international companies**. He wants **high-fit jobs auto-submitted**; everything else is filled in for him and stops before Submit.

## Approaches considered
| Option | Trade-off | Verdict |
|---|---|---|
| **1. Native in Tailr.** JobSpy runs as a Python sidecar. Greenhouse/Lever/Ashby search and Playwright form-filling are ported from career-ops (MIT, Node). | Everything in one app, one DB and one UI. The one Python piece is isolated. Licences are clean. | **Chosen by Saad** |
| 2. career-ops alongside Tailr, fed through MCP | Least code, but two systems, two trackers, and not integrated | Rejected |
| 3. A Python service wrapping JobSpy, workday-autofill and others | More moving parts, mixed languages for form-filling, weak Workday coverage | Rejected |
| Excluded: AIHawk, ApplyPilot | AGPL. AIHawk's auto-apply is no longer open source. Both rely on LinkedIn Easy Apply automation, which breaks LinkedIn's terms. | Not used |

## Open-source building blocks
- **[JobSpy](https://github.com/speedyapply/JobSpy)** (MIT, Python 3.10+, `python-jobspy`): searches LinkedIn, Indeed, Glassdoor and other boards through public guest endpoints with no login. It returns title, company, location, `is_remote`, salary, description and the direct URL. Indeed has no rate limit. LinkedIn returns 429 errors that clear in about a minute.
- **[career-ops](https://github.com/career-ops-hq/career-ops)** (MIT, Node `.mjs` + Playwright): `portals.yml` company list and Greenhouse/Ashby/Lever scanning, the A–H fit evaluation (1–5 score, work-authorization blocker, legitimacy check, advice to skip below 4.0), and `prepare-application.mjs` form-filling. We port the scanner, the evaluation rubric and the form-filling adapters, keeping the MIT notice. Its `employers/` data is CC BY 4.0 and needs attribution if used.
- **Remote boards with public APIs:** Remotive (`remotive.com/api/remote-jobs`) and RemoteOK (`remoteok.com/api`, which asks for an attribution link). Both are polled at most a few times a day.
- **[workday-autofill](https://github.com/HarshadLambate/workday-autofill)** (MIT): reference only, for the "ask each new question once" answer bank. Workday itself is out of scope.

## Goals
1. **Discover:** collect remote roles from JobSpy (LinkedIn, Indeed, Glassdoor), Greenhouse/Lever/Ashby company boards and Remotive/RemoteOK. Normalize, remove duplicates, and detect each job's application system (ATS).
2. **Filter and score:** code filters out jobs Saad can't take (country-restricted remote, wrong role, already seen). Claude then scores the rest 1–5 against the approved knowledge base and Preferences, giving reasons and blockers.
3. **Shortlist:** a `/jobs` page shows score, reasons and blockers, with dismiss, prepare and apply actions.
4. **Prepare:** for each job, produce the tailored CV (Phase 1 `tailorCV`, verified), a PDF, a cover letter, and answers to the form's questions from a reusable **answer bank**.
5. **Apply:** Playwright adapters for Greenhouse, Lever and Ashby fill the form. If the job passes the **auto-submit gate**, Tailr submits it; otherwise it stops for Saad to press Submit. Any other application system opens the job page with the application packet ready.
6. **Track:** an `/applications` page shows each application's status (draft → filled → submitted → interview/rejected/offer), with a screenshot as proof.
7. **Agent access:** add MCP tools `search_jobs`, `get_job` and `prepare_application`.

## Non-goals
- Automating LinkedIn Easy Apply or any logged-in LinkedIn session.
- Workday, iCIMS and Taleo automation: only the job page opens, with the packet ready.
- Solving CAPTCHAs or creating ATS accounts.
- Tracking email replies, interview prep, or an always-on server. Searches run on demand or from a cron'd npm script.

## Anti-goals
- An application submitted with an answer Saad never approved, or with a claim not in the knowledge base.
- Applying twice to the same job, or to a job restricted to a region where Saad can't work.
- A banned or flagged account: no logged-in LinkedIn automation, polite rates, a daily cap.
- Code copied from AGPL projects.

## Decisions made by Saad
- Approach 1, native in Tailr.
- Auto-submit high-fit jobs; fill-and-stop for the rest.
- Market: remote international.
- **Applying starts only when Saad clicks.** He clicks Apply, or "Apply to all ready" for a batch, on `/jobs`, with a visible browser on his Mac. Cron and `npm run jobs:run` only discover and score. Nothing is prepared or submitted unattended.
- **Eligibility:** Saad is based in Pakistan (UTC+5) and authorized to work in **Pakistan and the EU**.

## Design

### Profile-first gate (Saad's requirement: build the profile before finding jobs)
- `profileReadiness(): Promise<{ ready: boolean; missing: string[] }>` (`src/lib/jobs/readiness.ts`) is ready only when all of these hold:
  - a Profile row exists
  - at least 1 non-holding Experience has at least 3 **approved** bullets
  - at least 5 skills exist
  - no bullets are still `pending` from the latest GitHub or LinkedIn import
  - Preferences has `targetRoles`, `workAuthorization` and `locations` filled
- `runDiscovery`, scoring, preparing, applying and the job MCP tools all refuse with the `missing` list until it is ready. `/jobs` shows a checklist that links to `/import`, `/review` and the profile page instead of the job table.

### Data model (Prisma, extending Phase 1)
- **`JobPosting`:**
  - `id`, `source` (`jobspy_linkedin|jobspy_indeed|jobspy_glassdoor|greenhouse|lever|ashby|remotive|remoteok`), `externalId @unique` (source + native id)
  - `url`, `applyUrl`, `ats` (`greenhouse|lever|ashby|workday|other|unknown`, detected from the apply URL host or path)
  - `company`, `title`, `location`, `isRemote`, `remoteScope` (`worldwide|regions|country_restricted|unknown`), `regions String[]`
  - `salaryMin?`, `salaryMax?`, `salaryCurrency?`, `description @db.Text`, `postedAt?`, `fetchedAt`
  - `dedupeKey` (normalized company + title), `status` (`new|filtered_out|scored|shortlisted|dismissed|applied`), `filterReason?`
- **`JobScore`:** `jobId @unique`, `score Float` (1–5), `blockers String[]`, `breakdown Json` (requirement match, seniority, eligibility, comp, legitimacy), `summary`, `model`, `createdAt`.
- **`Application`:**
  - `id`, `jobId @unique`, `status` (`draft|ready|filled|submitted|failed|interview|rejected|offer|withdrawn`), `mode` (`auto|manual`)
  - `cv Json` (TailoredCV), `coverLetter @db.Text`, `pdfPath`, `answers Json` (`{question, answer, answerId, source: bank|llm_pending}`), `warnings String[]`
  - `submittedAt?`, `error?`, `screenshotPath?`, `createdAt`
- **`SavedAnswer` (answer bank):** `questionKey @unique` (normalized question text), `question`, `answer`, `approved Boolean`, `category` (`work_auth|salary|notice|links|eeo|motivation|other`), `updatedAt`.
- **`CompanyPortal`:** `company`, `ats`, `slug`, `enabled`. Seeded from career-ops `portals.example.yml`, filtered to Greenhouse, Lever and Ashby.
- **`SearchConfig`** (single row): `queries String[]` (for example "senior backend engineer", "full stack engineer"), `sites String[]`, `hoursOld` (default 72), `resultsPerSite` (default 30), `minScore` (default 4.0), `autoSubmitEnabled` (default false), `dailyAutoSubmitCap` (default 10), `shadowRunsRemaining` (default 5).
- Phase 1 `Preferences` supplies target roles, work authorization, salary, notice period and locations.

### Discovery (`src/lib/jobs/discover/*`, `services/jobspy/`)
- **JobSpy sidecar:** `services/jobspy/` is a small FastAPI app with pinned `python-jobspy`, added to `docker-compose.yml`. `POST /search {search_term, site_name[], is_remote: true, hours_old, results_wanted, country_indeed}` returns normalized JSON rows plus JobSpy's `errors` and `warnings`. LinkedIn is called with a small `results_wanted` and a pause between queries. No proxies in v1.
- **ATS boards (TS):**
  - Greenhouse: `boards-api.greenhouse.io/v1/boards/{slug}/jobs?content=true`
  - Lever: `api.lever.co/v0/postings/{slug}?mode=json`
  - Ashby: `api.ashbyhq.com/posting-api/job-board/{slug}?includeCompensation=true`
  - Only remote postings are kept.
- **Remote boards (TS):** Remotive and RemoteOK APIs. RemoteOK attribution is shown on `/jobs`.
- **Normalize and dedupe:** upsert by `externalId`. Within one `dedupeKey`, prefer the posting with a direct ATS `applyUrl`. Detect the ATS from the URL.
- **Running it:** `runDiscovery(): Promise<DiscoverySummary>` is called from a `/jobs` "Search now" button and from `npm run jobs:run`, which Saad can schedule with cron or launchd.

### Filtering and scoring (`src/lib/jobs/score/*`)
- **Structured eligibility:** Phase 1 `Preferences` gains `baseCountry` (ISO code, `PK`), `timezone` (`Asia/Karachi`) and `authorizedRegions String[]` (`["PK","EU"]`, where `EU` expands to the member-state codes).
- **Hard filters in code:**
  - `remoteScope` is classified from location and description phrases ("US only", "must reside in", "EU/UK only", "EMEA", "APAC", "within ±Nh of <TZ>", "worldwide", "anywhere"). The classifier returns `{ scope, regions, tzWindow? }`.
  - **Eligible:** `worldwide`; regions that intersect the authorized set (an EU country, "EU", "Europe" excluding UK-only, "EMEA", "APAC/Asia" including PK); or a timezone window that covers UTC+5 or any EU timezone.
  - **Filtered out with a reason:** country- or region-restricted roles outside that set (for example US-only or UK-only).
  - **Unknown scope:** sent to the LLM, which decides eligibility as a possible blocker. Such jobs are **never auto-submitted**: the gate also requires a code-classified eligible scope.
  - The title must match a Preferences target role or a SearchConfig query term.
  - Jobs already scored, dismissed or applied are skipped.
- **LLM evaluation** (Claude through the Phase 1 `src/lib/llm/` wrapper): only for jobs that pass the filters, capped per run (default 40).
  - Input: the job description, Phase 1 `prefilterSnapshot` of approved data, and Preferences.
  - Rubric: requirement match (weighted per requirement), seniority fit, location and work-authorization eligibility (a blocker), compensation versus Preferences, and legitimacy/red flags. It is ported from career-ops A–H, and the interview-prep and comp-research blocks are dropped.
  - Output: score, blockers, breakdown and summary. Jobs with `score ≥ minScore` and no blockers become `shortlisted`.

### Shortlist UI (`/jobs`)
- A table with filters for status, minimum score, source and ATS. Each row shows score, summary, blockers and links.
- Actions: Dismiss, Prepare, Apply (fill and stop), and Search now.

### Application prep (`src/lib/jobs/apply/prepare.ts`)
- Uses Phase 1 `tailorCV`, `verifyTailored`, `generateCoverLetter` and `renderCvHtml`/`renderPdf`. Output goes to `saved/applications/{jobId}/`.
- **Form questions:** Greenhouse from `.../jobs/{id}?questions=true`, Ashby and Lever from the form at fill time. Each question is normalized to a `questionKey`, then:
  - An approved `SavedAnswer` exists → use it (`source: bank`).
  - Otherwise Claude drafts an answer from the knowledge base and Preferences → stored as a `SavedAnswer` with `approved: false` (`source: llm_pending`). It appears in an **Answers** review section on `/review` (Phase 1 page). Once approved, it is reused forever.
  - EEO and demographic questions always get "Decline to self-identify" (or the closest option). Legal, attestation and "I certify" checkboxes are never ticked automatically.

### Applying (`src/lib/jobs/apply/runner.ts`, adapters in `src/lib/jobs/apply/ats/{greenhouse,lever,ashby}.ts`)
- Playwright (TS), headed and local. The adapters are ported from career-ops `prepare-application.mjs`. Each adapter fills contact fields, uploads the PDF, fills the cover letter field, and answers questions from `Application.answers`.
- **Auto-submit gate.** Submit is pressed only if **all** of these hold:
  1. `SearchConfig.autoSubmitEnabled` is true.
  2. The ATS is Greenhouse, Lever or Ashby.
  3. The score is at least `minScore` and there are no blockers.
  4. The tailored CV has **zero** verification warnings.
  5. **Every** question is answered from an **approved** `SavedAnswer` (no `llm_pending`).
  6. No CAPTCHA, unknown required field or upload error is detected.
  7. Today's auto-submits are below `dailyAutoSubmitCap`.
  7b. The code classifier rated the job's `remoteScope` eligible, not `unknown`.
  8. `shadowRunsRemaining` is 0. During the shadow period the runner stops before Submit, Saad submits, and the counter goes down.
- If any check fails, the runner fills and stops (`status: filled`). The reason is recorded and Saad finishes in the open browser.
- After submitting, a screenshot of the confirmation page is saved and the status becomes `submitted`. On error, the status is `failed` with a screenshot, and the job can be retried manually.
- **No double-applying:** `Application.jobId` is unique, and the same `dedupeKey` is never applied to twice.

### Tracker (`/applications`)
- A list by status with links to the job, PDF, cover letter, answers and screenshot. Saad can change the status by hand (interview, rejected, offer, withdrawn).

### MCP additions (extending Phase 1 `mcp/`)
- `search_jobs({query?, minScore?})` lists shortlisted or scored jobs.
- `get_job(id)` returns the job, score and application.
- `prepare_application(id)` returns the packet and the questions still pending.
- There is no MCP submit tool. Submitting stays in the UI and the runner, behind the gate.

### Licensing
- Ported career-ops code keeps its MIT notice in `THIRD_PARTY_NOTICES.md`. JobSpy is used as an MIT dependency. No AGPL code.

## Calls made by Claude (Saad to check)
- **"EU" is read as legal authorization to work in every EU member state**, so EU-only remote roles are eligible and can auto-submit. If it actually means "willing to relocate with sponsorship", EU-only roles should be scored but not auto-submitted.
- `minScore` 4.0, following career-ops' own advice.
- A daily auto-submit cap of 10.
- A **shadow period of 5**: the first 5 gate-passing applications stop before Submit, so Saad can check the filler works before trusting it.
- `autoSubmitEnabled` starts **off**. Saad turns it on.
- Auto-submit requires **every** answer to come from the approved answer bank, so new questions always cost one manual review, and only once.
- EEO questions get "Decline to self-identify". Attestation checkboxes are never ticked automatically.
- Claude, not Gemini, does job scoring. Job descriptions are public, and this keeps one LLM wrapper.
- Sources in v1: JobSpy (LinkedIn, Indeed, Glassdoor), Greenhouse/Lever/Ashby company boards, Remotive and RemoteOK. No Wellfound (no public API).

- **Questions collected up front:** Prepare collects every form question before anything is filled. Greenhouse questions come from its API. For Lever and Ashby, a headless Playwright pass reads the form fields without filling them. All new questions land in the answer bank for review before Apply, so a job can auto-submit on its first Apply once its answers are approved.
- **Detecting a manual submit:** during a fill-and-stop, the runner keeps the browser open and watches for the ATS confirmation page for up to 30 minutes. When it sees one, it screenshots it and marks the application `submitted`. Otherwise `/applications` has a "Mark submitted" button. Only confirmed submits reduce `shadowRunsRemaining`; abandoned fills don't count.
- **Readiness rule:** "no pending imported bullets at all", not "from the latest import".
- **Phase 1 interfaces:** Phase 2 is planned only after Phase 1 ships, using the interfaces that actually exist then. The names in this document (`completeJson`, `prefilterSnapshot`, `tailorCV`, `renderPdf`) follow the Phase 1 plan.

## Calls left to the builder
- Prompt wording, the remote-scope phrase list, and `questionKey` normalization.
- Playwright selector strategy within each adapter.
- FastAPI layout of the sidecar.
- Table layouts, following existing page styles.

## Build order (each slice ships on its own)
1. **2a: Discovery, filtering, scoring and `/jobs`.** Useful on its own: a daily scored shortlist.
2. **2b: Preparation, the answer bank, and fill-and-stop for Greenhouse, Lever and Ashby, plus `/applications`.**
3. **2c: The auto-submit gate, shadow period, cap and MCP tools.**

## Verification
- Unit tests with vitest:
  - source normalizers against recorded API fixtures for each source
  - dedupe and ATS detection
  - remote-scope classifier ("US only" → `country_restricted`; "Anywhere" → `worldwide`)
  - the scoring parse with Claude mocked
  - answer-bank matching
  - every gate condition: each failing condition yields fill-and-stop with the matching reason
- Sidecar: a pytest smoke test with JobSpy mocked; `docker compose up jobspy` then `curl POST /search` returns rows.
- Adapters: Playwright tests against saved HTML fixtures of a Greenhouse, a Lever and an Ashby form. Assert that the fields are filled, and that Submit is **not** clicked when the gate fails or during the shadow period.
- End to end:
  1. `npm run jobs:run` and confirm `/jobs` shows scored remote roles.
  2. Prepare one job, approve its pending answers on `/review`, and run Apply. The browser fills and stops (shadow period).
  3. Submit by hand, and check that `/applications` shows `submitted` with a screenshot.
  4. Run discovery again and confirm no duplicate postings or applications.

## Saad's to-do
- Finish the Phase 1 prerequisites: LinkedIn export, `ANTHROPIC_API_KEY`.
- Fill in Preferences (work authorization, salary, notice period, target roles) and the SearchConfig queries.
- Approve the first round of answer-bank entries.
