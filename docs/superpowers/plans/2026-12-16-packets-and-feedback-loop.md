# Career Engine: Packets, Tracker and Feedback Loop (S3 + S4) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** For a shortlisted job, Tailr prepares an application packet (per-application CV PDF, tailored summary, cover letter, copy-paste answers). Saad applies by hand and marks it applied. Tailr then reads a dedicated application mailbox, classifies replies, updates statuses, and shows which CV variants, search profiles, sources and score bands get replies.

**Architecture:** `prepareApplication` combines the job's stored requirement matches, a chosen `CvVariant`, Claude-written text that is checked against the profile, and a per-application email alias (`name+<id>@mailbox`) printed on the CV. A read-only IMAP sync stores each message as an `EmailEvent`, matches it to an application by alias (or company fallback), and updates status. `/insights` aggregates by dimension.

**Tech Stack:** Next.js 15, Prisma 5, vitest, biome, zod, `react-dom/server`, Puppeteer (existing), `@anthropic-ai/sdk` via `src/lib/llm/`, `imapflow`, `mailparser`.

**Spec:** `docs/superpowers/specs/2026-12-16-career-engine-design.md` (sections 4, 6, 7 and the quality rules). **Depends on** `plans/2026-12-16-spike-and-profile-slice.md` and `plans/2026-12-16-search-and-shortlist.md` being built: models `Application`, `EmailEvent`, `MailSync`, `CvVariant`, `JobScore` (with `requirements` JSON of `MatchedRequirement`), `readiness`, `SearchProfile`.

**Deviation from the spec (decided in this plan):** motivation ("why us") drafts are grounded in the posting's own company description only. If the posting has none, no draft is made. Fetching the company's public page is deferred.

## Global Constraints

- Manual first: no code in this plan submits an application or sends an email. The mailbox is opened read-only (`readOnly: true`); no flags are set, nothing is moved or deleted.
- Only subject, sender and a 300-character snippet of each email go to an LLM (`claude-haiku-5-5`). Summaries and cover letters use `claude-sonnet-5-5`. All through `src/lib/llm/index.ts`.
- Every generated number and skill must exist in the profile (grounding check). A packet with unresolved issues shows them as warnings; it is not silently cleaned.
- Packets live in `saved/applications/{applicationId}/` (git-ignored `saved/`).
- A job has at most one `Application`. Preparing again returns the existing one.
- Existing Gemini code, `/generate` and `/api/save` behavior are unchanged (only the PDF helper is moved).
- Follow existing patterns: vitest with `vi.hoisted` prisma mocks, injected `f: typeof fetch`, zod request validation, biome before each commit. Branch `feat/career-engine`.
- Env vars: `APPLICATION_MAILBOX` (the dedicated address), `IMAP_HOST`, `IMAP_PORT`, `IMAP_USER`, `IMAP_PASSWORD`, `IMAP_FOLDERS` (default `INBOX,[Gmail]/Spam`).

## Review Focus

1. Preparing a packet twice, or clicking "Mark applied" twice, never duplicates rows or overwrites `appliedAt`. (Tasks 3, 4)
2. A generated cover letter with a wrong or missing company name, a placeholder, a banned phrase or an ungrounded number is caught and shown as a warning. (Task 2)
3. Syncing the same mailbox twice stores each message once; a changed `uidValidity` resets the folder; a failing classifier stores the message as `other` and never loses it. (Task 6)
4. Statuses only move forward, and a late acknowledgement never undoes an interview or a rejection. (Task 5)
5. Insights never divide by zero or show noise as signal: empty groups, groups under 20 applications, and applications with no replies. (Task 8)

## File Structure

- `src/lib/pdf.ts`, `src/lib/apply/{render-cv.tsx,cv,writing,packet}.ts`
- `src/lib/mail/{alias,classify,match,status,sync,imap}.ts`, `src/lib/insights.ts`
- `src/app/api/applications/**`, `src/app/api/{inbox,mail,insights}/**`
- `src/app/applications/page.tsx`, `src/app/applications/[id]/page.tsx`, `src/app/inbox/page.tsx`, `src/app/insights/page.tsx`
- `scripts/mail-sync.ts`

---

### Task 1: PDF helper and CV from a variant

