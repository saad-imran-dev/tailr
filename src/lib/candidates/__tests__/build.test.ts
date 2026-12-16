import { mkdtemp, readFile, readdir, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { beforeEach, describe, expect, it, vi } from "vitest"
import {
  GithubRateLimitError,
  type GithubSummary,
  type PrStat,
  type RepoStat,
} from "../../collect/github"
import type { ShortcutStory, ShortcutSummary } from "../../collect/shortcut"
import type { IngestConfig } from "../../ingest-config"
import {
  buildActivityMetrics,
  generateCandidates,
  maskSecrets,
  runGeneration,
} from "../build"
import type { Candidate, ThemeInput } from "../draft"
import { readCandidates } from "../store"

const cfg = (over: Partial<IngestConfig> = {}): IngestConfig => ({
  blockedClientNames: ["Acme Corp"],
  orgCompanies: { "work-org": "Work Company" },
  currentCompany: "Work Company",
  githubAccounts: [{ login: "me", tokenEnv: "GH_TOKEN" }],
  ...over,
})

const story = (
  id: number,
  over: Partial<ShortcutStory> = {},
): ShortcutStory => ({
  id,
  name: `Story ${id}`,
  type: "feature",
  estimate: 2,
  completedAt: "2022-03-10T00:00:00Z",
  description: "",
  epic: null,
  labels: [],
  prUrls: [],
  ...over,
})

function summaryOf(
  stories: ShortcutStory[],
  over: Partial<ShortcutSummary> = {},
): ShortcutSummary {
  const byType: Record<string, number> = {}
  for (const s of stories) byType[s.type] = (byType[s.type] ?? 0) + 1
  const dates = stories.map((s) => s.completedAt).sort()
  return {
    stories,
    total: stories.length,
    points: stories.reduce((n, s) => n + (s.estimate ?? 0), 0),
    byType,
    firstCompletedAt: dates[0] ?? null,
    lastCompletedAt: dates.at(-1) ?? null,
    ...over,
  }
}

// 525 stories worth 1,108 points: 300 features, 150 bugs, 75 chores.
function bigSummary(): ShortcutSummary {
  const stories = Array.from({ length: 525 }, (_, i) =>
    story(i + 1, {
      type: i < 300 ? "feature" : i < 450 ? "bug" : "chore",
      estimate: i === 0 ? 60 : 2,
      completedAt:
        i === 0
          ? "2021-03-05T00:00:00Z"
          : i === 524
            ? "2025-11-20T00:00:00Z"
            : "2023-01-01T00:00:00Z",
      epic: i % 2 === 0 ? "Checkout" : "Search",
    }),
  )
  return summaryOf(stories)
}

const pr = (
  repo: string,
  number: number,
  over: Partial<PrStat> = {},
): PrStat => ({
  repo,
  number,
  title: `PR ${number}`,
  body: "",
  mergedAt: "2024-01-01T00:00:00Z",
  additions: 10,
  deletions: 5,
  changedFiles: 1,
  isOrg: !repo.startsWith("me/"),
  ...over,
})

const repoStat = (
  fullName: string,
  over: Partial<RepoStat> = {},
): RepoStat => ({
  fullName,
  description: "A repo",
  languages: ["TypeScript", "CSS"],
  stars: 3,
  isOrg: !fullName.startsWith("me/"),
  ...over,
})

function ghOf(login: string, prs: PrStat[], repos: RepoStat[]): GithubSummary {
  return {
    login,
    prs,
    repos,
    totals: {
      mergedPrs: prs.length,
      additions: prs.reduce((n, p) => n + p.additions, 0),
      deletions: prs.reduce((n, p) => n + p.deletions, 0),
      repos: repos.length,
    },
  }
}

const cand = (theme: string, text: string): Candidate => ({
  id: `${theme}:${text}`,
  theme,
  text,
  skills: [],
  sourceRefs: [],
  suggestedTarget: null,
  redacted: false,
})

const fakeDraft = (
  impl?: (input: ThemeInput) => Candidate[] | Promise<Candidate[]>,
) =>
  vi.fn(async (input: ThemeInput, _cfg?: IngestConfig) =>
    impl ? await impl(input) : [cand(input.theme, "bullet")],
  )

describe("buildActivityMetrics", () => {
  it("counts stories, points and types from the data, with thousands separators", () => {
    const metrics = buildActivityMetrics(bigSummary(), [])
    const get = (label: string) => metrics.find((m) => m.label === label)
    expect(get("Stories completed")).toEqual({
      label: "Stories completed",
      value: "525",
      source: "Shortcut",
    })
    expect(get("Story points")?.value).toBe("1,108")
    expect(get("Features / bugs / chores")?.value).toBe("300 / 150 / 75")
    expect(get("Period")?.value).toBe("Mar 2021 to Nov 2025")
  })

  it("adds per-account GitHub metrics sourced to the account", () => {
    const gh = ghOf(
      "me",
      Array.from({ length: 3 }, (_, i) =>
        pr("work-org/app", i, { additions: 5000, deletions: 1234 }),
      ),
      [repoStat("me/x"), repoStat("me/y")],
    )
    const metrics = buildActivityMetrics(null, [gh, ghOf("other", [], [])])
    expect(metrics.filter((m) => m.source === "GitHub: me")).toEqual([
      { label: "Merged PRs", value: "3", source: "GitHub: me" },
      {
        label: "Lines added / removed",
        value: "15,000 / 3,702",
        source: "GitHub: me",
      },
      { label: "Repos", value: "2", source: "GitHub: me" },
    ])
    expect(metrics.filter((m) => m.source === "GitHub: other")).toHaveLength(3)
  })

  it("is empty without any data and skips the period when there are no dates", () => {
    expect(buildActivityMetrics(null, [])).toEqual([])
    const empty = buildActivityMetrics(summaryOf([]), [])
    expect(empty.map((m) => m.label)).toEqual([
      "Stories completed",
      "Story points",
      "Features / bugs / chores",
    ])
    expect(empty[0].value).toBe("0")
  })
})

describe("generateCandidates", () => {
  const NOW = () => new Date("2026-06-01T10:00:00Z")

  it("drops a candidate whose id is in the decided list", async () => {
    const draft = fakeDraft((i) => [
      cand(i.theme, "keep"),
      cand(i.theme, "drop"),
    ])
    const out = await generateCandidates({
      shortcut: summaryOf([story(1, { epic: "E" })]),
      github: [],
      cfg: cfg(),
      decided: ["E:drop"],
      draft,
      now: NOW,
    })
    expect(out.candidates.map((c) => c.id)).toEqual(["E:keep"])
  })

  it("adds one warning for a theme whose drafting throws and keeps the others", async () => {
    const draft = fakeDraft((i) => {
      if (i.theme === "Bad")
        throw new Error("Model output failed schema validation at: bullets")
      return [cand(i.theme, "ok")]
    })
    const out = await generateCandidates({
      shortcut: summaryOf([
        story(1, { epic: "Good" }),
        story(2, { epic: "Bad" }),
        story(3, { epic: "Bad" }),
        story(4, { epic: "Fine" }),
      ]),
      github: [],
      cfg: cfg(),
      decided: [],
      draft,
      now: NOW,
    })
    expect(out.candidates.map((c) => c.theme).sort()).toEqual(["Fine", "Good"])
    expect(out.warnings).toHaveLength(1)
    expect(out.warnings[0]).toContain('"Bad"')
    expect(out.warnings[0]).toContain("schema validation")
  })

  it("keeps client names and long error text out of warnings", async () => {
    const draft = fakeDraft(() => {
      throw new Error(`failed for Acme Corp ${"x".repeat(1000)}`)
    })
    const out = await generateCandidates({
      shortcut: summaryOf([story(1, { epic: "Acme Corp rollout" })]),
      github: [],
      cfg: cfg(),
      decided: [],
      draft,
      now: NOW,
    })
    expect(out.warnings[0]).not.toContain("Acme Corp")
    expect(out.warnings[0].length).toBeLessThan(600)
  })

  it("returns no candidates and a warning without Shortcut or GitHub data", async () => {
    const draft = fakeDraft()
    const out = await generateCandidates({
      shortcut: null,
      github: [],
      cfg: cfg(),
      decided: [],
      draft,
      now: NOW,
    })
    expect(out.candidates).toEqual([])
    expect(out.warnings).toHaveLength(1)
    expect(out.activityMetrics).toEqual([])
    expect(draft).not.toHaveBeenCalled()
    const empty = await generateCandidates({
      shortcut: null,
      github: [ghOf("me", [], [])],
      cfg: cfg(),
      decided: [],
      draft,
      now: NOW,
    })
    expect(empty.candidates).toEqual([])
    expect(empty.warnings).toHaveLength(1)
  })

  it("takes the metrics from code, whatever the drafted text says", async () => {
    const sc = bigSummary()
    const draft = fakeDraft((i) => [
      cand(i.theme, "Closed 99,999 stories and 77,777 points"),
    ])
    const out = await generateCandidates({
      shortcut: sc,
      github: [],
      cfg: cfg(),
      decided: [],
      draft,
      now: NOW,
    })
    expect(out.activityMetrics).toEqual(buildActivityMetrics(sc, []))
    expect(
      out.activityMetrics.find((m) => m.label === "Stories completed")?.value,
    ).toBe("525")
    expect(JSON.stringify(out.activityMetrics)).not.toContain("99,999")
  })

  it("drafts the 12 largest Shortcut groups, aimed at the current company", async () => {
    const stories: ShortcutStory[] = []
    for (let g = 0; g < 15; g++) {
      for (let n = 0; n <= g; n++)
        stories.push(story(g * 100 + n, { epic: `Epic ${g}` }))
    }
    const draft = fakeDraft()
    await generateCandidates({
      shortcut: summaryOf(stories),
      github: [],
      cfg: cfg(),
      decided: [],
      draft,
      now: NOW,
    })
    const inputs = draft.mock.calls.map((c) => c[0])
    expect(inputs).toHaveLength(12)
    expect(inputs[0].theme).toBe("Epic 14")
    expect(inputs.map((i) => i.theme)).not.toContain("Epic 0")
    expect(inputs[0].suggestedTarget).toEqual({
      kind: "experience",
      hint: "Work Company",
    })
    expect(inputs[0].items).toHaveLength(15)
    expect(inputs[0].stats).toMatchObject({
      stories: 15,
      points: 30,
      features: 15,
    })
    expect(inputs[0].items[0].ref).toEqual({
      type: "shortcut",
      ref: `sc-${1400}`,
    })
  })

  it("uses a null target when there is no current company", async () => {
    const draft = fakeDraft()
    await generateCandidates({
      shortcut: summaryOf([story(1, { epic: "E" })]),
      github: [],
      cfg: cfg({ currentCompany: null }),
      decided: [],
      draft,
      now: NOW,
    })
    expect(draft.mock.calls[0][0].suggestedTarget).toBeNull()
  })

  it("groups work PRs by repo and personal repos become project themes", async () => {
    const gh = ghOf(
      "me",
      [
        pr("work-org/api", 1, {
          title: "Add retries",
          body: "details",
          additions: 100,
          deletions: 10,
        }),
        pr("work-org/api", 2),
        pr("other-org/lib", 3),
        pr("me/tool", 4, { title: "Fix CLI" }),
      ],
      [
        repoStat("work-org/api"),
        repoStat("me/tool", {
          description: "A CLI",
          languages: ["Go"],
          stars: 7,
        }),
        repoStat("me/empty", { description: null, languages: [] }),
      ],
    )
    const draft = fakeDraft()
    await generateCandidates({
      shortcut: null,
      github: [gh],
      cfg: cfg(),
      decided: [],
      draft,
      now: NOW,
    })
    const inputs = draft.mock.calls.map((c) => c[0])
    const byTheme = Object.fromEntries(inputs.map((i) => [i.theme, i]))
    expect(Object.keys(byTheme)).toEqual([
      "work-org/api",
      "other-org/lib",
      "me/tool",
      "me/empty",
    ])

    expect(byTheme["work-org/api"].suggestedTarget).toEqual({
      kind: "experience",
      hint: "Work Company",
    })
    expect(byTheme["other-org/lib"].suggestedTarget).toEqual({
      kind: "experience",
      hint: "other-org",
    })
    expect(byTheme["work-org/api"].items.map((i) => i.title)).toEqual([
      "Add retries",
      "PR 2",
    ])
    expect(byTheme["work-org/api"].items[0]).toMatchObject({
      body: "details",
      estimate: 110,
      ref: {
        type: "pr",
        ref: "work-org/api#1",
        url: "https://github.com/work-org/api/pull/1",
      },
    })
    expect(byTheme["work-org/api"].stats).toEqual({
      mergedPrs: 2,
      additions: 110,
      deletions: 15,
    })

    expect(byTheme["me/tool"].suggestedTarget).toEqual({
      kind: "project",
      hint: "tool",
    })
    expect(byTheme["me/tool"].stats).toMatchObject({
      description: "A CLI",
      languages: "Go",
      stars: 7,
      mergedPrs: 1,
    })
    expect(byTheme["me/tool"].items[0].ref).toEqual({
      type: "repo",
      ref: "me/tool",
      url: "https://github.com/me/tool",
    })
    expect(byTheme["me/tool"].items.map((i) => i.title)).toEqual([
      "me/tool",
      "Fix CLI",
    ])
    expect(byTheme["me/empty"].stats).toEqual({ stars: 3 })
  })

  it("merges the same work repo seen through two accounts into one theme", async () => {
    const a = ghOf("me", [pr("work-org/api", 1)], [])
    const b = ghOf("me2", [pr("work-org/api", 2)], [])
    const draft = fakeDraft()
    await generateCandidates({
      shortcut: null,
      github: [a, b],
      cfg: cfg(),
      decided: [],
      draft,
      now: NOW,
    })
    expect(draft).toHaveBeenCalledTimes(1)
    expect(draft.mock.calls[0][0].items).toHaveLength(2)
  })

  it("lists a personal repo once even if two accounts return it", async () => {
    const repo = repoStat("me/tool")
    const draft = fakeDraft()
    await generateCandidates({
      shortcut: null,
      github: [ghOf("me", [], [repo]), ghOf("me2", [], [repo])],
      cfg: cfg(),
      decided: [],
      draft,
      now: NOW,
    })
    expect(draft).toHaveBeenCalledTimes(1)
  })

  it("keeps one candidate when two themes produce the same id", async () => {
    const draft = fakeDraft(() => [cand("same", "text")])
    const out = await generateCandidates({
      shortcut: summaryOf([story(1, { epic: "A" }), story(2, { epic: "B" })]),
      github: [],
      cfg: cfg(),
      decided: [],
      draft,
      now: NOW,
    })
    expect(out.candidates).toHaveLength(1)
  })

  it("stamps the injected time", async () => {
    const out = await generateCandidates({
      shortcut: null,
      github: [],
      cfg: cfg(),
      decided: [],
      draft: fakeDraft(),
      now: NOW,
    })
    expect(out.generatedAt).toBe("2026-06-01T10:00:00.000Z")
  })
})

describe("maskSecrets", () => {
  it("replaces every occurrence and ignores unset secrets", () => {
    expect(maskSecrets("a TOKEN b TOKEN", ["TOKEN", undefined, ""])).toBe(
      "a [redacted] b [redacted]",
    )
  })
})

describe("runGeneration", () => {
  let dir: string
  let paths: { candidates: string; state: string }
  const SC_TOKEN = "sc_tok_ABC123SECRET"
  const GH_TOKEN = "ghp_ABC123SECRET"
  const env = { SHORTCUT_API_TOKEN: SC_TOKEN, GH_TOKEN }

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "gen-"))
    paths = {
      candidates: join(dir, "candidates.json"),
      state: join(dir, "state.json"),
    }
  })

  const sc = () =>
    summaryOf([
      story(1, {
        name: "SECRET-STORY-TITLE",
        description: "SECRET-STORY-BODY",
        epic: "Epic",
      }),
    ])
  const gh = () =>
    ghOf(
      "me",
      [
        pr("work-org/api", 1, {
          title: "SECRET-PR-TITLE",
          body: "SECRET-PR-BODY",
        }),
      ],
      [],
    )
  const base = () => ({
    cfg: cfg(),
    env,
    collectShortcut: vi.fn(async (_token: string) => sc()),
    collectGithub: vi.fn(async (_account: { login?: string; token?: string }) =>
      gh(),
    ),
    draft: fakeDraft((i) => [cand(i.theme, "SECRET-LLM-TEXT")]),
    paths,
    now: () => new Date("2026-06-01T10:00:00Z"),
  })

  async function seedExisting() {
    await writeFile(
      paths.candidates,
      '{"generatedAt":"old","activityMetrics":[],"candidates":[],"warnings":[]}\n',
    )
    return readFile(paths.candidates, "utf8")
  }

  it.each([
    [
      "a Shortcut 401",
      {
        collectShortcut: vi.fn(async () => {
          throw new Error("Shortcut auth failed (401)")
        }),
      },
      /Shortcut auth failed/,
    ],
    [
      "a GitHub rate limit",
      {
        collectGithub: vi.fn(async () => {
          throw new GithubRateLimitError(new Date("2026-06-01T11:00:00Z"))
        }),
      },
      /rate limit/,
    ],
    [
      "a network error",
      {
        collectGithub: vi.fn(async () => {
          throw new Error("GitHub request failed (network error) for /user")
        }),
      },
      /network error/,
    ],
  ])(
    "aborts on %s before writing and leaves the existing file untouched",
    async (_name, override, message) => {
      const before = await seedExisting()
      const deps = { ...base(), ...override }
      await expect(runGeneration(deps)).rejects.toThrow(message)
      expect(await readFile(paths.candidates, "utf8")).toBe(before)
      expect(await readdir(dir)).toEqual(["candidates.json"])
      expect(deps.draft).not.toHaveBeenCalled()
    },
  )

  it("aborts without writing when the second GitHub account fails", async () => {
    const before = await seedExisting()
    const collectGithub = vi
      .fn()
      .mockResolvedValueOnce(gh())
      .mockRejectedValueOnce(new Error("GitHub request failed (500) for /user"))
    const deps = {
      ...base(),
      cfg: cfg({
        githubAccounts: [
          { login: "me", tokenEnv: "GH_TOKEN" },
          { login: "two", tokenEnv: null },
        ],
      }),
      collectGithub,
    }
    await expect(runGeneration(deps)).rejects.toThrow(/500/)
    expect(await readFile(paths.candidates, "utf8")).toBe(before)
  })

  it("creates nothing when a collector fails and there was no file before", async () => {
    const deps = {
      ...base(),
      collectShortcut: vi.fn(async () => {
        throw new Error("Shortcut auth failed (401)")
      }),
    }
    await expect(runGeneration(deps)).rejects.toThrow()
    expect(await readdir(dir)).toEqual([])
  })

  it("writes a valid file atomically and drops decided candidates", async () => {
    await writeFile(
      paths.state,
      JSON.stringify({
        decided: ["Epic:SECRET-LLM-TEXT", "work-org/api:SECRET-LLM-TEXT"],
      }),
    )
    const file = await runGeneration(base())
    expect(file.candidates).toEqual([])
    const onDisk = await readCandidates(paths.candidates)
    expect(onDisk).toEqual(file)
    expect(onDisk?.generatedAt).toBe("2026-06-01T10:00:00.000Z")
    expect((await readdir(dir)).sort()).toEqual([
      "candidates.json",
      "state.json",
    ])
  })

  it("passes the token when set and only the login when it is not", async () => {
    const deps = {
      ...base(),
      cfg: cfg({
        githubAccounts: [
          { login: "a", tokenEnv: "GH_TOKEN" },
          { login: "b", tokenEnv: "MISSING_TOKEN" },
          { login: "c", tokenEnv: null },
        ],
      }),
    }
    const file = await runGeneration(deps)
    expect(deps.collectGithub.mock.calls.map((c) => c[0])).toEqual([
      { token: GH_TOKEN },
      { login: "b" },
      { login: "c" },
    ])
    expect(file.warnings.some((w) => w.includes("MISSING_TOKEN"))).toBe(true)
    expect(file.warnings.some((w) => w.includes("GH_TOKEN is not set"))).toBe(
      false,
    )
  })

  it("skips Shortcut with a warning when its token is unset", async () => {
    const deps = { ...base(), env: { GH_TOKEN } }
    const file = await runGeneration(deps)
    expect(deps.collectShortcut).not.toHaveBeenCalled()
    expect(file.warnings[0]).toContain("SHORTCUT_API_TOKEN")
    expect(file.activityMetrics.some((m) => m.source === "Shortcut")).toBe(
      false,
    )
  })

  it("writes a valid file with no candidates and a warning when there is no data", async () => {
    const deps = {
      ...base(),
      env: {},
      cfg: cfg({ githubAccounts: [] }),
    }
    const file = await runGeneration(deps)
    expect(file.candidates).toEqual([])
    expect(file.warnings.length).toBeGreaterThanOrEqual(2)
    expect(await readCandidates(paths.candidates)).toEqual(file)
  })

  it("logs only counts and warnings, never titles, bodies, tokens or model text", async () => {
    const lines: string[] = []
    const draft = fakeDraft((i) => {
      if (i.theme === "work-org/api")
        throw new Error(`boom ${SC_TOKEN} ${GH_TOKEN}`)
      return [cand(i.theme, "SECRET-LLM-TEXT")]
    })
    await runGeneration({ ...base(), draft, log: (l) => lines.push(l) })
    const out = lines.join("\n")
    for (const secret of [
      "SECRET-STORY-TITLE",
      "SECRET-STORY-BODY",
      "SECRET-PR-TITLE",
      "SECRET-PR-BODY",
      "SECRET-LLM-TEXT",
      SC_TOKEN,
      GH_TOKEN,
    ]) {
      expect(out).not.toContain(secret)
    }
    expect(out).toContain("Stories completed = 1")
    expect(out).toContain("Candidates written: 1")
    expect(out).toContain("Warning: Drafting failed")
  })

  it("does not store a token in the file's warnings either", async () => {
    const draft = fakeDraft(() => {
      throw new Error(`boom ${SC_TOKEN}`)
    })
    await runGeneration({ ...base(), draft })
    expect(await readFile(paths.candidates, "utf8")).not.toContain(SC_TOKEN)
  })
})
