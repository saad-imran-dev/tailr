# Tailr

A single-user career tool. It keeps a structured profile (skills, experience, projects, education), tailors a CV to a pasted job description, and (the career engine) turns your work history and a LinkedIn export into a reviewed profile, then finds and scores jobs against it.

What is built:

- **Profile and CV** (the original app): `/profile`, `/generate`.
- **Profile slice**: LinkedIn import (`/import`), a candidate-bullet generator fed by Shortcut and GitHub (`npm run gen:candidates`) with a review page (`/candidates`), and named CV variants (`/cv-variants`).
- **Search and shortlist**: search profiles (`/search-profiles`), job discovery, scoring and the shortlist page (`/jobs`). See "Job search and shortlist".
- **Application packets and the tracker**: for a shortlisted job, "Prepare packet" makes a CV PDF with its own email address (the alias), a grounded summary, a cover letter and answers to the usual form questions; `/applications` lists them and `/applications/[id]` is where you read, copy and mark one applied. See "Applying: packets, the tracker and insights".
- **Mail and insights**: `npm run mail:sync` reads the replies (read-only), the Inbox (`/inbox`) shows them and the status changes they suggest, and `/insights` counts what works. See "Mail tracking" and "Insights".

## What runs, what is manual, what is never done

- **Runs when you press a button or a command, and nowhere else.** Discovery, scoring, preparing a packet and the mail sync are started by you (`/jobs`, `/applications`, `/inbox`, or `npm run jobs:discover`, `npm run jobs:score`, `npm run mail:sync`). There is no scheduler and nothing runs by itself in the background.
- **Manual, by design.** You read every packet before you use it. You apply by hand, on the company's own site, with the packet's email address (the alias), and you press "Mark applied" yourself. A rejection or an offer that a reply suggests waits for you to accept it in the Inbox. You decide every status that matters.
- **Never done.** Tailr sends no email or application to anyone and fills no form (the code has no way to send mail, and a test fails if a sending package is ever added). It does send text to Anthropic (mail snippets, packet drafts) and to Gemini (the older `/generate` flow); see "Caveats (profile slice)". Reading replies is read-only: the mailbox is opened read-only, nothing is marked as read, flagged, moved or deleted. LinkedIn Easy Apply is excluded (no scraping of LinkedIn apply flows, no automation of it). The scoring model never sees your profile, the metrics and languages added for scoring and packets never reach Gemini (the older `/generate` flow still sends your profile to Gemini), and the mail model sees only the sender, subject and first 300 characters of a reply to a packet.
- **Not built.** Part 2 of the plan, applying automatically (filling and submitting forms), is NOT built and nothing here prepares the ground for sending on your behalf.

## Stack

- Next.js 15 (App Router) + TypeScript + Tailwind CSS
- PostgreSQL via Prisma
- Google Gemini SDK (`gemini-2.5-flash`): CV tailoring and cover letters (`/generate`)
- Anthropic SDK: candidate drafting (Sonnet) and job scoring (Haiku)
- vitest, biome

## First run

Do these in order. Nothing here is hard-coded to one person: your names, clients and answers live in `.env`, `ingest.config.json` and the app.

1. **Install and configure.** You need **Node 22.3 or newer** (`package.json` says `engines.node >=22.3`; `.nvmrc` says 22, so `nvm use` picks it up). `npm install`, then `cp .env.example .env` and set at least `ANTHROPIC_API_KEY` (candidate drafting, scoring and the packet writers) and **`APPLICATION_MAILBOX`**, which packets need: it is the address on your CVs, so create the separate Gmail account for applications first (see "Mail tracking"; the alias of a packet is `you+<number>@your-domain`). `npm install` also downloads Chromium for the packet PDFs (if that fails, see "Developer checks"). `GEMINI_API_KEY` is only needed for `/generate`. `SHORTCUT_API_TOKEN` and `GITHUB_TOKEN` (and `GITHUB_TOKEN_PERSONAL` for a second account) feed the candidate generator: without `SHORTCUT_API_TOKEN` Shortcut is skipped, and a GitHub account without its token reads only public data (both are reported as warnings). `DATABASE_URL` already points at the docker-compose database. Keys are read on the server only.
2. **Get your LinkedIn data export.** LinkedIn, Settings, Data privacy, "Get a copy of your data": ask for the full archive (or at least Positions, Education, Skills, Certifications and Languages) and download the ZIP. There is no folder to put it in: you upload the ZIP in the app at `/import` (step 7). Check the language levels on your LinkedIn profile first: the scorer compares them with what a posting asks for ("fluent" is C1, which needs "Full professional proficiency" or "Native"), so an understated level makes strong jobs look weaker.
3. **Write `ingest.config.json`.** `cp ingest.config.example.json ingest.config.json` (the copy is git-ignored) and list your client names, your current company and your GitHub accounts. See "Client names" below: hyphen, underscore and camelCase forms are matched for you, and a name of 4 letters or fewer needs a trailing `*` (`"Acme*"`). The generator refuses to run without this file, and **so does packet preparation**: without it no packet text is written by the model (see "What leaves your machine"). Write `"blockedClientNames": []` if you have none, so that it is a decision.
4. **Start the database.** `docker compose up -d` starts Postgres on `127.0.0.1:55432` only (the password is `tailr`, so it is never exposed to the network). The job-board scraper is a separate opt-in service and is not started here.
5. **Migrate.** `npm run db:migrate`. Do not run `npm run db:seed` on a real database: it wipes the profile tables and loads sample data. After a pull that changes `prisma/schema.prisma`, run `npm run db:generate` (a schema change without it leaves the generated client out of date; `npm install` generates it the first time) and `npx prisma migrate deploy` to apply new migrations to a database that already has data (`db:migrate` is the development command that creates them).
6. **Start the app.** `npm run build` once, then `npm run start` (Tailr listens on `127.0.0.1` only, see "Notes / constraints"). The server runs in its own terminal: leave it running and use another one for the other commands. Use `npm run start`, not `npm run dev`, for real work: the dev server has a hot-reload websocket and is only for changing the code. Open <http://localhost:3000> and fill in your name and email on `/profile` (the importer never creates the profile row: it fills the summary and location of an existing one, and only when they are empty).
7. **Import LinkedIn.** Upload the ZIP at `/import`. Positions become experiences with one bullet per description line, and skills, education, certifications and languages are added. Uploading the same ZIP again creates nothing (the second summary shows only `skipped`).
8. **Generate candidates.** `npm run gen:candidates` collects Shortcut and GitHub activity, drafts bullet candidates with Claude and writes `saved/candidates.json` (git-ignored). It prints counts and warnings only.
9. **Review.** Open `/candidates`: edit the text, skills and metric, pick the experience or project it belongs to, then Accept (a bullet is created on the profile) or Reject. Hide puts a card away for this session only.
10. **Create CV variants** at `/cv-variants` (for example Backend, Full-stack, Student). A variant is a recipe, not a finished list: its **pool** is the bullets that may be shown, its **quotas** say how many to show per role (and how many skills), and its **default** bullets are what shows when a job gives nothing to rank by, and win a tie. "Generate pool" fills the pool with the default bullets plus the bullets that carry at least 3 of the variant's skills (at most 25 per role) and sets each quota to the number of defaults; adjust them by hand afterwards and press Save. Each job then ranks the pool and shows the top bullets of each role, most relevant first. It never rewrites a bullet. See "How the CV is chosen".

