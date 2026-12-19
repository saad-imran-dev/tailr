# Maestri Orchestration: Career Engine Build

Coordinator: `Claude Code #7`. Runs the three plans (`spike-and-profile-slice` = A, `search-and-shortlist` = B, `packets-and-feedback-loop` = C) through Maestri terminals instead of Agent-tool subagents. The subagent-driven-development discipline is unchanged: one implementer per working tree, a fresh-eyes review per task, a ledger per plan under `.superpowers/sdd/`, a fix loop, a final review.

## Team and models

| Terminal | Preset (model) | Role | Why this model | Lives |
|---|---|---|---|---|
| Forge | Claude Sonnet | Tailr Implementer | implementing features with database, routes and pages (the default tier) | whole build; restarted with `role assign` between plans |
| Quill | Claude Sonnet | Tailr Implementer | pure libraries from signatures and tests; Haiku would take more turns on prose-described work | whole build; own worktree |
| Pathfinder | Claude Sonnet | Tailr Implementer | spike script and JobSpy sidecar, where package-version debugging is likely | dismissed after A-T2 and B-T4 *(as built: A-T2, the coverage spike, was never run; Pathfinder built the sidecar, B-T4)* |
| Lens | Claude Sonnet | Tailr Reviewer | per-task spec and quality review, a different agent from the implementer | whole build |
| Tally | Claude Haiku | Tailr Gatekeeper | gates, git facts, merges, reading reports, README drafts: simple shell and reading | whole build |
| Hawk | Claude Opus | Tailr Architect | risky-task reviews and one final review per plan | on demand, dismissed after each wave |

At most 5 live at once (coordinator, Forge, Quill, Lens, Tally); Pathfinder and Hawk are temporary.

## Working trees and merging

- Forge works in the main tree (`.../tailr`) on `feat/career-engine`.
- Quill: `git worktree add ../tailr-libs -b feat/career-engine-libs` from the Wave 0 commit. Pathfinder: `git worktree add ../tailr-spike -b feat/career-engine-spike`.
- Tally merges a lane branch into `feat/career-engine` (`git merge --no-ff`) only when Forge is between tasks and the lane task is review-clean. Conflict means abort and report; the coordinator rules.
- A Forge task starts only after the Quill tasks it consumes are merged.

## Wave 0 (serial, Forge, then Lens per task)

- **W0-1:** plan A Task 1, plus front-loading everything later lanes would otherwise both touch: dependencies `jszip csv-parse franc-min @anthropic-ai/sdk imapflow mailparser` and `@types/mailparser` (dev); npm scripts `gen:candidates`, `jobs:discover`, `jobs:score`, `portals:seed`, `mail:sync` (pointing at `scripts/*.ts` that later tasks create); `.gitignore` entries `ingest.config.json`, `spikes/coverage/.venv/`, `spikes/coverage/out/`; every env var named in the three plans in `.env.example`.
- **W0-2:** plan A Task 3 (profile schema). **W0-3:** plan B Task 1 (Part 1 schema). Nobody else touches `schema.prisma` or migrations.
- Tasks that later say "add dependency X" or "add script Y" treat it as already done.

## Routing after Wave 0

- **Pathfinder:** A-T2 (spike), B-T4 (sidecar).
- **Quill:** A-T4, A-T6, A-T7, A-T8, A-T9, B-T3, B-T5, B-T7, C-T1, C-T2, C-T5.
- **Forge:** A-T12, B-T2, A-T5, A-T10, A-T11, B-T6, B-T8, B-T9, C-T3, C-T4, C-T6, C-T7, C-T8.
- **Tally (Haiku):** README tasks A-T13, B-T10, C-T9 (the end-to-end steps that need Saad's data, mailbox or API key are left to Saad).
- **Hawk (Opus) reviews:** A-T6 (sanitizer), A-T9 (LLM wrapper and drafting), B-T7 (fit scoring), C-T2 (writing and grounding), C-T5 and C-T6 (mail rules, read-only IMAP), and the final review of each plan. Lens reviews everything else.

## Dispatch rules

- Brief files come from the SDD `task-brief` script; the review package from `review-package`. Dispatch messages carry paths, never pasted task text.
- Every `maestri ask` ends with the ask-back line so the teammate reports in full when done. Independent work goes out with `maestri ask --batch`.
- Implementer message: where the task fits (one line), the brief path ("read this first, exact values verbatim"), the directory, the report path, interfaces from earlier tasks the brief cannot know, "dependencies, scripts, env and gitignore entries from Wave 0 are already in place".
- Fix loop: the same implementer, scoped re-review by the same reviewer.
- Model announcements (one line each) happen when a terminal is recruited.
