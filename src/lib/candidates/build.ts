import type { GithubSummary, PrStat, RepoStat } from "../collect/github"
import {
  type ShortcutStory,
  type ShortcutSummary,
  groupStories,
} from "../collect/shortcut"
import type { IngestConfig } from "../ingest-config"
import { sanitizeText } from "../sanitize"
import { type Candidate, type ThemeInput, draftCandidates } from "./draft"
import {
  type CandidatesFile,
  type StorePaths,
  readState,
  writeCandidates,
} from "./store"

export type { CandidatesFile } from "./store"
export { CANDIDATES_PATH, STATE_PATH } from "./store"

const MAX_SHORTCUT_THEMES = 12
const MAX_WARNING_CHARS = 200

const integer = new Intl.NumberFormat("en-US", { maximumFractionDigits: 1 })
const month = new Intl.DateTimeFormat("en-US", {
  month: "short",
  year: "numeric",
  timeZone: "UTC",
})
const fmt = (n: number) => integer.format(n)

// Every number here is counted in code from the collected data, never by the model.
export function buildActivityMetrics(
  sc: ShortcutSummary | null,
  gh: GithubSummary[],
): CandidatesFile["activityMetrics"] {
  const metrics: CandidatesFile["activityMetrics"] = []

  if (sc) {
    metrics.push(
      { label: "Stories completed", value: fmt(sc.total), source: "Shortcut" },
      { label: "Story points", value: fmt(sc.points), source: "Shortcut" },
      {
        label: "Features / bugs / chores",
        value: `${fmt(sc.byType.feature ?? 0)} / ${fmt(sc.byType.bug ?? 0)} / ${fmt(sc.byType.chore ?? 0)}`,
        source: "Shortcut",
      },
    )
    if (sc.firstCompletedAt && sc.lastCompletedAt) {
      metrics.push({
        label: "Period",
        value: `${month.format(new Date(sc.firstCompletedAt))} to ${month.format(new Date(sc.lastCompletedAt))}`,
        source: "Shortcut",
      })
    }
  }

  for (const account of gh) {
    const source = `GitHub: ${account.login}`
    metrics.push(
      { label: "Merged PRs", value: fmt(account.totals.mergedPrs), source },
      {
        label: "Lines added / removed",
        value: `${fmt(account.totals.additions)} / ${fmt(account.totals.deletions)}`,
        source,
      },
      { label: "Repos", value: fmt(account.totals.repos), source },
    )
  }
  return metrics
}

type Theme = { label: string; input: ThemeInput }

const sum = (nums: number[]) => nums.reduce((a, b) => a + b, 0)

function shortcutThemes(sc: ShortcutSummary, cfg: IngestConfig): Theme[] {
  const target: ThemeInput["suggestedTarget"] = cfg.currentCompany
    ? { kind: "experience", hint: cfg.currentCompany }
    : null
  // groupStories already puts the largest groups first.
  return groupStories(sc.stories)
    .slice(0, MAX_SHORTCUT_THEMES)
    .map(({ label, stories }) => {
      const count = (type: string) =>
        stories.filter((s) => s.type === type).length
      const stats: Record<string, string | number> = {
        stories: stories.length,
        points: sum(stories.map((s) => s.estimate ?? 0)),
      }
      for (const [key, type] of [
        ["features", "feature"],
        ["bugs", "bug"],
        ["chores", "chore"],
      ] as const) {
        if (count(type) > 0) stats[key] = count(type)
      }
      return {
        label,
        input: {
          theme: label,
          items: stories.map((s: ShortcutStory) => ({
            title: s.name,
            body: s.description || undefined,
            estimate: s.estimate,
            ref: { type: "shortcut" as const, ref: `sc-${s.id}` },
          })),
          stats,
          suggestedTarget: target,
        },
      }
    })
}

const prItem = (pr: PrStat) => ({
  title: pr.title,
  body: pr.body || undefined,
  // Bigger changes first when a theme has more than the model is shown.
  estimate: pr.additions + pr.deletions,
  ref: {
    type: "pr" as const,
    ref: `${pr.repo}#${pr.number}`,
    url: `https://github.com/${pr.repo}/pull/${pr.number}`,
  },
})

function githubThemes(github: GithubSummary[], cfg: IngestConfig): Theme[] {
  const themes: Theme[] = []

  // Work: PRs in repos the account does not own, grouped by repo across accounts.
  const orgPrs = new Map<string, PrStat[]>()
  for (const account of github) {
    for (const pr of account.prs) {
      if (!pr.isOrg) continue
      orgPrs.set(pr.repo, [...(orgPrs.get(pr.repo) ?? []), pr])
    }
  }
  for (const [repo, prs] of orgPrs) {
    const owner = repo.split("/")[0]
    themes.push({
      label: repo,
      input: {
        theme: repo,
        items: prs.map(prItem),
        stats: {
          mergedPrs: prs.length,
          additions: sum(prs.map((p) => p.additions)),
          deletions: sum(prs.map((p) => p.deletions)),
        },
        suggestedTarget: {
          kind: "experience",
          hint: cfg.orgCompanies[owner] ?? owner,
        },
      },
    })
  }

  // Personal: every repo the account owns is one project theme.
  const seen = new Set<string>()
  for (const account of github) {
    for (const repo of account.repos) {
      if (repo.isOrg || seen.has(repo.fullName)) continue
      seen.add(repo.fullName)
      const prs = account.prs.filter(
        (p) => p.repo === repo.fullName && !p.isOrg,
      )
      themes.push({
        label: repo.fullName,
        input: {
          theme: repo.fullName,
          items: [
            {
              title: repo.fullName,
              body: repo.description ?? undefined,
              ref: {
                type: "repo" as const,
                ref: repo.fullName,
                url: `https://github.com/${repo.fullName}`,
              },
            },
            ...prs.map(prItem),
          ],
          stats: personalStats(repo, prs.length),
          suggestedTarget: {
            kind: "project",
            hint: repo.fullName.split("/")[1] ?? repo.fullName,
          },
        },
      })
    }
  }
  return themes
}

