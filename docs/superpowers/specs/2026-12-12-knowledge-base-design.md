> **SUPERSEDED** on 2026-12-16 by `docs/superpowers/specs/2026-12-16-career-engine-design.md`. Kept for history only.

# Tailr → Evidence-Backed Career Knowledge Base

## Context
Saad wants one detailed, trustworthy record of his career. It is built from evidence (GitHub activity on both accounts, plus his LinkedIn history), not from memory, and it produces a CV tailored to any job description. The CVs and profile must also be usable by AI job-hunting and auto-apply tools. `tailr/` already does the tailoring part: Next.js 15, Prisma/Postgres, Gemini, a structured profile, and generating a CV from a job description. Today, though, the profile is typed in by hand, there is no LinkedIn import, the GitHub import only pulls repo names, nothing records where a fact came from, the AI's output is never checked against the source, and there is no interface for other programs.

## Approaches considered
| Option | Trade-off | Verdict |
|---|---|---|
| A. Commercial tool only (Simplify, Jobright, JobCopilot) | Little work, but it only knows one uploaded resume, so no GitHub evidence. Tailoring is often paid-only. | Rejected |
| B. Open-source auto-apply agent only (ApplyPilot, AIHawk forks) | Free and changeable, but immature, breaks LinkedIn's terms, and still needs a good profile file | Rejected as the core |
| C. Build everything from scratch, including discovery and submission | Full control, but months of work and constant upkeep as hiring systems change | Rejected |
| **D. Tailr is the knowledge base; existing tools handle discovery and submission** | Builds only what is unique (Saad's evidence), reuses about 70% of Tailr, and keeps submission risk outside the system | **Chosen by Saad** |

## Decisions made by Saad
- Approach D.
- **Local first:** runs on his Mac with the existing docker-compose Postgres. No deployment and no auth in v1.
- **Review queue:** bullets drafted by the AI are created as `pending` and are used only after Saad approves them.
- **Ingestion drafting uses the Claude API** (`claude-sonnet-5-5`, new `ANTHROPIC_API_KEY`), because API data is not used for training. Gemini stays for tailoring and the cover letter. Drafting goes through a thin `src/lib/llm/` wrapper so the provider can be swapped later.
- **The current DB is disposable sample data.** The first import builds a fresh database: no matching against existing rows and no `techUsed` backfill, so the migration can be destructive and is reset with `prisma migrate reset`.
- Sources are GitHub `muhammad-saad-imran` (work, including the `ApertureInsurance` org) and `saad-imran-dev` (personal), plus LinkedIn. **The portfolio site `saad-imran-dev.github.io` is excluded** because it is out of date.

## Goals
1. GitHub ingestion turns Saad's commits and PRs into achievement bullets, each tagged with skills and linked to its evidence.
2. LinkedIn ingestion parses the "Download your data" ZIP into experiences, education, skills, certifications and languages.
3. Provenance and merging: every item records its source and when it was last synced. Re-running an import updates items and never duplicates them.
4. The tailored CV uses approved items only, each output bullet carries the ID of its source, and a check flags any invented claims.
5. External tools can read the profile through a JSON Resume export (full and tailored) and a local MCP server.

## Non-goals (v1)
- Job discovery and automatic submission, which stay with existing tools.
- Multi-user support, hosting, auth.
- Embeddings or a vector DB. Simple skill and keyword pre-filtering is enough at this size.

## Anti-goals (failures even if it "works")
- A CV containing a claim with no backing source.
- Proprietary code, secrets or client/customer names from Aperture repos stored in the knowledge base or sent anywhere other than the summarizing LLM call. Only Saad's own commit and PR metadata and messages are sent, never file contents.
- Any operation that wipes real data. The seed script currently runs `deleteMany` on every table.

## Design

### Data model changes (`prisma/schema.prisma`)
- `ExperienceBullet` and `ProjectBullet` gain:
  - `status` (`pending|approved|rejected`, default `approved` for items entered by hand)
  - `origin` (`manual|github|linkedin`)
  - `metric?` (measured impact)
  - a relation to `Evidence[]`
- New `Evidence` table: `type` (pr|commit|repo|linkedin_row), `url`, `repo`, `title`, `occurredAt`, `externalId` (unique). It holds metadata only, never code.
- New `SourceSync` table: `source`, `account`, `lastSyncedAt`, `cursor`, used for incremental re-imports.
- `Experience`, `Education`, `Skill` and `Project` gain `origin` and `externalId?` (unique where present), so re-imports can merge.
- `Project.techUsed` (a string) is replaced by a many-to-many relation to `Skill`. No data migration is needed because the DB is disposable.
- New tables `Certification` (name, issuer, date, url) and `Language` (name, proficiency).
- New single-row `Preferences` table: target roles, locations, remote, work authorization/visa, notice period, salary range. Auto-apply tools need these answers.
- `Skill.proficiency` gets a defined scale of 1–5. Skill categories become a fixed enum.

### GitHub ingestion (`src/lib/ingest/github/*`, replacing the thin `src/lib/github.ts`)
- **Config:** a list of `{login, token}`. The `muhammad-saad-imran` token covers the org repos and public repos. A second token for `saad-imran-dev` is optional and only needed for its private repos.
- **Collection:** for each repo where Saad authored commits or PRs, and skipping forks:
  - PR title, body and merged date, plus labels
  - commit messages and diffstat (files and lines changed, file extensions → languages)
  - the repo's languages and README summary
  - Personal repos are read in full. Org repos are limited to Saad's own PRs and commits.
- **Grouping:** collected activity is grouped by repo and by quarter.
- **Matching:** groups are attached to the Experience whose date range covers them. Org repos go to the current Aperture role. Personal repos become Projects.
- **Drafting:** Claude drafts 2–5 achievement bullets per group, using the STAR/impact style, a skill tag list, and links to the `Evidence` IDs behind each bullet. Everything is created as `pending`.
- **Sanitizing:** before anything is saved, a step strips secrets and checks against a configurable list of client names to block.
- **Incremental runs:** `SourceSync.cursor` holds the last processed date, so re-runs only fetch new activity.

### LinkedIn ingestion (`src/lib/ingest/linkedin/*`)
- Saad uploads the export ZIP on a new Import page.
- The parser reads `Positions.csv`, `Education.csv`, `Skills.csv`, `Certifications.csv`, `Languages.csv` and `Profile.csv`.
- Rows are upserted by `externalId`, which is a hash of company+title+start (or the equivalent for other row types). Position descriptions become `pending` bullets.

### Review queue (UI)
- A new `/review` page lists pending bullets grouped by experience or project, with links to their evidence.
- For each bullet Saad can approve, edit then approve, or reject. Bulk approval works per group.

### Tailoring hardening (`src/lib/tailoring.ts`, `src/lib/prompts.ts`, `src/lib/profile-snapshot.ts`)
- The snapshot contains only approved items, and every item has an ID.
- A pre-filter ranks bullets by how much they overlap with the job description's skills and keywords, and only the top N per role go into the prompt.
- The output schema requires `sourceBulletId` on every bullet.
- A post-check in code rejects or flags:
  - bullets with an unknown ID
  - numbers or metrics that do not appear in the source
  - skills that are not in the profile
- Keyword match and missing-keyword lists are computed in code as well as by the LLM.

### Machine interfaces
- **JSON Resume:**
  - `GET /api/export/json-resume` returns the full profile.
  - `POST /api/export/json-resume/tailored` takes a job description and returns a tailored version.
  - A CLI script, `npm run export`, writes the same output to a file.
- **MCP server:** `tailr/mcp/` is a stdio server registered in Claude Code. It reuses the lib functions directly rather than going through HTTP. Tools:
  - `get_profile`
  - `search_evidence(query)`
  - `tailor_cv(jd)` → JSON Resume + PDF path + cover letter
  - `get_preferences`
- The existing `/api/save` Puppeteer PDF route is kept and reused by `tailor_cv`.

### Housekeeping
- Commit the current uncommitted work (save route, GitHub import, generate and profile changes) before changing anything else.
- The seed script refuses to run unless the database is empty or `--force` is passed.
- Add zod validation to the CRUD routes.
- Update the README.

## Calls made by Claude (Saad to check)
- **Re-import conflicts:** items Saad has reviewed are never overwritten. That covers approved, edited and rejected items, and any Experience or Education row he has changed by hand (tracked with an `editedAt` field). Rejected bullets stay as tombstones keyed by their evidence set, so they are not drafted again. Only untouched imported items are refreshed.
- **Rephrasing:** tailoring may lightly rephrase, but each bullet must carry a valid `sourceBulletId`. Bullets with an unknown ID are dropped. Numbers or skills that are not in the source produce **warnings** returned with the result, which `/generate`, the JSON Resume export and the MCP server all show. The request still succeeds.
- **Mapping work activity to roles:** activity goes to the Experience whose date range covers it, using LinkedIn titles, so promotions split naturally. Activity that matches no role goes to a holding bucket on `/review` and is not dropped.
- **Client-name blocklist:** applied **before** the LLM call. Matches are replaced with a generic phrase ("an insurance carrier client"), the bullet is kept, and it is flagged for review.

## Calls left to the builder
- The exact prompt wording.
- The value of N in the pre-filter and the grouping granularity.
- MCP SDK details.
- Review page layout. It should follow the existing profile page style.
- How tests are split up, following the existing vitest patterns in `src/lib/__tests__` and `src/app/api/__tests__`.

## Suggested build order
1. Housekeeping commit and a non-destructive seed.
2. Schema migration (provenance, status, evidence, new tables).
3. LinkedIn ZIP import.
4. GitHub ingestion and the review queue.
5. Tailoring hardening.
6. JSON Resume export.
7. MCP server.

## Verification
- `npm test` (vitest), with new unit tests for:
  - the LinkedIn parser, against a fixture ZIP
  - the GitHub grouping and drafting, with mocked Octokit and Gemini
  - the tailoring post-check
  - JSON Resume output validated against the official schema
- End to end:
  1. `docker compose up -d` and `npm run db:migrate`.
  2. Import the real LinkedIn ZIP, then run the GitHub import.
  3. Review and approve bullets at `/review`.
  4. Paste a real job description at `/generate` and confirm every bullet traces back to evidence.
  5. Call `tailor_cv` from Claude Code through the MCP server.
- Run the import a second time and confirm nothing is duplicated.

## Saad's to-do (blocking)
- Download the LinkedIn data export from Settings → Data privacy → Get a copy of your data. It takes up to 24 hours.
- Get an Anthropic API key and add it to `.env` as `ANTHROPIC_API_KEY`.
- Optionally, create a token for `saad-imran-dev` if its private repos should be included.
