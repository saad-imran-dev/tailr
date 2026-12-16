import type { GithubSummary, PrStat, RepoStat } from "../collect/github"
import {
  type ShortcutStory,
  type ShortcutSummary,
  groupStories,
} from "../collect/shortcut"
import {
  type IngestConfig,
  MISSING_BLOCKLIST_MESSAGE,
  MISSING_CONFIG_MESSAGE,
} from "../ingest-config"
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
// One model call per theme, run one after another: bound the GitHub side.
const MAX_GITHUB_THEMES = 30
// Work repos come first, but personal projects keep at least this many slots.
const MIN_PERSONAL_THEMES = 10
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

function githubThemes(
  github: GithubSummary[],
  cfg: IngestConfig,
): { themes: Theme[]; skipped: number; total: number } {
  // Work: PRs in repos the account does not own, grouped by repo across accounts.
  const orgPrs = new Map<string, PrStat[]>()
  for (const account of github) {
    for (const pr of account.prs) {
      if (!pr.isOrg) continue
      orgPrs.set(pr.repo, [...(orgPrs.get(pr.repo) ?? []), pr])
    }
  }
  const work: Theme[] = [...orgPrs]
    .sort(([a, x], [b, y]) => y.length - x.length || a.localeCompare(b))
    .map(([repo, prs]) => {
      const owner = repo.split("/")[0]
      return {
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
            kind: "experience" as const,
            hint: cfg.orgCompanies[owner] ?? owner,
          },
        },
      }
    })

  // Personal: every repo the account owns is one project theme, busiest first
  // (merged PRs, then stars).
  const seen = new Set<string>()
  const owned: { theme: Theme; prs: number; stars: number }[] = []
  for (const account of github) {
    for (const repo of account.repos) {
      if (repo.isOrg || seen.has(repo.fullName)) continue
      seen.add(repo.fullName)
      const prs = account.prs.filter(
        (p) => p.repo === repo.fullName && !p.isOrg,
      )
      owned.push({
        prs: prs.length,
        stars: repo.stars,
        theme: {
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
              kind: "project" as const,
              hint: repo.fullName.split("/")[1] ?? repo.fullName,
            },
          },
        },
      })
    }
  }
  const personal = owned
    .sort(
      (a, b) =>
        b.prs - a.prs ||
        b.stars - a.stars ||
        a.theme.label.localeCompare(b.theme.label),
    )
    .map((o) => o.theme)

  const total = work.length + personal.length
  const personalKeep = Math.min(
    personal.length,
    Math.max(MIN_PERSONAL_THEMES, MAX_GITHUB_THEMES - work.length),
  )
  const workKeep = Math.min(work.length, MAX_GITHUB_THEMES - personalKeep)
  return {
    themes: [...work.slice(0, workKeep), ...personal.slice(0, personalKeep)],
    skipped: total - workKeep - personalKeep,
    total,
  }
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

type GenerateDeps = {
  shortcut: ShortcutSummary | null
  github: GithubSummary[]
  cfg: IngestConfig
  decided: string[]
  draft?: typeof draftCandidates
  now?: () => Date
}

// The file plus what runGeneration needs to judge the run: how many themes
// there were, how many drafting calls failed and how many candidates came back.
async function buildFile(deps: GenerateDeps): Promise<{
  file: CandidatesFile
  themeCount: number
  failures: string[]
  drafted: number
}> {
  const { shortcut, github, cfg } = deps
  const draft = deps.draft ?? draftCandidates
  const decided = new Set(deps.decided)
  const warnings: string[] = []
  const failures: string[] = []

  const gh = githubThemes(github, cfg)
  const themes = [
    ...(shortcut ? shortcutThemes(shortcut, cfg) : []),
    ...gh.themes,
  ]
  if (themes.length === 0) {
    warnings.push(
      "No Shortcut stories or GitHub activity were available, so no candidates were drafted",
    )
  }
  if (gh.skipped > 0) {
    warnings.push(
      `Skipped ${gh.skipped} of ${gh.total} GitHub themes to bound the number of model calls (limit ${MAX_GITHUB_THEMES}); the repos with the most merged PRs were kept`,
    )
  }

  const byId = new Map<string, Candidate>()
  let drafted = 0
  for (const theme of themes) {
    try {
      const candidates = await draft(theme.input, cfg, undefined, (w) =>
        warnings.push(w),
      )
      drafted += candidates.length
      for (const candidate of candidates) {
        if (!decided.has(candidate.id) && !byId.has(candidate.id)) {
          byId.set(candidate.id, candidate)
        }
      }
    } catch (err) {
      const reason = err instanceof Error ? err.message : "unknown error"
      failures.push(
        `Drafting failed for theme "${safeText(theme.label, cfg)}": ${safeText(reason, cfg)}`,
      )
    }
  }

  return {
    file: {
      generatedAt: (deps.now ?? (() => new Date()))().toISOString(),
      activityMetrics: buildActivityMetrics(shortcut, github),
      candidates: [...byId.values()],
      warnings: [...warnings, ...failures],
    },
    themeCount: themes.length,
    failures,
    drafted,
  }
}

