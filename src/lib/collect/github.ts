export class GithubRateLimitError extends Error {
  resetAt: Date

  constructor(resetAt: Date) {
    super(`GitHub rate limit reached; resets at ${resetAt.toISOString()}`)
    this.name = "GithubRateLimitError"
    this.resetAt = resetAt
  }
}

export type PrStat = {
  repo: string
  number: number
  title: string
  body: string
  mergedAt: string
  additions: number
  deletions: number
  changedFiles: number
  isOrg: boolean
}

export type RepoStat = {
  fullName: string
  description: string | null
  languages: string[]
  stars: number
  isOrg: boolean
}

export type GithubSummary = {
  login: string
  prs: PrStat[]
  repos: RepoStat[]
  totals: {
    mergedPrs: number
    additions: number
    deletions: number
    repos: number
  }
}

const API = "https://api.github.com"
const BODY_MAX = 600
const CONCURRENCY = 4
const SEARCH_PAGE_SIZE = 100
const MAX_SEARCH_PAGES = 10 // the search API caps a query at 1,000 results
const MAX_REPO_PAGES = 20

const LOGIN_RE = /^[A-Za-z0-9-]+$/
const SEGMENT_RE = /^[A-Za-z0-9_.][A-Za-z0-9_.-]*$/
const RATE_LIMIT_FALLBACK_MS = 60_000

// owner/name, two segments, no "." or ".." and no leading "-" (it would also
// read as a flag). Names like ".github" are real, so a leading "." is allowed.
function isSafeRepo(full: string): boolean {
  const parts = full.split("/")
  return (
    parts.length === 2 &&
    parts.every((p) => p !== "." && p !== ".." && SEGMENT_RE.test(p))
  )
}

type Search = {
  total_count?: number
  items?: {
    number: number
    title?: string
    body?: string | null
    repository_url?: string
    closed_at?: string | null
    pull_request?: { merged_at?: string | null }
  }[]
}

type RepoInfo = {
  fork?: boolean
  full_name?: string
  description?: string | null
  stargazers_count?: number
}

type PullInfo = {
  additions?: number
  deletions?: number
  changed_files?: number
  merged_at?: string | null
}

// Errors carry the status and path only: never the response body (it may hold
// private PR text), never the token, and never a parser or network error
// message (a SyntaxError can echo a body snippet). Pagination uses page numbers
// on fixed api.github.com URLs, so no server-supplied link is ever followed,
// and redirects are refused as a second line of defence.
async function request(
  f: typeof fetch,
  token: string | undefined,
  url: string,
  allow404 = false,
): Promise<unknown | null> {
  const headers: Record<string, string> = {
    Accept: "application/vnd.github+json",
    "X-GitHub-Api-Version": "2022-11-28",
  }
  if (token) headers.Authorization = `Bearer ${token}`
  const path = new URL(url).pathname

  let res: Response
  try {
    res = await f(url, { headers, redirect: "error" })
  } catch {
    throw new Error(`GitHub request failed (network error) for ${path}`)
  }

  if (res.status === 403 || res.status === 429) {
    const retryAfter = res.headers.get("retry-after")
    if (res.headers.get("x-ratelimit-remaining") === "0") {
      const reset = res.headers.get("x-ratelimit-reset")
      const epoch = reset === null ? Number.NaN : Number(reset)
      throw new GithubRateLimitError(
        Number.isFinite(epoch)
          ? new Date(epoch * 1000)
          : new Date(Date.now() + RATE_LIMIT_FALLBACK_MS),
      )
    }
    // Secondary rate limits arrive with retry-after and a non-zero remaining.
    if (retryAfter !== null) {
      const seconds = Number(retryAfter)
      throw new GithubRateLimitError(
        new Date(
          Date.now() +
            (Number.isFinite(seconds)
              ? seconds * 1000
              : RATE_LIMIT_FALLBACK_MS),
        ),
      )
    }
  }
  if (res.status === 401) throw new Error("GitHub auth failed (401)")
  if (res.status === 404 && allow404) return null
  if (!res.ok) {
    throw new Error(`GitHub request failed (${res.status}) for ${path}`)
  }
  try {
    return JSON.parse(await res.text())
  } catch {
    throw new Error(`GitHub returned invalid JSON (status ${res.status})`)
  }
}

// Stops handing out work after the first failure and rejects with that error
// once the calls already in flight have settled.
async function mapPool<T, R>(
  items: T[],
  limit: number,
  fn: (item: T) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length)
  let next = 0
  let failed = false
  let firstError: unknown
  const workers = Array.from(
    { length: Math.min(limit, items.length) },
    async () => {
      while (!failed && next < items.length) {
        const i = next++
        try {
          results[i] = await fn(items[i])
        } catch (err) {
          if (!failed) {
            failed = true
            firstError = err
          }
          return
        }
      }
    },
  )
  await Promise.all(workers)
  if (failed) throw firstError
  return results
}

