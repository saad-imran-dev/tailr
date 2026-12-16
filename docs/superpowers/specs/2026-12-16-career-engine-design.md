# Tailr Career Engine (v2): profile, job search, volume apply, reply feedback

> **Supersedes** the Phase 1 spec/plan (`tailr/docs/superpowers/specs/2026-12-12-knowledge-base-design.md`, `tailr/docs/superpowers/plans/2026-12-12-knowledge-base.md`) and the Phase 2 spec (`tailr/docs/superpowers/specs/2026-12-15-job-search-apply-design.md`).

## Context
Saad is a Pakistani master's student **based in Italy**, currently employed at Aperture and actively changing jobs. The student permit allows part-time work (about 20 h/week, to verify with the university or Questura), student jobs and internships. Full-time work needs employer visa sponsorship. Interviews are hard to get, so the strategy is **volume: 100–500+ applications**. Tailr already generates a tailored CV from a job description. This design grows it into one app that (1) holds the career profile, (2) searches jobs from goals set in the app, (3) applies in volume with a tailored CV, a short tailored description and a cover letter, and (4) reads reply emails to learn which CVs, profiles and sources get answers.

The earlier design was over-built for one person's dataset (evidence tables, sync cursors, a per-bullet review queue, MCP, JSON Resume) and too thin for volume (one settings row, 10 submits a day, click-to-apply). This version shrinks the profile side and builds out search profiles, the apply engine and the feedback loop.