11. **Create Search Profiles** at `/search-profiles` (button "Add starter profiles", then edit). Nothing is hard-coded: queries, locations, countries, job types, exclusions and the minimum score are all yours. Set the work-rights answers on at least one profile. **Put your own country (for example Italy) in the countries of the remote profile**: a remote job that names another country ("Remote - US") is rejected only when the profile lists countries and none of them matches; with an empty list it is accepted.
12. **Check the readiness checklist.** `/jobs` shows what is missing, and discovery and scoring refuse to run until it is empty: a profile, one role with at least 3 bullets, one CV variant, and one enabled search profile with both work-rights answers.
13. **Seed the company boards** (once): `npm run portals:seed`.
14. **Start the sidecar** (optional): `docker compose --profile jobspy up -d --build jobspy`. Indeed, the default site, comes only through the sidecar. Without it, step 15 still reads the company boards and the remote sources, and prints one error line starting `jobspy:` for each search it could not run; that is expected, not a failure.
15. **Discover**: `npm run jobs:discover` (or "Discover now" on `/jobs`). Read the per-profile summary and its `errors`.
16. **Score**: `npm run jobs:score` (or "Score new" on `/jobs`), then read the scoring summary (see "Reading the scoring summary").
17. **Open `/jobs`**, check the shortlist on a handful of real jobs, then run discovery again and confirm no new duplicates.
18. **Prepare your first packet.** Open `/jobs`, press "Prepare packet" on one shortlisted job (it needs `ANTHROPIC_API_KEY`, `APPLICATION_MAILBOX` from step 1 and your `ingest.config.json` from step 3), open the packet and **read everything**: the PDF shows the alias address as the email and no placeholder text, the cover letter names the right company, and every warning is empty or explained. Apply by hand on the company's site using the alias address, then press "Mark applied" on the packet.
19. **Track replies (optional).** Create a separate Gmail account just for applications (see "Mail tracking": not your everyday one). In `.env` set `IMAP_HOST`, `IMAP_PORT` (993), `IMAP_USER`, `IMAP_PASSWORD` (an app password: Gmail needs 2-Step Verification on and IMAP enabled first) and `IMAP_FOLDERS`. Then run `npm run mail:sync` once by hand. It prints one line per folder with counts (`read`, `stored`, `already known`, `matched`, `not matched`, `status changed`, `suggested`, `late replies`, `skipped`, `unrelated`) and a line for packets marked no response; a code in square brackets, or `(not finished)`, means it stopped early (a slow server, a dropped connection): run it again and it carries on from where it was. A failure prints one code, such as `imap_auth_failed` (login refused) or `imap_env_missing` (it names the variable). Then open `/inbox`.

Before the first real run, read "Caveats", "Calibrating the first real run", "First real run: packets and mail" and "Limits".

## Pages

| Page | What it does |
|---|---|
| `/profile` | CRUD for the profile, skills, experiences, projects and education; bullets can be tagged with skills |
| `/generate` | Paste a job description, get a tailored CV (Gemini) and print or save it as a PDF; unchanged by the career engine |
| `/import` | Upload a LinkedIn export ZIP; shows what was created and what was skipped |
| `/candidates` | Review the generated bullet candidates; Accept, Reject, Hide; a failed save of the decision can be retried without creating a second bullet |
| `/cv-variants` | Named CV variants: the pool of bullets, how many to show per role, the skill quota, the default bullets and the projects each one shows |
| `/search-profiles` | Create, edit and delete search profiles; "Add starter profiles" adds four examples you then edit |
| `/jobs` | Readiness checklist, "Discover now" and "Score new" buttons (the page polls the background run every 3 s), and the jobs by status with score, coverage evidence, ghost chips and liveness; Dismiss; "Prepare packet" on a shortlisted job |
| `/applications` | The packets: status, score, CV variant, applied date, warnings; set the status of several at once (not "applied": that is done on the packet) |
| `/applications/[id]` | One packet: the alias address and its copy button, the PDF, the grounded summary and cover letter, the answers to copy, the warnings, "Mark applied", "Prepare again" and "Re-render the PDF" |
| `/inbox` | The replies the mail sync found: offers and rejections first, suggested status changes to accept or dismiss, replies to packets not marked applied, interviews and assessments, mail with no packet to assign, and the latest mail; a "Sync now" button |
| `/insights` | What works: replies, interviews, offers and rejections by CV variant, search profile, source, ATS, score tier, country and job type, with the counts they come from |

## Environment variables

| Variable | Used by |
|---|---|
| `DATABASE_URL` | Prisma (defaults to the docker-compose database) |
| `ANTHROPIC_API_KEY` | candidate drafting (`gen:candidates`) **and** job scoring (`jobs:score`, "Score new") |
| `GEMINI_API_KEY` | `/generate` (tailoring, cover letters) |
| `SHORTCUT_API_TOKEN` | Shortcut collector (`gen:candidates`) |
| `GITHUB_TOKEN`, `GITHUB_TOKEN_PERSONAL` | GitHub collector; each account in `ingest.config.json` names its token variable in `tokenEnv` |
| `JOBSPY_URL` | the job-board sidecar (default `http://127.0.0.1:8099`) |
| `TAILR_ALLOWED_HOSTS` | extra host names Tailr answers to, comma separated (see "Notes / constraints"); empty by default |
| `JOBSPY_SITES` | which boards the sidecar is asked for, comma-separated from `indeed,linkedin,glassdoor`; **default `indeed`** (commented out in `.env.example`; uncomment it only when you opt in) |

## Client names (`ingest.config.json`)

Before work data is sent to a model, `sanitizeText` replaces secrets and your client names. List the names in `ingest.config.json`; `npm run gen:candidates` refuses to run without the file.

