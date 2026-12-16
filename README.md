# Tailr

A single-user career tool. It keeps a structured profile (skills, experience, projects, education), tailors a CV to a pasted job description, and (the career engine) turns your work history and a LinkedIn export into a reviewed profile, then finds and scores jobs against it.

What is built:

- **Profile and CV** (the original app): `/profile`, `/generate`.
- **Profile slice**: LinkedIn import (`/import`), a candidate-bullet generator fed by Shortcut and GitHub (`npm run gen:candidates`) with a review page (`/candidates`), and named CV variants (`/cv-variants`).
- **Search and shortlist**: search profiles, job discovery, scoring and the shortlist page. (Documented below under "Job search and shortlist".)

Not built yet: the apply engine and email tracking.

## Stack

- Next.js 15 (App Router) + TypeScript + Tailwind CSS
- PostgreSQL via Prisma
- Google Gemini SDK (`gemini-2.5-flash`): CV tailoring and cover letters (`/generate`)
- Anthropic SDK: candidate drafting (Sonnet) and, later, job scoring (Haiku)
- vitest, biome

## First run

Do these in order. Nothing here is hard-coded to one person: your names, clients and answers live in `.env`, `ingest.config.json` and the app.

1. **Install and configure.** `npm install`, then `cp .env.example .env` and set at least `ANTHROPIC_API_KEY` (candidate drafting). `GEMINI_API_KEY` is only needed for `/generate`. `SHORTCUT_API_TOKEN` and `GITHUB_TOKEN` (and `GITHUB_TOKEN_PERSONAL` for a second account) feed the candidate generator: without `SHORTCUT_API_TOKEN` Shortcut is skipped, and a GitHub account without its token reads only public data (both are reported as warnings). `DATABASE_URL` already points at the docker-compose database. Keys are read on the server only.
2. **Get your LinkedIn data export.** LinkedIn, Settings, Data privacy, "Get a copy of your data": ask for the full archive (or at least Positions, Education, Skills, Certifications and Languages) and download the ZIP. There is no folder to put it in: you upload the ZIP in the app at `/import` (step 7). Check the language levels on your LinkedIn profile first: the scorer compares them with what a posting asks for ("fluent" is C1, which needs "Full professional proficiency" or "Native"), so an understated level makes strong jobs look weaker.
3. **Write `ingest.config.json`.** `cp ingest.config.example.json ingest.config.json` (the copy is git-ignored) and list your client names, your current company and your GitHub accounts. See "Client names" below: hyphen, underscore and camelCase forms are matched for you, and a name of 4 letters or fewer needs a trailing `*` (`"Acme*"`). The generator refuses to run without this file.
4. **Start the database.** `docker compose up -d` starts Postgres on `127.0.0.1:55432` only (the password is `tailr`, so it is never exposed to the network). The job-board scraper is a separate opt-in service and is not started here.
5. **Migrate.** `npm run db:migrate`. Do not run `npm run db:seed` on a real database: it wipes the profile tables and loads sample data.
6. **Start the app.** `npm run dev`, open <http://localhost:3000> and fill in your name and email on `/profile` (the importer never creates the profile row: it fills the summary and location of an existing one, and only when they are empty).
7. **Import LinkedIn.** Upload the ZIP at `/import`. Positions become experiences with one bullet per description line, and skills, education, certifications and languages are added. Uploading the same ZIP again creates nothing (the second summary shows only `skipped`).
8. **Generate candidates.** `npm run gen:candidates` collects Shortcut and GitHub activity, drafts bullet candidates with Claude and writes `saved/candidates.json` (git-ignored). It prints counts and warnings only.
9. **Review.** Open `/candidates`: edit the text, skills and metric, pick the experience or project it belongs to, then Accept (a bullet is created on the profile) or Reject. Hide puts a card away for this session only.
10. **Create CV variants** at `/cv-variants` (for example Backend, Full-stack, Student).

The first run continues with search profiles, discovery and scoring (see "Job search and shortlist").

## Pages

| Page | What it does |
|---|---|
| `/profile` | CRUD for the profile, skills, experiences, projects and education; bullets can be tagged with skills |
| `/generate` | Paste a job description, get a tailored CV (Gemini) and print or save it as a PDF; unchanged by the career engine |
| `/import` | Upload a LinkedIn export ZIP; shows what was created and what was skipped |
| `/candidates` | Review the generated bullet candidates; Accept, Reject, Hide; a failed save of the decision can be retried without creating a second bullet |
| `/cv-variants` | Named CV variants (which skills and bullets each one shows) |

## Environment variables