**Files:** Create `src/lib/pdf.ts`, `src/lib/apply/cv.ts`, `src/lib/apply/render-cv.tsx`. Modify `src/app/api/save/route.ts` (import the helpers). Test: `src/lib/apply/__tests__/cv.test.ts`.

**Interfaces:**
- Produces:
  - `cvHtml(inner: string): string` and `renderPdf(html: string): Promise<Uint8Array>`, moved unchanged from `src/app/api/save/route.ts`.
  - `type VariantLike = { name: string; summary: string; skillOrder: string[]; experienceBulletIds: string[]; projectIds: string[] }`
  - `cvFromVariant(variant: VariantLike, snapshot: ProfileSnapshot, summary: string): TailoredCV`: experiences keep snapshot order and only bullets whose id is in `experienceBulletIds` (bullet text only); an experience with no selected bullets is omitted; projects are those with id in `projectIds`, with all their bullets; skills are the names in `skillOrder` that exist in the snapshot (in that order, with the snapshot's category), or all skills when `skillOrder` is empty; education is all rows; `selectedSummary` is `summary`; `matchedKeywords` and `missingKeywords` are `[]`.
  - `renderCvPdf(opts: { cv: TailoredCV; profile: { name: string; email: string; phone: string | null; location: string | null; githubUrl: string | null; linkedinUrl: string | null; portfolioUrl: string | null }; outPath: string }): Promise<void>`: `renderToStaticMarkup(<CVTemplate .../>)`, wrapped by `cvHtml`, rendered by `renderPdf`, written to `outPath` (parent directory created).

- [ ] **Step 1: Write failing tests** for `cvFromVariant` with a small snapshot: only selected bullets appear, in snapshot order; an experience with none selected is omitted; unknown skill names in `skillOrder` are dropped and order is kept; empty `skillOrder` returns all skills; `selectedSummary` equals the argument.
- [ ] **Step 2:** Run `npx vitest run src/lib/apply`. Expected: FAIL.
- [ ] **Step 3:** Move `cvHtml` and `renderPdf` into `src/lib/pdf.ts` and import them in the save route; implement `cvFromVariant` and `renderCvPdf` (reuse `src/templates/cv-template.tsx` unchanged).
- [ ] **Step 4:** Run `npx tsc --noEmit && npx vitest run && npm run check`. Expected: PASS (existing `/api/save` behavior unchanged). Commit: `feat: per-variant CV rendering`.

---

### Task 2: Summary, cover letter and grounding checks

**Files:** Create `src/lib/apply/writing.ts`. Test: `src/lib/apply/__tests__/writing.test.ts`.

**Interfaces:**
- Consumes: `ProfileSnapshot`, `completeJson`, `MatchedRequirement` (Search plan Task 7).
- Produces:
  - `type EvidencePair = { requirement: string; evidence: string }`
  - `type WritingInput = { company: string; title: string; description: string; pairs: EvidencePair[]; variantSummary: string }`
  - `const BANNED_PHRASES: string[]` (at least: "excited to apply", "writing to express my interest", "passionate", "team player", "fast-paced", "dynamic environment", "synergy", "hit the ground running")
  - `checkGrounding(text: string, snapshot: ProfileSnapshot, jobDescription: string): string[]`: issues for (a) any number token (`/\d[\d,.]*%?/`) not present in the profile corpus (bullet text, metrics, summary, skills, dates, education), and (b) any skill-like token (capitalized word, or containing `.`, `+` or `#`) that appears in both the output and the job description but not in the profile corpus.
  - `checkCoverLetter(text: string, input: { company: string; title: string }): string[]`: issues when under 120 or over 250 words, over 3 paragraphs, missing the company name or the job title (case-insensitive), containing a placeholder (`/\{\{|\[(company|name|role|position)\]|TODO|lorem/i`) or a banned phrase.
  - `writeSummary(input: WritingInput, snapshot: ProfileSnapshot, llm?: typeof completeJson): Promise<{ text: string; usedFallback: boolean }>`: 2–4 sentences, at most 450 characters, built from `pairs`; on failed checks one retry listing the issues; if still failing, `{ text: input.variantSummary, usedFallback: true }`.
  - `writeCoverLetter(input: WritingInput, snapshot: ProfileSnapshot, llm?: typeof completeJson): Promise<{ text: string; warnings: string[] }>`: one retry on failed checks; remaining issues are returned as `warnings`.
  - `writeMotivation(input: { company: string; title: string; description: string }, snapshot: ProfileSnapshot, llm?: typeof completeJson): Promise<string | null>`: a 2–3 sentence "why this company" draft grounded only in the posting's description of the company; `null` when the description has no concrete company information (the model returns `null`).

- [ ] **Step 1: Write failing tests** with a fake `llm`: `checkGrounding("Cut errors by 73%", ...)` flags the number when the profile has no 73; "Kubernetes" in output and JD but not in the profile is flagged, and not flagged when the profile lists it; `checkCoverLetter` flags a missing company name, `[Company]`, "I am excited to apply", 80 words and 400 words; `writeSummary` retries once when the first output has an ungrounded number, and returns the variant summary with `usedFallback: true` when the retry also fails; `writeCoverLetter` returns the text plus warnings when it still fails after the retry; `writeMotivation` returns `null` when the model returns null; every `user` prompt passed to `llm` contains the evidence pairs and not the full profile.
- [ ] **Step 2:** Run `npx vitest run src/lib/apply/__tests__/writing.test.ts`. Expected: FAIL.
- [ ] **Step 3:** Implement. Prompts instruct: use only the supplied pairs and facts, name the company and title naturally, no filler, plain tone.
- [ ] **Step 4:** Run `npx vitest run && npm run check`. Expected: PASS. Commit: `feat: grounded summary and cover letter writing`.

---

### Task 3: Packet preparation

**Files:** Create `src/lib/apply/packet.ts`, `src/app/api/applications/prepare/route.ts`. Test: `src/lib/apply/__tests__/packet.test.ts`, `src/app/api/__tests__/applications-prepare.test.ts`.

**Interfaces:**
- Consumes: Tasks 1–2; `JobScore.requirements`; `loadProfileSnapshot`; `profileReadiness`; `computeScore` helpers `totalExperienceYears`.
- Produces:
  - `aliasFor(mailbox: string, applicationId: string): string` (`saad@x.com` and `abc123` give `saad+abc123@x.com`; a mailbox that already contains `+` is an error)
  - `type AnswerItem = { key: string; label: string; value: string; kind: "factual" | "work_rights" | "salary" | "eeo" | "draft" }`
  - `buildAnswers(args: { profile: NonNullable<ProfileSnapshot["profile"]>; snapshot: ProfileSnapshot; alias: string; sp: SearchProfile; motivation: string | null; now: Date }): AnswerItem[]`: items for full name, email (the alias), phone, location, LinkedIn, GitHub, portfolio, years of experience (rounded to one decimal, from `totalExperienceYears`), highest education line, availability (`sp.availabilityAnswer`), work authorization (`sp.workRightsAuthorized`), sponsorship required (`sp.workRightsNeedsSponsorship`), expected salary (`sp.salaryAnswer`, else a line built from `sp.salaryFloor`), "Gender / ethnicity / veteran / disability: Decline to self-identify" (`eeo`), and the motivation draft labeled "Why this company? (DRAFT: review before using)" (`draft`) only when `motivation` is not null. Items whose source value is empty are omitted.
  - `pickVariant(variants: (VariantLike & { id: string })[], requirements: { bulletId: string | null }[]): string | null`: the variant whose `experienceBulletIds` contains the most requirement `bulletId`s (ties go to the first); `null` when there are no variants.
  - `prepareApplication(jobId: string, opts?: { cvVariantId?: string }, deps?: { write?: typeof writeSummary; letter?: typeof writeCoverLetter; motivation?: typeof writeMotivation; pdf?: typeof renderCvPdf; now?: () => Date }): Promise<Application>`
  - `POST /api/applications/prepare` `{ jobId, cvVariantId? }` returns the application; 409 `{ missing }` when not ready; 400 when the job has no `JobScore`; 500 with a clear message naming `APPLICATION_MAILBOX` when it is unset.

Behavior: return the existing `Application` for the job if there is one. Otherwise create the row first (to get its id), derive `alias`, pick the variant (the given one, else `pickVariant` among the search profile's `cvVariantIds`, else among all variants), write the summary, build the CV with `cvFromVariant` and render it to `saved/applications/{id}/cv.pdf` with the alias as the email, write the cover letter to `cover-letter.txt`, build answers, and update the row (`summaryText`, `coverLetterText`, `answers`, `pdfPath`, `warnings` from the cover letter plus `"Summary used the variant fallback"` when applicable, `score` from the `JobScore`, `cvVariantId`, `searchProfileId`).

- [ ] **Step 1: Write failing tests** (prisma and deps faked): `aliasFor("saad@x.com","abc")` is `saad+abc@x.com`; a plus in the mailbox throws; `buildAnswers` includes the alias as the email value, `kind: "work_rights"` items equal the profile's literal answers, an EEO item, and omits empty values; the motivation item exists only when a draft is passed and is `kind: "draft"`; `pickVariant` returns the variant containing the most matched bullets; preparing twice calls the writers once and returns the same application; a missing `APPLICATION_MAILBOX` throws an error matching `/APPLICATION_MAILBOX/`; the PDF is rendered with the alias in the profile email; cover-letter issues end up in `warnings`.
- [ ] **Step 2:** Run `npx vitest run src/lib/apply/__tests__/packet.test.ts src/app/api/__tests__/applications-prepare.test.ts`. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run `npx tsc --noEmit && npx vitest run && npm run check`. Expected: PASS. Commit: `feat: application packet preparation`.

---

### Task 4: Packet page and applications tracker

**Files:** Create `src/app/api/applications/route.ts`, `src/app/api/applications/[id]/route.ts`, `src/app/api/applications/[id]/applied/route.ts`, `src/app/api/applications/[id]/cv/route.ts`, `src/app/api/applications/bulk-status/route.ts`, `src/app/applications/page.tsx`, `src/app/applications/[id]/page.tsx`. Modify `src/app/jobs/page.tsx` (add a "Prepare packet" button), `src/app/layout.tsx` (nav "Applications", "Inbox", "Insights"). Test: `src/app/api/__tests__/applications-routes.test.ts`.

**Interfaces:**
- Produces:
  - `const APPLICATION_STATUSES = ["prepared","applied","acknowledged","screen","assessment","interview","offer","rejected","no_response","withdrawn"] as const`
  - `GET /api/applications?status=` (with the job's company, title, url, source, ats); `GET /api/applications/[id]`; `PUT /api/applications/[id]` `{ status }` (400 for a status outside the list); `POST /api/applications/[id]/applied` (sets `status "applied"`, `appliedAt = now` only when `appliedAt` is null, and the job's status to `applied`; a second call changes nothing); `GET /api/applications/[id]/cv` streams the PDF; `POST /api/applications/bulk-status` `{ ids, status }`.

- [ ] **Step 1: Write failing tests:** "applied" twice keeps the first `appliedAt` and calls `job.update` once with status `applied`; `PUT` with `status: "bogus"` is 400; bulk-status updates only the given ids and rejects an invalid status; `GET /api/applications/[id]/cv` returns 404 when `pdfPath` is null.
- [ ] **Step 2:** Run `npx vitest run src/app/api/__tests__/applications-routes.test.ts`. Expected: FAIL.
- [ ] **Step 3:** Implement the routes with zod. Build the pages:
  - `/applications`: table with status filter, checkboxes, a bulk "set status" control, company and title, score, variant, applied date, and a link to the packet.
  - `/applications/[id]`: link "Open application page" (new tab), PDF link, summary and cover letter text areas each with a Copy button, a warnings panel when `warnings` is non-empty, an answers table with a Copy button per value and a DRAFT badge on `draft` rows, the email alias shown prominently with a note to use it in the form, a "Mark applied" button, and a status select.
  - `/jobs`: "Prepare packet" calls `POST /api/applications/prepare` and links to the packet.
- [ ] **Step 4:** Run `npx tsc --noEmit && npx vitest run && npm run check`. Expected: PASS. Commit: `feat: application packet page and tracker`.

---

### Task 5: Mail classification, matching and status rules

**Files:** Create `src/lib/mail/{alias,classify,match,status}.ts`. Test: `src/lib/mail/__tests__/{alias,classify,match,status}.test.ts`.

**Interfaces:**
- Consumes: `completeJson`.
- Produces:
  - `type MailClass = "acknowledgement" | "rejection" | "recruiter_screen" | "interview_invite" | "assessment" | "info_request" | "offer" | "other"`
  - `applicationIdFromAddresses(addrs: string[], mailbox: string): string | null`: the first address of the form `<local>+<id>@<domain>` whose local and domain match `mailbox` (case-insensitive) gives `<id>`.
  - `classifyByRules(subject: string, snippet: string, from: string): { class: MailClass; confidence: number } | null`: rules in this order: rejection ("unfortunately", "not moving forward", "other candidates", "decided not to proceed", "will not be proceeding"); offer ("pleased to offer", "offer of employment"); assessment ("coding challenge", "take-home", "assessment", "hackerrank", "codility"); interview_invite ("schedule an interview", "invite you to interview", "interview with", "book a time", "calendly"); recruiter_screen ("quick call", "intro call", "screening call", "chat with"); acknowledgement ("thank you for applying", "application received", "we received your application", "thanks for your interest"). First match wins with confidence 0.9; no match gives `null`.
  - `classifyMail(m: { subject: string; snippet: string; from: string }, llm?: typeof completeJson): Promise<{ class: MailClass; confidence: number }>`: rules first, else one `claude-haiku-5-5` call returning `{ class, confidence }`; an LLM failure returns `{ class: "other", confidence: 0 }` and never throws.
  - `matchApplication(m: { from: string; subject: string; addrs: string[] }, apps: { id: string; company: string }[], mailbox: string): { applicationId: string | null; how: "alias" | "company" | "none" }`: alias first (must be an id in `apps`); otherwise exactly one app whose company name (lowercased, 3+ characters) appears in `from` or `subject`; anything else is `none`.
  - `const STATUS_RANK: Record<string, number>` (`prepared` 0, `applied` 1, `acknowledged` 2, `screen` 3, `assessment` 3, `interview` 4, `offer` 5, `rejected` 5; `no_response` and `withdrawn` are terminal and never changed by mail)
  - `nextStatus(current: string, cls: MailClass): string`: mapping `acknowledgement→acknowledged`, `recruiter_screen→screen`, `assessment→assessment`, `interview_invite→interview`, `offer→offer`, `rejection→rejected`, others keep `current`; the new status applies only if its rank is higher than the current rank, or if it is `rejected` or `offer` and the current status is not `offer`; a current of `no_response` or `withdrawn` stays.
  - `isReply(cls: MailClass): boolean` (true for every class except `acknowledgement` and `other`)

- [ ] **Step 1: Write failing tests:** alias parsing (`saad+abc@x.com` with mailbox `saad@x.com` gives `abc`; a different domain gives null); each rule phrase gives its class; "Thank you for applying" → acknowledgement; an unmatched subject gives null from rules and calls the fake `llm`; an `llm` that throws gives `{ other, 0 }`; `matchApplication` prefers the alias over a company hit, matches a unique company, and returns `none` for two matching companies or a company under 3 characters; `nextStatus("interview","acknowledgement")` stays `interview`; `nextStatus("applied","rejection")` is `rejected`; `nextStatus("offer","rejection")` stays `offer`; `nextStatus("no_response","interview_invite")` stays `no_response`; `nextStatus("applied","other")` stays `applied`.
- [ ] **Step 2:** Run `npx vitest run src/lib/mail`. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run `npx vitest run && npm run check`. Expected: PASS. Commit: `feat: mail classification, matching and status rules`.

---

### Task 6: IMAP sync

**Files:** Create `src/lib/mail/{sync,imap}.ts`, `scripts/mail-sync.ts`, `src/app/api/mail/sync/route.ts`. Modify `package.json` (`imapflow`, `mailparser`; script `mail:sync`). Test: `src/lib/mail/__tests__/sync.test.ts`.

**Interfaces:**
- Consumes: Task 5; `EmailEvent`, `MailSync`, `Application`.
- Produces:
  - `type RawMail = { uid: number; messageId: string; receivedAt: Date; from: string; to: string[]; subject: string; text: string }`
  - `interface MailSource { folders(): string[]; uidValidity(folder: string): Promise<string>; fetchSince(folder: string, lastUid: number): Promise<RawMail[]> }` (no write methods)
  - `imapSource(env?: NodeJS.ProcessEnv): MailSource` (`imapflow` with `getMailboxLock(folder, { readOnly: true })`; `mailparser` for the text)
  - `type SyncSummary = { folders: { folder: string; fetched: number; matched: number; unmatched: number }[]; staleMarked: number }`
  - `syncMailbox(deps?: { source?: MailSource; classify?: typeof classifyMail; now?: () => Date; mailbox?: string }): Promise<SyncSummary>`
  - `markStale(now: Date, days?: number): Promise<number>` (default 30: applications with status `applied` or `acknowledged` and `appliedAt` older than `days` become `no_response`)
  - `POST /api/mail/sync` returns the summary.

Behavior: for each folder, compare `uidValidity` with `MailSync.uidValidity` (a change resets `lastUid` to 0), fetch messages with a UID above `lastUid`, and for each: skip if `messageId` already exists; `snippet` is the first 300 characters of `text` with whitespace collapsed; classify from subject, snippet and from; match via `matchApplication` against all applications with status not `prepared`; create the `EmailEvent` (`applicationId` null when unmatched); for a matched application set `status` with `nextStatus` and `firstReplyAt = receivedAt` when `isReply` and it is still null. Update `MailSync.lastUid` after the folder succeeds. `markStale` runs at the end.

- [ ] **Step 1: Write failing tests** with a fake `MailSource` and prisma mock: syncing the same messages twice stores each `messageId` once; a changed `uidValidity` re-fetches from UID 0; a matched interview invite sets status `interview` and `firstReplyAt`; an acknowledgement sets `acknowledged` but not `firstReplyAt`; an acknowledgement arriving after an interview does not change the status; a failing `classify` stores the message as `other` with confidence 0 (via the real `classifyMail`'s own fallback or a rejecting fake) and the sync continues; an unmatched message is stored with `applicationId: null`; `markStale` moves a 31-day-old `applied` application to `no_response` and leaves a 10-day-old one; the stored snippet is at most 300 characters; the source object passed in exposes no method other than the three in `MailSource`.
- [ ] **Step 2:** Run `npx vitest run src/lib/mail/__tests__/sync.test.ts`. Expected: FAIL.
- [ ] **Step 3:** Implement `sync.ts` and `imap.ts`; the script prints the summary and exits non-zero on connection errors, with the message naming the missing env var.
- [ ] **Step 4:** Run `npx tsc --noEmit && npx vitest run && npm run check`. Expected: PASS. Commit: `feat: read-only IMAP sync with reply classification`.

---

### Task 7: Inbox page

**Files:** Create `src/app/api/inbox/route.ts`, `src/app/api/inbox/[id]/assign/route.ts`, `src/app/inbox/page.tsx`. Test: `src/app/api/__tests__/inbox-routes.test.ts`.

**Interfaces:**
- Produces: `GET /api/inbox` returns `{ priority: EventRow[]; unmatched: EventRow[]; recent: EventRow[]; applications: { id: string; company: string; title: string }[] }` where `EventRow = { id: string; receivedAt: string; from: string; subject: string; snippet: string; class: MailClass; confidence: number; applicationId: string | null; company: string | null }`; `priority` holds `interview_invite`, `assessment`, `recruiter_screen` and `offer` events from the last 30 days, `unmatched` events with no application, `recent` the latest 50. `POST /api/inbox/[id]/assign` `{ applicationId }` sets the event's application, applies `nextStatus` and `firstReplyAt` as the sync does, and returns 404 for an unknown event or application.

- [ ] **Step 1: Write failing tests:** assigning an unmatched interview invite sets the application to `interview` and sets `firstReplyAt`; assigning to an unknown application is 404; `GET /api/inbox` puts interview invites in `priority` and events with null `applicationId` in `unmatched`.
- [ ] **Step 2:** Run `npx vitest run src/app/api/__tests__/inbox-routes.test.ts`. Expected: FAIL.
- [ ] **Step 3:** Implement. Build `/inbox`: a "Sync now" button (`POST /api/mail/sync`, shows the summary), priority events on top, an unmatched list with an application select and an Assign button, and a recent list. Show the mailbox address and a note that it is read-only.
- [ ] **Step 4:** Run `npx tsc --noEmit && npx vitest run && npm run check`. Expected: PASS. Commit: `feat: inbox page`.

---

### Task 8: Insights

**Files:** Create `src/lib/insights.ts`, `src/app/api/insights/route.ts`, `src/app/insights/page.tsx`. Test: `src/lib/__tests__/insights.test.ts`.

**Interfaces:**
- Produces:
  - `type InsightDimension = "cvVariant" | "searchProfile" | "source" | "ats" | "scoreBand"`
  - `type InsightApp = { cvVariant: string | null; searchProfile: string | null; source: string; ats: string; score: number | null; appliedAt: Date | null; firstReplyAt: Date | null; classes: MailClass[] }`
  - `type InsightRow = { key: string; applied: number; replied: number; interviews: number; rejections: number; replyRate: number; interviewRate: number; rejectionRate: number; medianDaysToFirstReply: number | null; lowSample: boolean }`
  - `computeInsights(apps: InsightApp[], dimension: InsightDimension): InsightRow[]`: only apps with `appliedAt` count; group key is the dimension value (`"(none)"` for null; `scoreBand` is `">=4"`, `"3-4"` or `"<3"`, `"(none)"` when the score is null); `replied` is apps with `firstReplyAt`; `interviews` is apps whose `classes` include `recruiter_screen`, `interview_invite`, `assessment` or `offer`; `rejections` is apps with a `rejection` class; rates are counts over `applied` (0 when `applied` is 0); `medianDaysToFirstReply` is the median of whole-and-fractional days from `appliedAt` to `firstReplyAt` over replied apps (null when none); `lowSample` is `applied < 20`. Rows are sorted by `applied` descending.
  - `GET /api/insights?dimension=` returns rows; the page shows all five dimensions.

- [ ] **Step 1: Write failing tests:** a fixture of 25 applied apps in one group with 5 replies gives `replyRate 0.2`, `lowSample: false`; a group of 3 has `lowSample: true`; apps without `appliedAt` are ignored; a group with zero replies has `medianDaysToFirstReply: null` and rates of 0 (no NaN); the median of replies after 2, 4 and 10 days is 4; `scoreBand` buckets 4.2, 3.4 and 2.9 into `>=4`, `3-4` and `<3`; null dimension values group under `(none)`.
- [ ] **Step 2:** Run `npx vitest run src/lib/__tests__/insights.test.ts`. Expected: FAIL.
- [ ] **Step 3:** Implement. Build `/insights`: one table per dimension, rates as percentages, a "Not enough data (fewer than 20 applications)" badge on `lowSample` rows, and an explanation line that "reply" means anything other than an automatic acknowledgement.
- [ ] **Step 4:** Run `npx tsc --noEmit && npx vitest run && npm run check`. Expected: PASS. Commit: `feat: reply insights`.

---

### Task 9: README and end-to-end check

**Files:** Modify `README.md`.

- [ ] **Step 1:** Document: the packet flow (prepare, apply by hand with the alias email, mark applied), the mailbox setup (a dedicated address, IMAP enabled, an app password, the env vars), `npm run mail:sync`, and the pages `/applications`, `/inbox`, `/insights`.
- [ ] **Step 2: End to end** (needs the earlier plans built, a dedicated mailbox, `ANTHROPIC_API_KEY`): from `/jobs` prepare a packet for one real shortlisted job; open the packet page and check the PDF shows the alias email and no placeholder text, the cover letter names the right company, and warnings are empty or explained; apply by hand using the alias; click "Mark applied". Send a test email from another account to the alias with the subject "Thank you for applying", then another with "We would like to schedule an interview". Run `npm run mail:sync` and confirm `/inbox` and `/applications` show `acknowledged` then `interview`; run sync again and confirm nothing duplicates; open `/insights` and confirm the application appears with a "not enough data" badge.
- [ ] **Step 3:** Run `npx tsc --noEmit && npx vitest run && npm run check`. Expected: PASS. Commit: `docs: README for packets and feedback loop`.