- A name matches in any case and across spaces, hyphens, underscores, dots and accents, and in camelCase: `Acme Corp` also catches `acme-corp`, `acme_corp`, `ACME_CORP`, `acmeCorp` and `AcmeCorp`, and `%20`-encoded forms in links.
- A name of 5 or more letters or digits also matches inside longer words, and the whole word is redacted (`AcmeCorporation`).
- A name of 4 letters or fewer, such as `Acme`, matches only as a word, so `acmeportal`, `feature/acmesync` or `api.acmeins.com` are not caught. Write it with a trailing `*` (`"Acme*"`) to match inside any word. Use `*` only for distinctive names of 3 or more letters: `"Kin*"` would also redact "making", `"AT&T*"` would redact "attention", and `"Chase"` already redacts "purchase". Put the `*` at the end only: a name starting with `*` is rejected.
- List other spellings of a name separately (`Muenchener` and `Münchener`).
- `"blockedClientNames": []` is accepted as a decision that you have no client names; an empty, blank or `*`-only entry is not.

## The candidate generator

`npm run gen:candidates` groups your completed Shortcut stories by epic and your merged GitHub pull requests by repository, sanitises the text, and asks Claude for one to four CV bullets per group. Then:

- The model sees only sanitised titles, bodies and counts; client names, tokens and secrets are replaced first, and the finished prompt is sanitised once more. A bullet that contains a number that is not in the input is dropped (a warning says how many), so the model cannot invent a metric.
- Nothing is written until drafting has produced something, so a failed run leaves the existing candidates file as it was. Decisions you already made (accepted or rejected) are remembered in `saved/candidates-state.json` and those candidates are not offered again.
- The run aborts, before any data is collected, when `ANTHROPIC_API_KEY` or `ingest.config.json` is missing or invalid.

## Caveats (profile slice)