| Variable | Used by |
|---|---|
| `DATABASE_URL` | Prisma (defaults to the docker-compose database) |
| `ANTHROPIC_API_KEY` | candidate drafting (`gen:candidates`) |
| `GEMINI_API_KEY` | `/generate` (tailoring, cover letters) |
| `SHORTCUT_API_TOKEN` | Shortcut collector (`gen:candidates`) |
| `GITHUB_TOKEN`, `GITHUB_TOKEN_PERSONAL` | GitHub collector; each account in `ingest.config.json` names its token variable in `tokenEnv` |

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
- **What leaves your machine.** Sanitised Shortcut and GitHub text goes to Anthropic for drafting. `/generate` sends your whole structured profile and the job description to Google Gemini (that is the original app and is unchanged). The database, the LinkedIn ZIP and `saved/` stay local.
- **Single local user.** There is no authentication. Do not expose the app or the database to a network.

## End-to-end check

`npx tsx --env-file=.env scripts/e2e-check.ts` runs the profile slice against a throwaway database and prints one PASS or FAIL line per step (it exits non-zero on a failure). It needs `docker compose up -d` and no API key and no network. It creates a database called `tailr_e2e` on the local Postgres, applies the migrations to it, drives the real route handlers, and drops the database at the end; your own database and your `saved/` folder are never touched.

What it checks: creating the profile; importing a fixture LinkedIn ZIP and importing it again (nothing created the second time); a non-ZIP upload is refused; candidate generation with a fake model (a client name never reaches the model prompt; an invented number is dropped and counted); the candidates API; accepting a candidate with a typed metric puts the bullet on the profile with its skills; accepting it again creates nothing; rejecting creates no bullet; creating three CV variants and refusing a duplicate name.

What it cannot check, so do these yourself on the first real run:

- **Your real LinkedIn export.** The fixture is hand-made. Upload your real ZIP at `/import`; if a CSV header differs from what the parser expects (`Positions.csv`: Company Name, Title, Description, Location, Started On, Finished On; `Education.csv`: School Name, Degree Name, Start Date, End Date; `Skills.csv`: Name; `Languages.csv`: Name, Proficiency), nothing is imported for that file; report it and add a parser test for the real header.
- **The real model and your real data.** Run `npm run gen:candidates` with your keys and read the bullets: do they sound like your work, and is any client name left in them?
- **The pages in a browser.** `/import`, `/candidates` and `/cv-variants` are not covered by an automated browser test; click through them once.

## Usage (original app)

1. **Profile page** (`/profile`): CRUD for the single-user profile, skills, experiences, projects and education. Each experience or project bullet can be tagged with related skills so the tailoring step can match them to job descriptions.
2. **Generate page** (`/generate`): paste a JD, click **Generate**. The app calls Gemini server-side, selects and rephrases relevant content, shows matched and missing keywords, and renders the CV. Use **Print / Save as PDF** to export (the browser print dialog handles PDF natively).

## Architecture

```
src/
  app/
    api/                  REST routes for each entity, /api/tailor, /api/import, /api/candidates, /api/cv-variants
    profile/ generate/    the original pages
    import/ candidates/ cv-variants/   the profile-slice pages
  lib/
    prisma.ts             PrismaClient singleton
    sanitize.ts           client-name and secret redaction (see "Client names")
    ingest-config.ts      ingest.config.json loader (fails closed)
    linkedin/             export parser and importer
    collect/              Shortcut and GitHub collectors
    candidates/           drafting, building, the review store and the decision logic
    llm/                  completeJson: the one Claude wrapper (parses and validates the reply)
    tailoring.ts          tailorCV(profile, jd) (Gemini, zod-validated)
    profile-snapshot.ts   pulls the profile from the DB into the shape the tailor consumes
  templates/cv-template.tsx   the fixed CV template
prisma/                   schema, migrations, seed
scripts/                  gen-candidates.ts, e2e-check.ts (and the job scripts, see below)
```

### Where to plug in the real CV template

`src/templates/cv-template.tsx` is a placeholder single-column layout. It takes `profile` (contact fields) and `tailored: TailoredCV`. Keep the component signature if you replace it; print CSS lives in `src/app/globals.css`.

### Tailoring contract

`src/lib/tailoring.ts` exports `tailorCV(profile, jobDescription)`, which sends the structured profile and the JD to Gemini with `responseMimeType: "application/json"`, validates the reply with zod, and surfaces errors to the route handler. To swap providers, replace this one module.

## Scripts

| Script | Description |
|---|---|
| `npm run dev` / `build` / `start` | Next.js dev server, production build, production server |
| `npm test` | Run vitest once |
| `npm run check` | biome check with fixes (`lint` and `format` are also there) |
| `npm run db:migrate` | Apply Prisma migrations |
| `npm run db:generate` | Regenerate the Prisma client |
| `npm run db:seed` | Reset and load sample data (wipes the profile tables: not for a real database) |
| `npm run db:reset` | Drop, re-migrate, re-seed |
| `npm run gen:candidates` | Generate bullet candidates from Shortcut and GitHub |
| `npx tsx --env-file=.env scripts/e2e-check.ts` | The end-to-end check above |

Seeding wipes profile data, so on a non-empty database run `npx prisma db seed -- --force`.

## Notes / constraints

- Single local user, no auth.
- API keys are read on the server only; the client never sees them.
- PDF export uses the browser print dialog.