## Decisions made by Saad
- Native in Tailr, reusing open-source parts: JobSpy (MIT) for search; Greenhouse/Lever/Ashby public job APIs; Playwright form-filling ported from career-ops (MIT).
- **Volume strategy**, with **unattended overnight runs within daily caps**.
- **LinkedIn Easy Apply stays out.** LinkedIn is for discovery only.
- **Scope:** Italy internships/part-time/student jobs, Italy full-time (sponsorship), other-EU full-time (sponsorship), remote for foreign employers.
- **Search goals are in-app settings** (several saved Search Profiles), never hard-coded.
- **Job language is a search parameter.** Only English is selectable until generation in other languages exists.
- **Metrics** come from Shortcut and git. The employer is OK with using the code and tickets. Saad types impact numbers himself.
- **Shrink the profile side.** Add an **email module** that tracks replies and feeds back which CVs and profiles work.
- **Manual first (2026-12-16):** build and run a manual-application system first (search, shortlist, packets, tracker, email feedback). Decide on the automatic engine after the first 30-50 applications and the insights.
- "desc" is read as a tailored professional summary per job (Claude's reading, unconfirmed).

## Goals
1. **Profile (lite):** the existing Tailr database and profile UI stay the single store. Add a LinkedIn ZIP import, a one-off metrics and candidate-bullet generator (Shortcut and git), and named CV variants.
2. **Search Profiles:** saved, editable searches, one per job type, each with its own eligibility and work-rights rules.
3. **Discover and score:** collect jobs, filter by language, hours, sponsorship signals and keywords, then score in tiers.
4. **Apply at volume:** an overnight queue prepares each application, fills the form, runs pre-submit checks and submits within caps. Unsupported sites go to a manual queue with the packet ready.
5. **Reply tracking:** read a dedicated application mailbox, classify replies, update statuses.
6. **Feedback:** show reply, interview and rejection rates by CV variant, Search Profile, source, ATS and score tier.

## Non-goals
- LinkedIn Easy Apply or any logged-in LinkedIn automation. Solving CAPTCHAs. Creating ATS accounts.
- Workday, Taleo and SuccessFactors form automation (manual queue only).
- Languages other than English (the parameter exists, generation does not).
- An MCP server, a JSON Resume export, evidence/provenance tables or a per-bullet review queue (all cut from the old design).
- Sending any email. The mailbox is read-only.
- Deciding the legal or tax position of remote work for foreign employers: Saad answers that, not the app.

## Anti-goals (revised for volume)
- Any false work-authorization or sponsorship answer. These always come from the Search Profile's rules, or the application stops.
- A bad template repeated hundreds of times (wrong company name, leftover placeholder, wrong language).
- Double-submitting, or hammering one company with many applications.
- Employer code, secrets or client names leaving the machine except in sanitized text sent to the drafting model. No file contents are sent.
- Auto-approval is by **rules and templates Saad approves once, plus an audit sample**, not by reviewing every answer. This is a deliberate trade for volume.

## Design

### 1. Profile (lite)
- **Single store:** existing Prisma models (`Profile`, `Skill`, `Experience`, `ExperienceBullet`, `Project`, `ProjectBullet`, `Education`). Additions: `ExperienceBullet.metric` and `ProjectBullet.metric` (text), plus `Certification` and `Language` tables. `Project.techUsed` stays a string. No provenance fields.
- **LinkedIn import:** `/import` takes the "Download your data" ZIP (`Positions`, `Education`, `Skills`, `Certifications`, `Languages`, `Profile` CSVs). It adds missing rows, matched by natural key (company + role + start date, school + degree, skill name). Existing rows are never overwritten. A missing CSV is skipped.
- **Metrics and candidate generator:** `scripts/gen-candidates.ts` (one-off, re-runnable) writes `saved/candidates.json` from:
  - **Shortcut** (REST, `SHORTCUT_API_TOKEN`): completed stories owned by Saad. Counts by type, points, titles, linked PRs and any numbers in descriptions. (Spike: 525 stories, 478 estimated, 1,108 points, 353 with PRs, only 29 of 423 descriptions with a metric-like number.)
  - **GitHub** (both accounts, REST): merged PRs and commits authored by Saad, as counts, additions/deletions, repos and languages, and PR titles and bodies. No file contents. Personal repos give project descriptions.
  - Claude drafts 2–4 candidate bullets per theme from titles and stats, after secrets and client names are stripped (`src/lib/sanitize.ts`; blocklist in the git-ignored `ingest.config.json`).
  - Output rows: `{ text, skills[], metric?, sourceRefs[] }`. `sourceRefs` are Shortcut story ids and PR urls.
- **Candidates page `/candidates`:** Saad edits each candidate, types any impact metric, and accepts or rejects. Accepted candidates become normal bullets through the existing bullet APIs. This replaces the old review queue.
- **CV variants:** `CvVariant { id, name, summary, skillOrder String[], experienceBulletIds String[], projectIds String[] }`, 3–5 named variants such as Backend, Full-stack, AI/agentic. A page edits them. Seeded from the first import.

### 2. Search Profiles (in-app, replaces Preferences and SearchConfig)
> **As built (Part 1):** the Search Profile is stored flat (`workRightsAuthorized` and `workRightsNeedsSponsorship` as free text, one `minScore`); the nested `sponsorship`/`workRights` objects and the Part 2 fields (`applyEnabled`, `dailyCap`, `coverLetter`, `minScoreFull`) do not exist. See "As built (Part 1)" at the end.

`SearchProfile { id, name, enabled, jobTypes[], countries[], remote, queries[], excludeKeywords[], excludeCompanies[], languages[] (default ["en"]), maxHoursPerWeek?, sponsorship { needed, requireSignal }, workRights { authorized, requiresSponsorship }, salaryFloor?, salaryAnswer, minScoreApply (default 3.0), minScoreFull (default 4.0), dailyCap, cvVariantIds[], coverLetter (when_field_exists | never), applyEnabled }`.
- `workRights` holds the literal answers the app gives to "authorized to work?" and "need sponsorship?". They are set per profile (for example Italy part-time: authorized yes, sponsorship no; full-time: authorized no, sponsorship yes). **A profile cannot be enabled for applying until both are set.** The remote-for-foreign-employers profile starts with `applyEnabled = false`.
- Part-time and student profiles filter on stated hours. Unknown hours go to the manual queue.
- The `languages` field only offers `en` for now.

### 3. Discovery, filtering and scoring (`src/lib/jobs/*`, `services/jobspy/`)
- **Sources**, one adapter each, run per Search Profile: JobSpy sidecar (FastAPI, LinkedIn, Indeed, Glassdoor, `country_indeed` from the profile's countries); Greenhouse, Lever, Ashby board APIs from a `CompanyPortal` list; Remotive and RemoteOK for remote profiles.
- **Normalize and dedupe:** by source id, and by normalized company + title. Detect the ATS from the apply URL (including the common European ones, for coverage stats).
- **Code filters:** language (detected from the description, must be in `languages`); sponsorship signal (`offered`, `not_offered`, `unknown`, from phrases such as "visa sponsorship" and "no sponsorship"; profiles with `requireSignal` need `offered`); hours; excluded keywords and companies; title/keyword match with `queries`.
- **Scoring (as built: not this; see "As built (Part 1)"):** a cheap keyword score first. Claude (Haiku-class model) scores only jobs above a keyword threshold, 1–5 with reasons. Tiers: **≥ `minScoreFull`** gets summary and cover letter, **between** the two thresholds gets summary only, **below `minScoreApply`** is dropped.
- Jobs of a profile are queued only if that profile has `applyEnabled`. Others stay on the shortlist for manual action.

### 4. Preparing an application (`src/lib/apply/prepare.ts`)
> **As built (Part 1):** `src/lib/apply/packet.ts` and `writing.ts`; every packet gets a summary and a cover letter (no tiers), the texts are read-only, and the writers send only sanitized profile text. See "As built (Part 1)".

- Pick the best `CvVariant` for the job (keyword overlap with its bullets). Reorder skills and bullets deterministically. Build the PDF with the existing template (`src/templates/cv-template.tsx`, Puppeteer from `/api/save`).
- **Description:** one short Claude call writes a 2–4 sentence professional summary for the job, grounded in the profile and job text. A checker rejects any number or skill not in the profile.
- **Contact email:** each application gets its own alias (`name+<applicationId>@<application mailbox>`). The PDF is built per application and prints that alias, and the form's email field uses it too, so replies to either are matched. If the form rejects `+`, the plain mailbox address is used and matching falls back to sender, company and title.
- **Cover letter:** generated when the form has a cover-letter field and the profile's setting allows it. Tier A gets a full one; tier B a short one.
- **Answers to form questions:**
  - factual fields from the profile (contact, links, education, notice period, location)
  - work authorization and sponsorship from the Search Profile's `workRights`
  - demographic questions: "decline to self-identify"
  - salary from `salaryAnswer`
  - free-text motivation questions: generated per job, short, grounded in the job and profile, never reused
  - anything else (unknown dropdowns, unusual required questions): the application goes to **needs_review**
  - attestation and "I certify" boxes are never ticked automatically; if required, the application goes to needs_review
- **Pre-submit assertions** (all must pass, else needs_review): company name and job title appear in the cover letter; no placeholders (`{{`, `[Company]`, `TODO`); output language is English; the PDF is attached; every required field is filled.

### 5. Apply engine (Part 2: NOT BUILT in Part 1; `src/lib/apply/*`, `npm run apply:run`)
- **Queue:** each `Application` moves `queued → preparing → ready → filling → submitted`, or ends in `needs_review`, `manual`, `uncertain` or `failed`. One application at a time.
- **Adapters (Playwright):** Greenhouse, Lever and Ashby first. Add the one or two most common European systems that the coverage spike shows. Any other ATS goes to **manual** with the CV, summary and answers ready and the page link.
- **Caps:** per profile daily cap, a global daily cap, and per company (default at most 2 applications per company per 90 days). All are settings.
- **Shadow period:** the first 5 applications per adapter stop before Submit so Saad can verify. The count is a setting.
- **Failure handling:** a CAPTCHA, bot challenge, unknown required field or upload error → `needs_review` with a screenshot, never solved. If the process dies after Submit was clicked → `uncertain`, never retried automatically; the email module or Saad resolves it. A kill switch (`applyEnabled`, global) is checked between applications.
- **Overnight:** launched from cron or launchd through `caffeinate`, in a headless or minimized browser (builder's call). Finishes with a run report at `/runs`: sent, needs review, manual, uncertain, failed.

### 6. Email feedback module (new) (`src/lib/mail/*`, `/inbox`, `npm run mail:sync`)
- **Mailbox:** a dedicated application email address (a new account used on every form). Read-only IMAP with an app password through `imapflow` and `mailparser` (MIT per their READMEs; verify at install). It never sends, deletes or marks messages. Local-first, no OAuth app.
- **Per-application alias:** where the form accepts it, the application uses a plus-address (`name+<applicationId>@…`) so each reply can be tied to its application by the `To` header. If the form rejects the `+`, matching falls back to sender domain, company and job title.
- **Sync:** polls INBOX (and spam) for new messages; stores `EmailEvent { messageId @unique, receivedAt, from, subject, snippet, class, confidence, applicationId? }`.
- **Classify:** rules first (known ATS sender domains), then a Haiku-class Claude call on subject, sender and a short snippet. Classes: `acknowledgement`, `rejection`, `recruiter_screen`, `interview_invite`, `assessment`, `info_request`, `offer`, `other`. Low confidence or no match goes to an **unmatched** list in `/inbox` for Saad to assign.
- **Effects:** updates `Application.status` and timestamps (first reply, interview, rejection). A `uncertain` application with a confirmation email becomes `submitted`. After 30 days with no reply, an application becomes `no_response`. Interview invites and assessments appear at the top of `/inbox`.
- **Privacy:** only the dedicated mailbox is read. Only subject, sender and a short snippet go to the model, and the full message is stored locally. *As built: the full message is NOT stored; only the sender, the subject and the first 300 characters are, by a privacy decision (see "As built (Part 1)").*

### 7. Applications and insights (`/applications`, `/insights`)
- `Application` records the Search Profile, CV variant, tier, source, ATS, summary text (hash), whether a cover letter was used, and timestamps. *(As built: no hash; the packet stores the summary text itself (`summaryText`), the cover letter text (`coverLetterText`, empty when none was written), the alias, the score, the CV variant and search profile ids, the warnings and the timestamps; the source and ATS are read from the job.)*
- `/insights` shows, per CV variant, Search Profile, source, ATS, tier, country and job type: applications sent, **reply rate** (anything other than an acknowledgement), interview rate, rejection rate and median days to first reply. Groups with fewer than 20 applications are marked "not enough data".
- Bulk status editing in `/applications` for cases the email module cannot see.

### 8. Readiness gate (replaces the old profile gate)
Applying and discovery run only when: a Profile exists; at least one role has at least 3 bullets; at least one `CvVariant` exists; and at least one enabled Search Profile has its `workRights` answers set. `/jobs` shows the checklist otherwise.

## Data model (new or changed)
> **As built (Part 1):** `Application` has the ten Part 1 statuses (`prepared`, `applied`, `acknowledged`, `screen`, `assessment`, `interview`, `offer`, `rejected`, `no_response`, `withdrawn`), not the queue states of Part 2; `EmailEvent` holds `folder`, `matchedBy`, `conflict`, `effect`, `resolution`, `suggestedStatus` and the evidence fields; `StatusChange` (the status history for the insights) and `MailSync` (the read cursor and lock) are additions. `prisma/schema.prisma` is the source of truth.

`SearchProfile`, `CvVariant`, `CompanyPortal`, `JobPosting` (source, externalId, url, applyUrl, ats, company, title, location, remote flag, language, sponsorship signal, hours, description, dedupeKey, status), `JobScore`, `Application` (as above), `EmailEvent`, `Certification`, `Language`, and `metric` on bullets. The old `SavedAnswer` bank is dropped: motivation answers are not reused, and factual answers come from the profile.

## Calls made by Claude (Saad to check)
- **LLM providers:** all new modules (scoring, summary, cover letter, form answers, email classification, candidate drafting) use Claude through a thin `src/lib/llm/` wrapper (`ANTHROPIC_API_KEY`). The existing Gemini code (`src/lib/tailoring.ts`, `src/lib/cover-letter.ts`) is left untouched.
- **`/generate` stays** as the manual, one-job tool with its current behavior. The apply engine is a separate path.
- **"desc" means the tailored summary.** It goes in the CV's summary section and in "about you / summary" form fields. `CvVariant.summary` is the fallback when a generated summary fails its checker. Insights do not group by summary style.
- **GitHub accounts:** the work account `muhammad-saad-imran` uses `GITHUB_TOKEN` (already in `.env`), covers `ApertureInsurance` org repos, reads only Saad's own PRs and commits, and is sanitized. The personal account `saad-imran-dev` reads public repos without a token; `GITHUB_TOKEN_PERSONAL` is optional for private ones.
- **Spike decision rule** ("supported" means Greenhouse, Lever, Ashby or the chosen European adapter):
  - 30% or more of filter-passing jobs supported, and at least 25 supported jobs a week: build S3 as designed.
  - 10–30% supported: build adapters for the supported ones; the manual queue (packet ready, one-click "mark applied") carries the rest.
  - under 10%: skip the adapters and ship the manual packet queue as the product.
  The thresholds are mine; Saad can change them after seeing the spike numbers.
- Existing Tailr database stays the single profile store (no second YAML source of truth).
- Per-job tailoring is limited to variant choice, ordering and a generated summary. Bullets are not rewritten per job.
- IMAP with an app password, not the Gmail API (its test-mode OAuth tokens expire in 7 days).
- Scoring thresholds 4.0 / 3.0, per-company limit 2 per 90 days, shadow 5 per adapter, `no_response` after 30 days. All are settings.
- Haiku-class model for scoring and email classification, Sonnet-class for the summary, cover letter and candidate drafting.
- Cover letters only when the form has the field.
- The coverage spike decides which European ATS adapters get built.

## Calls left to the builder
Prompt wording; phrase lists for sponsorship, hours and language detection; Playwright selectors; headless versus minimized browser; page layouts that follow the existing profile page; test layout following the existing vitest patterns.

## Release plan (revised 2026-12-16): manual first, automation later
Saad's decision: build **Part 1, a manual-application system**, run it, and let the data decide whether Part 2 (automation) earns its engineering.

**Part 1 (build now):**
- **Spike, then S1 Profile** (planned in `plans/2026-12-16-spike-and-profile-slice.md`).
- **S2 Search and shortlist** (`plans/2026-12-16-search-and-shortlist.md`): Search Profiles, discovery, filters, evidence-based fit check, liveness and ghost checks, `/jobs`.
- **S3 Packets and tracker** (`plans/2026-12-16-packets-and-feedback-loop.md`): for a chosen job, Tailr prepares a per-application CV (PDF), a tailored summary, a cover letter and a copy-paste answers sheet. Saad applies by hand and clicks "Mark applied". `/applications` tracks status.
- **S4 Email loop and insights** (same plan): read the application mailbox, classify replies, update statuses, and show reply rates by CV variant, Search Profile, source, ATS and score band. On from the first application.

**Part 2 (later, after the first 30-50 manual applications and the first insights):** the apply engine (section 5): Playwright adapters, the overnight queue, caps and the audit sample. Which adapters, and whether to build it at all, depends on the spike and on `/insights`.

In Part 1 every application is sent by Saad's hand, so the "approve rules and templates once" trade in the anti-goals applies from Part 2 only.

## Original build order (superseded by the release plan above)
- **Spike (throwaway, before any product code):** run JobSpy for each Search Profile and tally apply-URL hosts and ATS, language, sponsorship signals and stated hours. This decides whether 500 applications is feasible, which adapters to build and how much needs the manual queue.
- **S1 Profile and housekeeping:** commit the current uncommitted work; non-destructive seed guard; LinkedIn import; candidate generator and `/candidates`; `CvVariant`s.
- **S2 Search Profiles, discovery, scoring, `/jobs`.**
- **S3 Prepare and apply engine,** with the shadow period on, small caps, and the manual queue.
- **S4 Email module and insights.** Raise the caps only after this is live, so replies are tracked from the start of any real volume.

## Quality rules (apply like an engineer)
**Part 1:**
- **Evidence-based fit check:** Claude extracts the posting's requirements (marking must-haves). Code matches each to Saad's bullets and skills. Must-have coverage sets the score, and a years-of-experience gap is a blocker. Claude never sets the score. Only the posting text goes to the model, never the profile.
- **Liveness:** before a job is shortlisted or a packet is made, check it is still open (ATS page or API); closed jobs are dropped, unknown results are kept.
- **Ghost signals:** old postings, reposts across boards and missing details lower the score and are shown.
- **Writing rules:** summaries and cover letters are built from matched requirement and evidence pairs, with banned filler phrases, length caps, company name and title present, no placeholders, and every number and skill grounded in the profile.
- **Motivation drafts** ("why us") are grounded in the posting's own company description. If the posting has none, no draft is made. (Fetching the company's public page is deferred.)

**Part 2:**
- Skip postings that say they do not accept automated applications; spread submissions through the day within caps; hold a random audit sample for review; never use stealth or CAPTCHA-bypass tooling. Anything that blocks the bot goes to the manual queue.

## Verification
- Vitest: LinkedIn parser and dedupe; sanitizer; candidate generator with Shortcut and GitHub fixtures; source adapters against recorded fixtures; language, sponsorship and hours detectors; scoring parse with Claude mocked; every pre-submit assertion; every queue state transition including `uncertain`; caps; email classification and application matching (plus-alias and fallback); insights grouping and the 20-application floor.
- Playwright tests against saved HTML fixtures of Greenhouse, Lever and Ashby forms: fields filled, and Submit not clicked during shadow or when an assertion fails.
- IMAP: tests against a fake IMAP server or fixture messages.
- End to end: define one Search Profile; run discovery; run the apply queue (shadow mode) and submit one application by hand; send a test reply email to the application mailbox and confirm `/inbox` classifies it and `/applications` updates; confirm `/insights` shows it.

## Saad's to-do
- Download the LinkedIn data export (takes up to 24 hours).
- Create a dedicated application mailbox with an IMAP app password.
- Add `ANTHROPIC_API_KEY` to `.env` (Shortcut and GitHub tokens are already set).
- Set each Search Profile's work-rights answers, and check the remote-work and student-permit rules with your university or the Questura before enabling the remote profile.
- Confirm the "desc" reading, and confirm your Italian-permit hours limit.

## As built (Part 1)

Part 1 (profile, search and shortlist, packets, reply tracking, insights) is built and released on `feat/career-engine`; Part 2 (applying automatically) is not. What follows is what differs from the sections above, and why. Where the code and this document disagree, the code is right.

**What was built.** The profile slice (LinkedIn import, sanitized candidate drafting from Shortcut and GitHub, CV variants); search profiles, discovery from the JobSpy sidecar, the company boards and the remote sources, liveness and ghost checks, evidence-based scoring, the jobs page; packets (a CV PDF with a per-application alias address, a summary, a cover letter, an answers sheet) and the tracker; the read-only mail module (IMAP sync, rules and a model for classification, the inbox); `/insights`. The README is the user guide.

**Deviations, and why.**
- **Flat Search Profile**, not nested objects: `workRightsAuthorized` and `workRightsNeedsSponsorship` are free-text answers, there is one `minScore`, and the Part 2 fields are absent. (Plan B's global constraints.)
- **Evidence-based fit scoring** instead of a keyword score followed by a 1 to 5 model score with tiers: the model only extracts the posting's requirements (it never sees the profile), and code matches them against the profile and computes the score. This is the spec's own Part 1 quality rule (no number from nowhere), and it keeps the profile off the scoring prompt.
- **No tier-based generation.** Every packet gets a summary and a cover letter; there is no summary-only middle tier. The cost is small, Saad reads every packet before applying, and nothing is sent. To be decided again with the Part 2 apply engine.
- **Mail: a 300-character snippet is stored, not the full message.** A deliberate privacy decision: only the sender, the subject and the first 300 characters are stored or sent to the model, and mail that names no packet by its address is kept only when a phrase rule calls it job mail; everything else is dropped.
- **The mailbox is read-only and a DEDICATED account** (never an everyday one): `EXAMINE` and `BODY.PEEK`, TLS verified, nothing is marked, moved, deleted or sent; a scope test fails if a sending package is added.
- **A Host and Origin guard and the 127.0.0.1 binding**: the server listens on `127.0.0.1` only; a middleware and a check at the top of every API route refuse a foreign Host and cross-site writes (DNS rebinding and cross-site forms); `next` is pinned to a patched version (CVE-2025-29927).
- **A status history for the insights** (`StatusChange`): the insights count what happened (what mail changed, what the owner accepted, what the owner set by hand); a status the owner corrects stops counting.
- **The packet writers sanitize your own words** (bullets, metrics, the variant summary) with the same sanitizer and `ingest.config.json` blocklist as the candidate drafting, and do not call the model without that file.

**The coverage spike (Plan A, Task 2) was not run.** It was meant to decide which European ATS adapters Part 2 builds (the 30% and 10% rule). Nothing in Part 1 depends on it: the ATS of every job is detected and stored, so `/insights` and the jobs table already give the ATS breakdown from real runs. Only the Part 2 adapter choice depends on it, and the decision can use that stored data. There is no `spikes/` folder.

**Part 2 is not built**: no per-ATS adapters, no form filling, no queue, no caps, no shadow period, no `/runs`, no `needs_review` or `uncertain` states. The sections on them above describe the plan, not the code.