- **The sanitizer is fail-closed.** A missing or invalid `ingest.config.json`, or a missing model key, aborts the run before anything is collected or sent. It is a replacement step, not a guarantee: write every client name and spelling you can think of.
- **What leaves your machine.** Every path, by destination:
  - **Anthropic, candidate drafting** (`gen:candidates`): Shortcut and GitHub titles and bodies, sanitized with `ingest.config.json` (client names and secrets are replaced) and fail-closed.
  - **Anthropic, scoring** (`jobs:score`): the posting text only, never your profile.
  - **Anthropic, packet writers** (summary, cover letter, motivation): the company, title and posting, plus **your own words**: the bullets that match the posting's requirements, the metrics you typed and the CV variant's summary. All of it goes through the same sanitizer and the same `ingest.config.json` blocklist first (client names become a placeholder, secrets are masked). **With no `ingest.config.json` the writers do not call the model**: the packet gets your variant summary, no cover letter, and the warning `ingest_config_missing`. A client name that still appears in a generated text is flagged with `blocked_name_in_output` (the text is shown, marked; when the fallback summary triggers it, the CV variant's own summary names a client, so **keep client names out of variant summaries**), and a text that copies a placeholder is dropped (`placeholder_in_output`). The CV PDF itself uses your own text, never the sanitized copy.
  - **Anthropic, mail classification** (`mail:sync`): the cleaned subject, sender and first 300 characters of a mail that names a packet by its address, and only when no phrase rule recognises it.
  - **Google Gemini, the older `/generate`**: your whole structured profile and the job description you paste, **not sanitized** (that is the original app, unchanged): consider not using it for work content.
  - **Job boards and company sites**: search queries and locations from your search profiles (JobSpy, the Greenhouse, Lever and Ashby board APIs, Remotive, RemoteOK) and a GET of a posting URL for the liveness check; no profile data.
  - **GitHub and Shortcut** (read-only API calls with your tokens) and **your IMAP server** (a read-only login).
  - The database, the LinkedIn ZIP and `saved/` stay local.
- **Your employer's name is in this repository.** Docs, tests and fixtures use a real employer name as sample data. If you share or publish the repository, search it for names you would not want in it.
- **Applications made without the alias address are not tracked.** Replies are matched by the packet's address: an application made through Indeed Apply, LinkedIn, or with an old profile email never reaches the inbox, and its packet stays "applied" until you set it by hand.
- **Single local user.** There is no authentication. Do not expose the app or the database to a network.
- **What the localhost protection covers.** Tailr refuses requests from web pages in your browser (a form or script on another site, a name made to point at 127.0.0.1) and from other devices. It depends on a patched Next.js (see "Notes / constraints") and on `npm run start`, not the dev server. It does not protect against software running as you on the same machine: such a program can read the database, `saved/` and `.env` directly.

## End-to-end check

`npx tsx --env-file=.env scripts/e2e-check.ts` runs the whole chain against a throwaway database and prints one PASS or FAIL line per step (45 steps today) (it exits non-zero on a failure). It needs `docker compose up -d` and no API key and no network. One step starts `next start` on a free port, bound to `127.0.0.1`, against the throwaway database and calls the mail sync route with and without its header, so run `npm run build` first: the script stops with a clear message if the build is missing or older than the newest file under `src` (tests excluded), because an old build would test old code. It creates a database called `tailr_e2e` on the local Postgres from `DATABASE_URL` (it refuses a non-local host), applies the migrations to it, drives the real route handlers and runners, and drops the database at the end, even when a step fails. Your own database and your `saved/` folder are never touched. The model, the job sources and the liveness check are replaced by fakes.

What it checks:

- **Profile slice:** creating the profile; importing a fixture LinkedIn ZIP and importing it again (nothing created the second time); a non-ZIP upload is refused; candidate generation with a fake model (a client name never reaches the model prompt; an invented number is dropped and counted); the candidates API; accepting a candidate with a typed metric puts the bullet on the profile with its skills; accepting it again creates nothing; rejecting creates no bullet; creating three CV variants and refusing a duplicate name.
- **Search and shortlist:** `/jobs` says not ready until a search profile has work-rights answers, and discovery refuses to run; the starter profiles are added (once), work-rights answers are set, Italy is put in the remote profile; discovery against fixture sources stores the right jobs and rejects "Remote - US"; a second discovery creates no rows and does not inflate `seenCount`; scoring with a fake model and fake liveness shortlists the strong job, caps the wrong-stack job at 2.9 or less and drops the closed job; the model's prompts never contain the profile; a second scoring run scores nothing; `/jobs` serves the shortlist with coverage evidence, and the run state is served.
- **Packets, mail and insights:** packet preparation with a fake model and the CV PDF (and its failure warning), "Mark applied" and a reply that came before it, the mail rules and effects on the real database (a repeated Message-ID applies once, a conflicting or unmatched mail is only a suggestion, a status set by hand makes a clean invitation only a suggestion), the sync with a fake mailbox (cursor, UIDVALIDITY, lock and a crashed lock), the real server on `127.0.0.1` refusing the sync route without its header, the inbox routes, and the insights on the real database with hand-counted numbers (a corrected spoof stops counting, statuses set by hand count, an invitation that came before "Mark applied" counts after you accept it), and the migrations applied on a database that already has data (the status history is backfilled from old events and old statuses).

What it cannot check, so do these yourself on the first real run:

- **Your real LinkedIn export.** The fixture is hand-made. Upload your real ZIP at `/import`; if a CSV header differs from what the parser expects (`Positions.csv`: Company Name, Title, Description, Location, Started On, Finished On; `Education.csv`: School Name, Degree Name, Start Date, End Date; `Skills.csv`: Name; `Languages.csv`: Name, Proficiency), nothing is imported for that file; report it and add a parser test for the real header.
- **The real model and your real data.** Run `npm run gen:candidates` with your keys and read the bullets: do they sound like your work, and is any client name left in them? Run scoring and calibrate as described above: the fake model answers by keyword, so the real model's `kind` and `core` labels are untested.
- **The real job sources.** The sources, the sidecar and the liveness check are fakes here. The real boards, their response formats and the sidecar's behaviour (including its LinkedIn spacing) are covered only by unit tests with recorded fixtures. Check the `errors` lines of the first real `jobs:discover`.
- **The background-run buttons.** `/api/jobs/discover` and `/api/jobs/score` start the real sources and the real model, so the check calls the runners directly and only reads the run state.
- **`/applications`, `/inbox` and `/insights` in a browser.** The pages are not covered by the automated check (their routes are); click through each once.
- **The real mailbox and the real models.** The mail source, the mail model and the packet model are fakes here; a real Gmail account (IMAP, the app password, the spam folder name) and the real model readings are only checked by the first watched run (see "First real run: packets and mail").
- **The pages in a browser.** `/import`, `/candidates`, `/cv-variants`, `/search-profiles` and `/jobs` are not covered by an automated browser test; click through each once, and check on five real jobs that the scores, coverage evidence, ghost chips and liveness look right.

## Job search and shortlist

**Search profiles** describe one kind of search: job types, locations, countries, remote mode, queries, excluded keywords and companies, a maximum of hours per week, whether a sponsorship signal is required, the work-rights answers, a salary floor and the minimum score a job needs to be shortlisted (default 3). The four starters (`italy-internship-parttime`, `italy-fulltime-sponsor`, `eu-fulltime-sponsor`, `remote-foreign`) are examples to edit, not defaults the app depends on.

**Discovery** (`npm run jobs:discover`, or "Discover now" on `/jobs`) runs every enabled profile against: the company boards (Greenhouse, Lever, Ashby) seeded by `npm run portals:seed` (`data/portals.seed.json`), Remotive and RemoteOK for remote profiles, and the JobSpy sidecar for job boards. Jobs are filtered by the profile (description present, excluded companies and keywords, a query word in the title, language, location, sponsorship, hours), de-duplicated across sources and profiles, and stored. Jobs that fail a filter are kept as `filtered_out` with the reason, so a second run does not fetch and judge them again. Running it twice creates no duplicates.

**The JobSpy sidecar** is optional and off by default. Start it with `docker compose --profile jobspy up -d --build jobspy` (it listens on `127.0.0.1:8099` only), and stop it with `docker compose --profile jobspy stop jobspy`. Without it, discovery still runs the company boards and the remote sources and reports the sidecar as an error line. The sidecar answers only a request whose `Host` is `localhost`, `127.0.0.1` or the compose service name `jobspy` (with an optional port) and returns 403 for any other, so a web page cannot make it scrape through a rebinding name. Its tests run in docker: `npm run test:sidecar` (it runs `docker build --target test -t tailr-jobspy-test services/jobspy && docker run --rm tailr-jobspy-test`).

**Scoring** (`npm run jobs:score`, or "Score new" on `/jobs`) takes the newest 40 `new` jobs. For each one it checks whether the posting is still open (a plain GET for company-board jobs; a job that is closed becomes `filtered_out` with the reason `closed`), asks Claude Haiku to list what the posting asks for, matches those requirements against your profile in code, and stores a score from 1 to 5 with the evidence. A job is shortlisted when its score reaches the profile's minimum and nothing blocks it. Each job is scored once.

## Caveats

- **LinkedIn and Glassdoor discovery are off by default.** `JOBSPY_SITES` defaults to `indeed`. Both boards can block or ban scraping and LinkedIn's terms forbid it; turning them on (`JOBSPY_SITES=indeed,linkedin`) is your decision and your risk. LinkedIn spacing is enforced in the sidecar (at least 20 s between two LinkedIn scrapes, across requests), not in Tailr. Known limits when LinkedIn is on: the 20 s gap is counted from the moment a scrape timed out, not from when the abandoned scrape really ended; a scrape that never finishes blocks LinkedIn until the sidecar restarts while `/health` stays green; the gap sleep holds the sidecar's global lock; string salary amounts are untested.
- **Before running Tailr on a cloud host, add the undici lookup filter. This is required, and it is not built yet.** The liveness check refuses non-public hosts by looking at the URL, but a hostname that resolves to a private address after that check (DNS rebinding) is not caught. On a machine that only you use, with the database and sidecar on `127.0.0.1`, the gap is low risk. On a cloud host it would let a hostile job link reach the host's internal network. The fix is a connection-level check (an undici `lookup` that rejects private, loopback and link-local addresses) applied to the liveness fetch.
- **The sanitizer is fail-closed.** `npm run gen:candidates` aborts before any data is collected when `ingest.config.json` is missing or invalid or the model key is missing.
- **Scoring is frozen.** A job's fit comes from the posting's requirements matched against your profile in code, and the model never sees the profile: it is given only the title, company and description of the posting (the e2e check asserts this). The rules in short: a requirement has a kind (skill, years, education, language, soft, other); up to 3 skill requirements are flagged core, and an uncovered core caps the score at 2.9; an "and" line earns a share of its parts (core lines are strict); common implied skills are known (for example TypeScript implies JavaScript); languages are compared with CEFR levels and only a gap of two levels or an unlisted language gates a job (an "or" line gates only when every alternative does; with no languages on the profile the requirement is not judged); a years requirement above your experience costs up to 3 points; a ghost signal (old posting, listed on 3 or more boards, very short description, no location) is free once and costs 0.5 from the second. Do not tune these by hand on one job: calibrate on a batch (next section).
- **Your language levels matter.** Fluent English is C1 and needs "Full professional proficiency" or "Native" on your LinkedIn profile; check your English and Italian levels before the first import.
- **What leaves your machine.** Postings go to Anthropic for requirement extraction. Your profile does not.

## Reading the scoring summary

`npm run jobs:score` prints one line per counter (9 lines, the script prints all of them). `/jobs` shows 8 of the 9 lines after a run: there is no `languagesMissing` line on the page, so check the script's output for it. The first column is the line the script prints, the second the name in the code. They do not change a score; they tell you whether the scoring is behaving. Counts cover the jobs scored in that run. "Per job" counters count jobs, "per requirement" counters count the lines the model listed for those jobs.

| Printed line | Code name | Counts | What a value means |
|---|---|---|---|
| `Scored: N (shortlisted: M)` | `scored`, `shortlisted` | jobs scored, and of those the ones that reached their profile's minimum score with no blocker | `shortlisted` equal to `scored` means the minimum score is too low for the batch |
| `Closed` | `closed` | jobs dropped because the posting was closed (not scored) | far above a few percent: check the closed-notice patterns against a real closed page |
| `Short descriptions (under 300 characters)` | `shortDescriptions` | per job: scored jobs with a description under 300 characters | a source that returns only snippets: those jobs are penalised and hidden together |
| `Scored with no core item` | `noCoreItems` | per job: scored jobs where the model flagged no core skill | a high share: the extraction prompt has regressed, and wrong-stack jobs are no longer capped at 2.9 |
| `Language requirements not judged (add your languages)` | `languagesMissing` | per job: scored jobs with a language requirement left unjudged because your profile lists no languages | above 0: import your LinkedIn export, whose Languages file carries them |
| `Partly covered requirements` | `partialRequirements` | per requirement: lines that earned credit strictly between 0 and 1 (a line joining several technologies where you cover some) | 0 is normal and good when the model splits one technology per line, as the prompt asks; a large share means the model groups many technologies in one line |
| `Requirements not judged` | `unjudgedRequirements` | per requirement: lines left out of the score because they could not be judged. In practice this is a language line when your profile lists no languages (a years line with no readable number would also count, but such a line is read as a skill first) | it rises together with `languagesMissing` (one counts lines, the other jobs); on its own it is not a sign of mislabelled lines |
| `Shortlisted at 4.0 or more` | `shortlistedAbove4` | per job: shortlisted jobs with a score of 4.0 or more | 0 across a real batch: the full tier is unreachable; nearly every shortlisted job: the scale is too generous |
| `Errors` | `errors` | jobs that failed to score (they stay `new` for the next run) | any: read the lines under it |

## Calibrating the first real run

The scoring rules were tested against fixture postings and a fake model, so the one thing nobody has seen is the real model's labels on your real postings. Before trusting the shortlist:

1. Run discovery, then scoring, until you have at least 20 real scored postings from your own profiles.
2. For each, open `/jobs`, read the requirement list, and compare the model's `kind` and `core` labels with what you would label by hand, and with the fixtures in `src/lib/jobs/__fixtures__/fit-postings.ts` (the postings the rules were written against). Look for: a defining technology not flagged core; many technologies grouped in one requirement; a language or degree labelled `skill`; a soft quality labelled `skill`.
3. Read the counters above over the same 20 or more postings. Do not judge from one run of five jobs.
4. If the labels are wrong in a pattern, change the extraction prompt in `src/lib/jobs/fit.ts` (the `SYSTEM_PROMPT`), then add the posting to the fixtures with the labels you expect and re-run `npx vitest run`. If the labels are right but the scores feel wrong, that is a decision about the scoring rules, which are frozen: raise it rather than editing them.

## Usage (original app)

1. **Profile page** (`/profile`): CRUD for the single-user profile, skills, experiences, projects and education. Each experience or project bullet can be tagged with related skills so the tailoring step can match them to job descriptions.
2. **Generate page** (`/generate`): paste a JD, click **Generate**. The app calls Gemini server-side, selects and rephrases relevant content, shows matched and missing keywords, and renders the CV. Use **Print / Save as PDF** to export (the browser print dialog handles PDF natively).

## Architecture

```
src/
  app/
    api/                  REST routes for each entity, /api/tailor, /api/import, /api/candidates, /api/cv-variants, /api/search-profiles, /api/jobs
    profile/ generate/    the original pages
    import/ candidates/ cv-variants/   the profile-slice pages
    search-profiles/ jobs/             the search pages
  lib/
    prisma.ts             PrismaClient singleton
    sanitize.ts           client-name and secret redaction (see "Client names")
    ingest-config.ts      ingest.config.json loader (fails closed)
    linkedin/             export parser and importer
    collect/              Shortcut and GitHub collectors
    candidates/           drafting, building, the review store and the decision logic
    jobs/                 discovery, sources, filters, scoring (fit.ts), liveness and ghost signals
    readiness.ts          the checklist that gates discovery and scoring
    llm/                  completeJson: the one Claude wrapper (parses and validates the reply)
    tailoring.ts          tailorCV(profile, jd) (Gemini, zod-validated)
    profile-snapshot.ts   pulls the profile from the DB into the shape the tailor consumes
  templates/cv-template.tsx   the fixed CV template
prisma/                   schema, migrations, seed
scripts/                  gen-candidates, jobs-discover, jobs-score, seed-portals, e2e-check
services/jobspy/          the optional job-board sidecar (python-jobspy)
```

### Where to plug in the real CV template

`src/templates/cv-template.tsx` is a placeholder single-column layout. It takes `profile` (contact fields) and `tailored: TailoredCV`. Keep the component signature if you replace it; print CSS lives in `src/app/globals.css`.

### Tailoring contract

`src/lib/tailoring.ts` exports `tailorCV(profile, jobDescription)`, which sends the structured profile and the JD to Gemini with `responseMimeType: "application/json"`, validates the reply with zod, and surfaces errors to the route handler. To swap providers, replace this one module.

## Developer checks

Before a commit, all of these pass: `npx tsc --noEmit`, `npx vitest run`, `npm run check` (biome), and `npm run check:build` (a production build, the same as `npm run build`). After a change to `prisma/schema.prisma`, run `npm run db:generate` first (and `npx prisma migrate deploy` on a database that has data). The end-to-end check `npx tsx --env-file=.env scripts/e2e-check.ts` (see "End-to-end check") needs a current `npm run build`. The build matters because Vitest does not run Next's compiler: for example, `react-dom/server` may not be imported statically anywhere a page or a route can reach it (the CV renderer loads it with Node's own `require`, see `src/lib/apply/render-cv.tsx`, and `src/lib/apply/__tests__/server-graph.test.ts` guards it).