export async function collectGithub(
  account: { login?: string; token?: string },
  f: typeof fetch = fetch,
): Promise<GithubSummary> {
  const { token } = account
  const get = (url: string) => request(f, token, url)
  const getOrNull = (url: string) => request(f, token, url, true)

  let login: string
  let createdAt: string | undefined
  let orgLogins: string[] = []
  if (token) {
    const me = (await get(`${API}/user`)) as {
      login: string
      created_at?: string
    }
    login = me.login
    createdAt = me.created_at
    const orgs = (await get(`${API}/user/orgs`)) as { login: string }[]
    orgLogins = orgs.map((o) => o.login)
  } else {
    if (!account.login)
      throw new Error("A GitHub login is required without a token")
    login = account.login
  }
  if (!LOGIN_RE.test(login)) throw new Error("Invalid GitHub login")
  if (!token) {
    const me = (await get(`${API}/users/${login}`)) as { created_at?: string }
    createdAt = me.created_at
    const orgs = (await get(`${API}/users/${login}/orgs`)) as {
      login: string
    }[]
    orgLogins = orgs.map((o) => o.login)
  }
  const createdYear = createdAt
    ? new Date(createdAt).getUTCFullYear()
    : Number.NaN
  if (Number.isNaN(createdYear)) {
    throw new Error("Could not read the GitHub account creation date")
  }

  const owners = new Set([login, ...orgLogins].map((o) => o.toLowerCase()))
  const personal = login.toLowerCase()

  // One search per calendar year, paged until a short page.
  type Found = { repo: string; item: NonNullable<Search["items"]>[number] }
  const found: Found[] = []
  for (let year = createdYear; year <= new Date().getUTCFullYear(); year++) {
    for (let page = 1; page <= MAX_SEARCH_PAGES; page++) {
      const q = `author:${login}+type:pr+is:merged+merged:${year}-01-01..${year}-12-31`
      const res = (await get(
        `${API}/search/issues?q=${q}&per_page=${SEARCH_PAGE_SIZE}&page=${page}`,
      )) as Search
      const items = res.items ?? []
      // Past 1,000 results per query the search API silently drops the rest.
      if (
        (res.total_count ?? 0) > MAX_SEARCH_PAGES * SEARCH_PAGE_SIZE ||
        (page === MAX_SEARCH_PAGES && items.length === SEARCH_PAGE_SIZE)
      ) {
        throw new Error(`more than 1000 merged PRs in ${year}`)
      }
      for (const item of items) {
        const prefix = `${API}/repos/`
        if (!item.repository_url?.startsWith(prefix)) continue
        const repo = item.repository_url.slice(prefix.length)
        if (!isSafeRepo(repo)) continue
        if (!owners.has(repo.split("/")[0].toLowerCase())) continue
        found.push({ repo, item })
      }
      if (items.length < SEARCH_PAGE_SIZE) break
    }
  }

  // Repo details once per repo: fork check plus description and stars.
  const repoNames = [...new Set(found.map((x) => x.repo))]
  const infos = await mapPool(repoNames, CONCURRENCY, async (r) => {
    const info = (await getOrNull(`${API}/repos/${r}`)) as RepoInfo | null
    return [r, info] as const
  })
  const keptRepos = new Map<string, RepoInfo>()
  for (const [r, info] of infos) {
    if (info && !info.fork) keptRepos.set(r, info)
  }

  const candidates = found.filter((x) => keptRepos.has(x.repo))
  const seenPr = new Set<string>()
  const unique = candidates.filter((x) => {
    const key = `${x.repo}#${x.item.number}`
    if (seenPr.has(key)) return false
    seenPr.add(key)
    return true
  })

  const details = await mapPool(unique, CONCURRENCY, async ({ repo, item }) => {
    const pull = (await getOrNull(
      `${API}/repos/${repo}/pulls/${item.number}`,
    )) as PullInfo | null
    if (!pull) return null
    const pr: PrStat = {
      repo,
      number: item.number,
      title: item.title ?? "",
      body: (item.body ?? "").slice(0, BODY_MAX),
      mergedAt:
        pull.merged_at ?? item.pull_request?.merged_at ?? item.closed_at ?? "",
      additions: pull.additions ?? 0,
      deletions: pull.deletions ?? 0,
      changedFiles: pull.changed_files ?? 0,
      isOrg: repo.split("/")[0].toLowerCase() !== personal,
    }
    return pr
  })
  const prs = details
    .filter((p): p is PrStat => p !== null)
    .sort((a, b) => Date.parse(a.mergedAt) - Date.parse(b.mergedAt))

  // Repos: those with kept PRs, plus every non-fork public repo of the account.
  const repoMeta = new Map<string, RepoInfo>()
  for (const pr of prs) repoMeta.set(pr.repo, keptRepos.get(pr.repo) ?? {})
  for (let page = 1; page <= MAX_REPO_PAGES; page++) {
    const list = (await get(
      `${API}/users/${login}/repos?type=owner&per_page=100&page=${page}`,
    )) as RepoInfo[]
    for (const r of list) {
      if (r.fork || !r.full_name || !isSafeRepo(r.full_name)) continue
      if (!repoMeta.has(r.full_name)) repoMeta.set(r.full_name, r)
    }
    if (list.length < 100) break
  }

  const repos = await mapPool(
    [...repoMeta.entries()],
    CONCURRENCY,
    async ([name, info]) => {
      const langs = (await getOrNull(
        `${API}/repos/${name}/languages`,
      )) as Record<string, number> | null
      const stat: RepoStat = {
        fullName: name,
        description: info.description ?? null,
        languages: Object.keys(langs ?? {}),
        stars: info.stargazers_count ?? 0,
        isOrg: name.split("/")[0].toLowerCase() !== personal,
      }
      return stat
    },
  )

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