export async function generateCandidates(
  deps: GenerateDeps,
): Promise<CandidatesFile> {
  return (await buildFile(deps)).file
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

export const MISSING_API_KEY_MESSAGE =
  "ANTHROPIC_API_KEY is not set: add it to .env before generating candidates (nothing was collected)"
export const CONFIG_ERROR_MESSAGE =
  "ingest.config.json could not be read: it must be valid JSON that matches ingest.config.example.json (details are not shown because they can contain client names)"

type RunDeps = {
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
}

// The whole run, with the collectors and the drafter injected so a failure can
// be tested. Everything that can be checked cheaply is checked before the first
// employer API call (the model key, the decided list), and nothing is written
// until drafting has produced something, so a failed run leaves the existing
// candidates file exactly as it was. Logs counts and warnings only: never story
// or PR text, tokens or model output.
export async function runGeneration(deps: RunDeps): Promise<CandidatesFile> {
  const { cfg, env, log = () => {} } = deps
  const secrets = [
    env.SHORTCUT_API_TOKEN,
    env.ANTHROPIC_API_KEY,
    ...cfg.githubAccounts.map((a) =>
      a.tokenEnv ? env[a.tokenEnv] : undefined,
    ),
  ]
  const notes: string[] = []

  // Without a key every drafting call would fail after all the collecting.
  if (!deps.draft && !env.ANTHROPIC_API_KEY) {
    throw new Error(MISSING_API_KEY_MESSAGE)
  }

  const paths = deps.paths ?? {
    candidates: "saved/candidates.json",
    state: "saved/candidates-state.json",
  }
  // A damaged state file stops the run here, before any API call.
  const { decided } = await readState(paths.state)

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

  const { file, themeCount, failures, drafted } = await buildFile({
    shortcut,
    github,
    cfg,
    decided,
    draft: deps.draft,
    now: deps.now,
  })
  // Themes existed, nothing came back and something failed (every call failed,
  // or the rest drafted nothing): an outage or a bad key. Writing now would
  // replace the previous candidates with an empty file.
  if (themeCount > 0 && drafted === 0 && failures.length > 0) {
    throw new Error(
      maskSecrets(
        `Drafting failed for ${failures.length} of ${themeCount} themes and nothing was drafted, so the existing candidates file was kept. First problem: ${failures[0]}`,
        secrets,
      ),
    )
  }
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

// What the script does, with everything injected. The config is loaded inside
// the try, before any collector or model call, and a config error prints a fixed
// message: the parser's own message can quote a snippet of the file, which may
// be a client name. Returns the process exit code.
export async function runCli(
  deps: Omit<RunDeps, "cfg"> & {
    loadConfig: () => IngestConfig
    error?: (line: string) => void
  },
): Promise<0 | 1> {
  const { loadConfig, error = () => {}, ...rest } = deps
  let cfg: IngestConfig
  try {
    cfg = loadConfig()
  } catch (err) {
    const message = err instanceof Error ? err.message : ""
    const known =
      message === MISSING_CONFIG_MESSAGE ||
      message === MISSING_BLOCKLIST_MESSAGE
    error(
      `Aborted, nothing was written: ${known ? message : CONFIG_ERROR_MESSAGE}`,
    )
    return 1
  }

  const secrets = [
    deps.env.SHORTCUT_API_TOKEN,
    deps.env.ANTHROPIC_API_KEY,
    ...cfg.githubAccounts.map((a) =>
      a.tokenEnv ? deps.env[a.tokenEnv] : undefined,
    ),
  ]
  try {
    await runGeneration({ ...rest, cfg })
    return 0
  } catch (err) {
    // Only the message, with any token masked: collectors never put story or PR
    // text in it.
    const message = err instanceof Error ? err.message : "unknown error"
    error(`Aborted, nothing was written: ${maskSecrets(message, secrets)}`)
    return 1
  }
}