function personalStats(
  repo: RepoStat,
  prCount: number,
): Record<string, string | number> {
  const stats: Record<string, string | number> = { stars: repo.stars }
  if (repo.description) stats.description = repo.description
  if (repo.languages.length > 0) stats.languages = repo.languages.join(", ")
  if (prCount > 0) stats.mergedPrs = prCount
  return stats
}

// Names and error text can carry client names or secrets, so they are
// sanitised and shortened before they become a warning.
function safeText(text: string, cfg: IngestConfig): string {
  return sanitizeText(text, cfg).text.slice(0, MAX_WARNING_CHARS)
}

export async function generateCandidates(deps: {
  shortcut: ShortcutSummary | null
  github: GithubSummary[]
  cfg: IngestConfig
  decided: string[]
  draft?: typeof draftCandidates
  now?: () => Date
}): Promise<CandidatesFile> {
  const { shortcut, github, cfg } = deps
  const draft = deps.draft ?? draftCandidates
  const decided = new Set(deps.decided)
  const warnings: string[] = []

  const themes = [
    ...(shortcut ? shortcutThemes(shortcut, cfg) : []),
    ...githubThemes(github, cfg),
  ]
  if (themes.length === 0) {
    warnings.push(
      "No Shortcut stories or GitHub activity were available, so no candidates were drafted",
    )
  }

  const byId = new Map<string, Candidate>()
  for (const theme of themes) {
    try {
      for (const candidate of await draft(theme.input, cfg)) {
        if (!decided.has(candidate.id) && !byId.has(candidate.id)) {
          byId.set(candidate.id, candidate)
        }
      }
    } catch (err) {
      const reason = err instanceof Error ? err.message : "unknown error"
      warnings.push(
        `Drafting failed for theme "${safeText(theme.label, cfg)}": ${safeText(reason, cfg)}`,
      )
    }
  }

  return {
    generatedAt: (deps.now ?? (() => new Date()))().toISOString(),
    activityMetrics: buildActivityMetrics(shortcut, github),
    candidates: [...byId.values()],
    warnings,
  }
}

export function maskSecrets(
  text: string,
  secrets: (string | undefined)[],
): string {
  let out = text
  for (const secret of secrets) {
    if (secret) out = out.split(secret).join("[redacted]")
  }
  return out
}

// The whole run, with the collectors and the drafter injected so a failure can
// be tested. Collection finishes before anything is written, so a collector
// error leaves the existing candidates file exactly as it was. Logs counts and
// warnings only: never story or PR text, tokens or model output.
export async function runGeneration(deps: {
  cfg: IngestConfig
  env: Record<string, string | undefined>
  collectShortcut: (token: string) => Promise<ShortcutSummary>
  collectGithub: (account: {
    login?: string
    token?: string
  }) => Promise<GithubSummary>
  draft?: typeof draftCandidates
  paths?: StorePaths
  now?: () => Date
  log?: (line: string) => void
}): Promise<CandidatesFile> {
  const { cfg, env, log = () => {} } = deps
  const secrets = [
    env.SHORTCUT_API_TOKEN,
    ...cfg.githubAccounts.map((a) =>
      a.tokenEnv ? env[a.tokenEnv] : undefined,
    ),
  ]
  const notes: string[] = []

  let shortcut: ShortcutSummary | null = null
  if (env.SHORTCUT_API_TOKEN) {
    shortcut = await deps.collectShortcut(env.SHORTCUT_API_TOKEN)
  } else {
    notes.push("SHORTCUT_API_TOKEN is not set, so Shortcut was skipped")
  }

  const github: GithubSummary[] = []
  for (const account of cfg.githubAccounts) {
    const token = account.tokenEnv ? env[account.tokenEnv] : undefined
    if (account.tokenEnv && !token) {
      notes.push(
        `${account.tokenEnv} is not set, so only public data is read for ${account.login}`,
      )
    }
    github.push(
      await deps.collectGithub(token ? { token } : { login: account.login }),
    )
  }

  const paths = deps.paths ?? {
    candidates: "saved/candidates.json",
    state: "saved/candidates-state.json",
  }
  const { decided } = await readState(paths.state)
  const file = await generateCandidates({
    shortcut,
    github,
    cfg,
    decided,
    draft: deps.draft,
    now: deps.now,
  })
  // Mask before writing: the file is kept on disk, not just printed.
  file.warnings = [...notes, ...file.warnings].map((w) =>
    maskSecrets(w, secrets),
  )
  await writeCandidates(file, paths.candidates)

  log(`Shortcut stories: ${shortcut ? shortcut.total : "skipped"}`)
  for (const g of github)
    log(
      `GitHub ${g.login}: ${g.totals.mergedPrs} merged PRs, ${g.totals.repos} repos`,
    )
  for (const m of file.activityMetrics)
    log(`${m.source}: ${m.label} = ${m.value}`)
  log(
    `Candidates written: ${file.candidates.length} (${decided.length} already decided)`,
  )
  for (const w of file.warnings) log(`Warning: ${w}`)
  return file
}