The CV PDF renderer has two environment requirements (a packet is still made without them, with the warning "The CV PDF could not be rendered" and a line in the server log that names the kind of failure):

- **Node 22.3 or newer** (`.npmrc` sets `engine-strict=true`, so `npm install` and `npm ci` refuse an older Node). The renderer loads `react-dom/server` with `process.getBuiltinModule`, which older Node does not have.
- **Start Tailr from the repository root.** The renderer is resolved from the process working directory (the folder with `node_modules`), like the `saved/` folder. A standalone or Docker build must include `node_modules/react-dom` (or run `next start` from a full checkout), because the file tracer of a standalone build does not see it.

## Scripts

| Script | Description |
|---|---|
| `npm run dev` / `build` / `start` | Next.js dev server, production build, production server |
| `npm test` | Run vitest once |
| `npm run check` | biome check with fixes (`lint` and `format` are also there) |
| `npm run check:build` | A production build (`next build`, which type-checks too). Run it before every commit that touches `src/app` or anything a route imports: the tests do not run Next's compiler, so a build can fail while every test passes |
| `npm run db:migrate` | Apply Prisma migrations |
| `npm run db:generate` | Regenerate the Prisma client |
| `npm run db:seed` | Reset and load sample data (wipes the profile tables: not for a real database) |
| `npm run db:reset` | Drop, re-migrate, re-seed |
| `npm run gen:candidates` | Generate bullet candidates from Shortcut and GitHub |
| `npm run portals:seed` | Load the company boards from `data/portals.seed.json` (safe to repeat) |
| `npm run jobs:discover` | Run discovery for every enabled search profile and print the summary |
| `npm run jobs:score` | Score the newest new jobs and print the summary and its counters |
| `npm run mail:sync` | Read the mailbox once (read-only), record the replies and print counts. Needs `APPLICATION_MAILBOX` and the `IMAP_*` variables in `.env` (see "Mail tracking") |
| `npx tsx --env-file=.env scripts/e2e-check.ts` | The end-to-end check above |

