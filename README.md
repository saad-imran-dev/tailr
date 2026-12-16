# Tailr

AI-tailored CV generator. Maintain a structured profile (skills, experience, projects, education); paste a job description; get a downloadable, job-specific CV rendered into a fixed template.

## Stack

- Next.js 15 (App Router) + TypeScript + Tailwind CSS
- PostgreSQL via Prisma
- Google Gemini SDK (`gemini-2.5-flash`) — server-side only

## Setup

```bash
# 1. Install dependencies
npm install

# 2. Configure environment
cp .env.example .env
# Edit .env and set GEMINI_API_KEY. DATABASE_URL defaults to the docker-compose Postgres.

# 3. Start Postgres
docker compose up -d

# 4. Run migrations and seed sample data
npm run db:migrate
npm run db:seed

# 5. Run the app
npm run dev
```

Open <http://localhost:3000>. The `/` route redirects to `/profile`.

## Usage

1. **Profile page** (`/profile`) — CRUD for the single-user profile, skills, experiences, projects, and education. Each experience/project bullet can be tagged with related skills so the tailoring step can match them to job descriptions.
2. **Generate page** (`/generate`) — Paste a JD, click **Generate**. The app calls Gemini server-side, selects/rephrases relevant content, shows matched vs. missing keywords, and renders the CV. Use **Print / Save as PDF** to export (the browser print dialog handles PDF natively).

## Architecture

```
src/
  app/
    api/                  REST routes for each entity + /api/tailor
    profile/              CRUD UI (client component, plain fetch)
    generate/             JD input + preview + print
  lib/
    prisma.ts             PrismaClient singleton
    prompts.ts            System + user prompt templates (edit here to tweak tailoring)
    tailoring.ts          tailorCV(profile, jd) → TailoredCV  (Gemini call, zod-validated)
    profile-snapshot.ts   Pulls full profile from DB into the shape the tailor consumes
    types.ts              Shared TS types
  templates/
    cv-template.tsx       The fixed CV template — swap this file for your real template later
prisma/
  schema.prisma           Models: Profile, Skill, Experience(+Bullet M2M Skill), Project(+Bullet M2M Skill), Education
  migrations/             Version-controlled SQL migrations
  seed.ts                 Sample data
```

### Where to plug in the real CV template

`src/templates/cv-template.tsx` is a placeholder single-column layout. It takes:

- `profile` — contact/header fields
- `tailored: TailoredCV` — selected summary, skills, experiences, projects, education

To replace it, edit (or rewrite) that file. Keep the component signature so the generate page can pass the same data. Print CSS lives in `src/app/globals.css` (`@media print` block, `.no-print`, `.print-area`).

### Tailoring contract

`src/lib/tailoring.ts` exports a single `tailorCV(profile, jobDescription)` function that returns:

```ts
{
  selectedSummary, selectedSkills,
  selectedExperiences, selectedProjects, selectedEducation,
  matchedKeywords, missingKeywords
}
```

The implementation:

- Sends the full structured profile as JSON + the JD to Gemini with `responseMimeType: "application/json"` for guaranteed JSON output
- Parses and validates the response with zod
- Surfaces errors (API failure, malformed JSON, schema mismatch) up to the route handler, which returns a 500 with a clear message and logs server-side

To swap providers or change the strategy, replace this one module — nothing else needs to change.

## Scripts

| Script | Description |
|---|---|
| `npm run dev` | Run Next.js dev server |
| `npm run build` | Build for production |
| `npm run start` | Start production server |
| `npm run db:migrate` | Apply Prisma migrations |
| `npm run db:generate` | Regenerate Prisma client |
| `npm run db:seed` | Reset + seed sample data |
| `npm run db:reset` | Drop, re-migrate, re-seed |

Seeding wipes profile data, so on a non-empty database run `npx prisma db seed -- --force`.

## Client names (`ingest.config.json`)

Before work data is sent to a model, `sanitizeText` replaces secrets and your client names. List the names in `ingest.config.json` (copy `ingest.config.example.json`, which is git-ignored once copied); `npm run gen:candidates` refuses to run without the file.

- A name matches in any case and across spaces, hyphens, underscores, dots and accents: `Acme Corp` also catches `acme-corp`, `ACME_CORP` and `AcmeCorp`, and `%20`-encoded forms in links.
- A name of 5 or more letters or digits also matches inside longer words, and the whole word is redacted (`AcmeCorporation`).
- A shorter name such as `Acme` matches only as a word, so `acmeportal`, `feature/acmesync` or `api.acmeins.com` are not caught. Write it with a trailing `*` (`"Acme*"`) to match inside any word. Use `*` only for distinctive names of 3 or more letters: `"Kin*"` would also redact "making", `"AT&T*"` would redact "attention", and `"Chase"` already redacts "purchase". Put the `*` at the end only: a name starting with `*` is rejected.
- List other spellings of a name separately (`Muenchener` and `Münchener`).
- `"blockedClientNames": []` is accepted as a decision that you have no client names; an empty, blank or `*`-only entry is not.

## Notes / constraints

- Single local user — no auth in this iteration.
- `GEMINI_API_KEY` is only read server-side (route handlers / server modules). The client never sees it.
- PDF export uses the browser print dialog — simplest path and works well with the print CSS.