Seeding wipes profile data, so on a non-empty database run `npx prisma db seed -- --force`.

## Applying: packets, the tracker and insights

1. **Prepare.** "Prepare packet" on `/jobs` makes, for that job only (one packet per job; preparing again opens the existing one), a CV PDF from the CV variant the search profile names, with an address of its own as the email (`you+<number>@your-domain`, from `APPLICATION_MAILBOX`), a summary, a cover letter and answers to common form questions. Everything written by the model is checked against your profile (the grounding check, see "Limits"); a problem is shown as a warning on the packet, never hidden.
2. **Read.** Open `/applications/[id]`. Read the summary, the cover letter and the answers, and check the PDF. The packet texts are read-only here: copy them, or edit them on the application site (editing inside Tailr is planned). Nothing is sent anywhere.
3. **Apply by hand** on the company's site with the packet's address, then press **Mark applied**. That records the date (once) and the job's status. The app never marks a packet applied by itself.
4. **Replies.** `npm run mail:sync` (or "Sync now" in the Inbox) reads the replies. Mail that names the packet by its address and that a phrase rule recognises as a screen, an interview invitation or an assessment moves the status forward by itself. Most ATS acknowledgements ("Thank you for applying") are sent from a no-reply address and arrive as suggestions to accept or dismiss in `/inbox`, like a rejection, an offer, anything a model read and anything unclear. Mail only moves a status forward. Only applications made with the packet's alias address are tracked: an application made through Indeed Apply, or with an old profile email, bypasses it and its replies are not linked.

## Insights

`/insights` (`GET /api/insights`) counts what happened to the packets you marked applied, and groups the counts by CV variant, search profile, source, ATS, score tier (4 or more, 3 to 4, under 3), country (read from the job's location) and job type (from the search profile). The rules:

- **Counts come with what they are counted over**: "5 of 25 (20%)". A percentage never appears alone, and a group of **fewer than 20 applications** is marked "Not enough data" and shows counts only, because a small group looks like a signal and is not.
- **Replied** is a packet with a reply by its address (an automatic acknowledgement does not count; a reply you assigned to a packet by hand does). **Interviews** (a screen, an interview invitation or an assessment, and an interview you recorded yourself), **offers** and **rejections** count what mail changed, what you accepted in the inbox and what you set yourself; a status you correct stops counting: moving a packet below a status (yours or a mail's) takes that status back, an offer and a rejection replace each other, and a move to a status that is not below (an interview, then a rejection) takes nothing back, so an interview that ended in a rejection still counts as an interview. The rows the migration made from old data can be reverted like any other; only a correction made before the history existed cannot be reverted automatically (nothing recorded it), so a status that was already wrong then stays counted. A pending or dismissed suggestion, and a reply stored as "late", are not counted. "Interviews" counts invitations and assessments, not interviews held. Job type comes from the search profile.
- **Recent applications**: an application from the last 14 days has had little time to get a reply, so it pulls the reply numbers down. The page says so.
- **no_response** is set by the 30-day rule (an applied packet with no reply after 30 days) or by you. "Replied" comes from the reply, "no_response" from the status: a packet that went no_response without a reply still counts as not replied, and one the 30-day rule moved that had a reply counts as replied. When YOU set no_response, the statuses above "applied" are taken back and the first reply is cleared when it came only from them, so an owner no_response can clear a reply (you are saying nobody answered).
- **At most 5,000 packets** are counted; a database with more shows the newest.
- **Days to the first reply** are measured from the day you marked the packet applied to the earliest reply after it (a reply that arrived before you pressed "Mark applied" counts as a reply but is not measured, or it would say 0 days). It is a median, shown with how many replies it is over.
- A packet never marked applied is not counted anywhere; an empty database shows an empty state, not zeros dressed up as results.

## First real run: packets and mail

A checklist for the first time, with real data (nothing here needs a second person):

1. In `/jobs`, press **Prepare packet** on one job you would really apply to. Open `/applications/[id]`.
2. **Read every packet.** The PDF has the alias as its email and no placeholder text ("[Company]", "Lorem"); the cover letter names the right company and role; the summary and answers say nothing you would not say; the warnings are empty or you understand each one. The grounding check only catches what it can see (see "Limits"): you are the check.
3. Apply by hand using the packet's alias address, then **Mark applied**.
4. Set up the mailbox (a separate account, see "Mail tracking"), run `npm run mail:sync` once and read its output line by line. Send yourself two test mails to the alias from another account, "Thank you for applying" and "We would like to schedule an interview", and run it again.
5. Open `/inbox`: the packet should show as acknowledged and then interview, nothing is duplicated when you sync again, and an unrelated mail is not listed. Open `/insights`: the packet appears in each group with a "Not enough data" badge.
6. Only then use it for real applications, and keep reading every packet.

## Limits

- **The grounding check is a filter, not a guarantee.** It compares the numbers, skills, technologies, degrees, titles and years in a generated summary or cover letter with your profile and flags what it cannot find. It cannot know whether a sentence is a good one or subtly misleading, so **you read every packet before applying**.
- **The rules for mail are heuristics.** Phrases and headers recognise most acknowledgements, invitations, assessments and rejections, and anything uncertain is a suggestion, but real mail is varied: some replies will be missed (they stay in the inbox as "other" or are read by the model as a suggestion) and some will be misread. That is why a rejection or an offer is never applied by itself.
- **The first mail sync only reads the newest messages** (the newest 25, up to the newest 100, of each folder); older replies are not backfilled. Mail from before you set up the separate mailbox is not there.
- **The Inbox lists the newest 300 events**; older ones are still stored but not shown.
- **Insights need data.** A group of fewer than 20 applications is marked "not enough data" and shows counts only. Days to first reply need a reply after "Mark applied".
- **Single user, local only.** No login, listens on `127.0.0.1` only; see "Notes / constraints".

## Mail tracking

Each packet has its own address (`you+<number>@your-domain`), so a reply names the application it belongs to. The number is the packet's own, counted up from 1 and never given out twice (`saad.jobs+1@gmail.com`, `saad.jobs+2@gmail.com`); a packet made before this keeps its longer address, and replies to it are still matched. `npm run mail:sync` reads the mailbox those mails arrive in, stores a short record of each reply (sender, subject and the first 300 characters, never the full message and never attachments) and moves the application's status only when the evidence is good: the mail names the packet by its address, a phrase rule recognises what it is, and it is not an automatic reply or a mail that also says the opposite. A rejection, an offer, a model's reading and anything uncertain is only shown as a suggestion in the Inbox, for you to accept or dismiss.

**Use a dedicated mailbox: a separate account for applications** (a new Gmail account such as `saad.jobs@gmail.com`; the packet addresses are then `saad.jobs+<number>@gmail.com`). A Gmail filter or label on your everyday account does not work with this design: `IMAP_FOLDERS` accepts INBOX and a spam folder only, a label folder is refused, and "Show in IMAP" is a setting of the whole account, not of one client. Gmail also needs **2-Step Verification** turned on and **IMAP enabled** (Settings, Forwarding and POP/IMAP) before it gives you an **app password**; an ordinary password gives `imap_auth_failed`.

What is read, what reaches the model, what is stored:

- **Read:** Tailr reads every message in the folders it is allowed to open (INBOX and one spam folder). On a separate account that is only application mail.
- **Kept:** a message is kept only if it names one of your packets by its address (`you+<number>@...`), or it names a packet's company AND a phrase rule says it is job mail (an invitation, an assessment, an offer, an acknowledgement, a plain "we are not moving forward"), or it matched nothing but a phrase rule says it is an invitation, assessment, offer or a plain rejection. The soft words ("chat with", "quick call", "assessment", "calendly") and the weak ones ("unfortunately", "sadly") are never enough on their own, and bulk mail (`List-Unsubscribe`, `Precedence: bulk`) or an automatic reply that did not name a packet by its address is dropped: not stored. A kept mail is stored as its sender, subject and the first 300 characters, never the whole message and never an attachment.
- **The model:** only a message that matched a packet by its address, and that no phrase rule recognises, is sent to the model (Claude Haiku), and then only its sender, subject and first 300 characters, as quoted data. A company name alone never sends anything to the model: when it matches, the phrase rules decide, or the mail is dropped. Mail that matched nothing is never sent to the model.

Set these in `.env` (the app password is a secret: use an app-specific password, not your account password):

| Variable | Meaning |
|---|---|
| `APPLICATION_MAILBOX` | The address packets use, such as `you@your-domain` (the alias is `you+<number>@your-domain`) |
| `IMAP_HOST`, `IMAP_PORT` | The IMAP server and its TLS port (default `993`) |
| `IMAP_USER`, `IMAP_PASSWORD` | The login. Read only from the environment; never logged, stored or sent to a page |
| `IMAP_FOLDERS` | `INBOX` and one spam folder, for example `INBOX,[Gmail]/Spam` |

**Folders.** The names that are accepted are `INBOX`, and one of `Spam`, `Junk`, `Junk Email`, `Junk E-mail` or `Bulk`, with or without the prefix `[Gmail]/` or `[Google Mail]/` (so `[Gmail]/Spam` works). Any other name is refused with `imap_folder_not_allowed`, including a localised one such as `[Gmail]/Posta indesiderata` or `Courrier indésirable`: change the language of the Gmail account or leave the spam folder out (`IMAP_FOLDERS=INBOX`). If a folder is hidden from IMAP (Gmail: Settings, Labels, "Show in IMAP") it is reported as `imap_folder_unavailable` and the other folder still runs.

What it will and will not do:

- **Read-only.** It opens the folders read-only and fetches with `BODY.PEEK`, so nothing is marked as read, and it never sets a flag, moves, copies, deletes or sends anything.
- **TLS, verified.** The connection uses TLS (1.2 or later) from the first byte, and the server certificate and host name are checked: Tailr passes `rejectUnauthorized: true` to the client itself, so `NODE_TLS_REJECT_UNAUTHORIZED=0` in your environment does not switch the check off for this connection. A certificate that is not accepted (self-signed, expired, wrong host name) is reported as `imap_tls_failed`. A server that only offers STARTTLS (port 143) is not supported: use the TLS port, usually 993.
- **Bounded.** The first read of a folder starts with the newest 25 messages, newest first, and, if that went quickly, goes on to the newest 100 (mail older than those is not read: there is no backfill); after that it reads upward from where it stopped, oldest unread first, at most 100 per folder per run. A message over 1 MB is read as far as the first 1 MB (headers and the leading text; attachments are never read or kept) and marked truncated, so an offer letter with a PDF is not lost. A message the server cannot give is skipped with `message_fetch_failed` and the read goes on (three refused in a row end the read; stopped on the same message twice, the second stop skips that message and goes on, in the same run); a message that stalls is tried once more and then skipped as `message_timeout`, and a connection that drops on the first message of a read is reopened once before that message is skipped, so one bad message never blocks a folder for more than a run. If the time runs out or the connection drops, what was read is kept and the next run carries on from the last message dealt with. There are timeouts on the connection, on each message and on the whole run (a first run over many messages can end with `(not finished)` and `sync_deadline`: run it again). Only one sync runs at a time (a lock in the database, renewed while it runs, so the command and the route exclude each other). A cursor per folder makes later runs incremental; if the server changes the folder's `UIDVALIDITY` the folder is read again from the newest messages (messages already stored are recognised by their Message-ID and ignored).
- **Acknowledgements.** Most ATS acknowledgements ("Thank you for applying") are sent as automatic mail, so each one shows in the Inbox as a suggestion ("acknowledged") for you to accept or dismiss; a waiting acknowledgement does not stop a packet from becoming "no response".
- **A run that did not finish.** A sync that stopped early (a slow server, a dropped connection, the time limit) prints `(not finished)` and a code in square brackets and still exits with code 0: read the output, and run it again, it carries on.
- **Automatic mail.** An out-of-office or other automatic reply, and bulk mail (`Auto-Submitted`, `Precedence: bulk`, `List-Unsubscribe` and a subject starting "Automatic reply", "Out of office", "Abwesenheit", "Risposta automatica"), never changes a status by itself.
- **Errors are codes.** A failure prints a code and a fixed message such as `Set IMAP_PASSWORD in .env`; it never prints what the server said, because that can contain your user name.
- **The Inbox page** (`/inbox`) lists replies: offers and rejections first, then suggested status changes (Accept or Dismiss: a suggestion is only offered while its status is still ahead of the packet's), replies to packets you have not marked applied ("Mark applied?"), interviews, assessments and screens, mail with no packet (pick one and Assign), and the latest mail. A rejection or an offer is never applied by itself: it waits there for you. Mail text is shown as plain text only (never as links or markup). A class that a model guessed, not a phrase rule, is worded "Possibly". The page never sends mail.
- **The route.** `POST /api/mail/sync` does the same and returns counts only. The Inbox page's "Sync now" button calls it. It needs the header `x-tailr-action: sync` (a web page on another site cannot add a custom header without a preflight that the route does not answer), and a request with a foreign `Origin` is refused; the real protection against other machines is that Tailr listens on `127.0.0.1` only (next section). There is no scheduler: run it by hand.


## How the CV is chosen

The CV of a packet is built from the variant, with no model involved in choosing the lines (the summary is the only text a model writes):

- **Bullets.** Each role shows the top *quota* bullets of the variant's pool, ranked by the posting: the bullet the scorer cited for a requirement counts most (3 for a must-have, 1 otherwise), then a skill the bullet carries that a requirement names (1 or 0.5), then the share of a requirement's words the bullet uses. A tie goes to a default bullet, then to the stored order, so a posting that touches nothing shows your defaults. Up to 3 bullets the scorer cited from outside the pool may join, from a role the variant shows. A role with a quota of 0 is left out.
- **Skills.** The whole profile is ranked: skills the posting names first (a must-have before a nice-to-have), then the variant's order. The top *skill quota* (14 unless you change it) are shown.
- **Projects.** The variant's listed projects, exactly as they are.
- **No requirements** (nothing to rank by): the default bullets, capped by the quotas.
- **One-page profiles** (internship, part-time, student jobs): if the CV runs past one page, the quotas are lowered a bullet at a time (never below 2 per role) and the skills are cut, and the projects are left alone. If it still does not fit, the CV is two clean pages.
- A variant that has no pool (as before) shows its default bullets, ranked.

## Notes / constraints

- Single local user, no auth. **Tailr listens on `127.0.0.1` only**: `npm run dev` and `npm run start` pass `-H 127.0.0.1` to Next (whose default is every network interface). Without that, anyone on the same Wi-Fi (a café, a university) could open your profile, packets and CVs and read your mailbox through the sync route. Do not change it. If you ever run Tailr on another host or in a container that publishes the port, you must first add authentication in front of every page and API route (and TLS if it crosses a network): Host, Origin and proxy headers cannot prove where a caller is. The database and the sidecar are bound to `127.0.0.1` too.
- **Web pages cannot talk to Tailr.** A page you visit can send requests to `localhost`: a form or a script could change your profile or mark a packet applied, and a page on a name that is made to point at `127.0.0.1` (DNS rebinding) could read your profile, packets and mail snippets. A middleware (`src/middleware.ts`, rules in `src/lib/request-guard.ts`) therefore refuses, for every page and route: a `Host` that is not `localhost`, `127.0.0.1` or `[::1]` (with or without a port); and, for POST, PUT, PATCH and DELETE, a request whose `Origin` is not the page's own host, whose `Origin` is `null`, or whose `Sec-Fetch-Site` is `cross-site` or `same-site` (a page on another local port is refused too). A request with neither header (curl, `npm run mail:sync`, the end-to-end check) is allowed: a web page cannot send one without them. The answer is a fixed JSON 403 answer (`{"error": "forbidden_host"}` or `forbidden_origin`), with no data. To open Tailr under another name (a reverse proxy or a `/etc/hosts` entry), list it in `TAILR_ALLOWED_HOSTS` (comma separated host names, no ports) and restart. The `x-tailr-action` header on the sync and inbox actions stays as a second layer. Every API route also runs the same check itself (`guardRequest`, called first in each handler; a test fails when a route does not), because a middleware can be skipped: Next.js before 15.2.3 skipped it for a request carrying an `x-middleware-subrequest` header (CVE-2025-29927), which is why `next` is pinned to a patched version (`15.5.31`) and kept up to date. The development server (`npm run dev`) has a hot-reload websocket; `allowedDevOrigins` in `next.config.ts` limits it (and the other `/_next` dev resources) to pages on `localhost`, `127.0.0.1` and `[::1]`, so a page on another site or a rebinding name does not open it. It is for development only, so use `npm run start` (after `npm run build`) for real use. A missing, empty or duplicated `Host` header is refused too.
- API keys are read on the server only; the client never sees them.
- Packet PDFs are rendered by headless Chromium (Puppeteer) on this machine; the older `/generate` export uses the browser print dialog. If Chromium is missing, the packet is still made with the warning "The CV PDF could not be rendered" and a "Render the PDF again" button on the packet (run `npx puppeteer browsers install chrome`, then press it).
