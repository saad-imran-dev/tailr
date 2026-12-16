export type ShortcutStory = {
  id: number
  name: string
  type: string
  estimate: number | null
  completedAt: string
  description: string
  epic: string | null
  labels: string[]
  prUrls: string[]
}

export type ShortcutSummary = {
  stories: ShortcutStory[]
  total: number
  points: number
  byType: Record<string, number>
  firstCompletedAt: string | null
  lastCompletedAt: string | null
}

const BASE = "https://api.app.shortcut.com"
const MAX_PAGES = 500

type ApiStory = {
  id: number
  name?: string
  story_type?: string
  estimate?: number | null
  completed_at?: string | null
  completed_at_override?: string | null
  description?: string | null
  epic_id?: number | null
  labels?: { name: string }[]
  branches?: { pull_requests?: { url?: string }[] }[]
}

type SearchPage = { data: ApiStory[]; next?: string | null }

// Error messages carry the status and path only: never the response body
// (story text), never the token, and never a parser or network error message
// (a SyntaxError can echo a body snippet). Redirects are refused because the
// token is a custom header, which fetch keeps across cross-origin redirects.
async function getJson<T>(
  f: typeof fetch,
  token: string,
  url: string,
): Promise<T> {
  const path = new URL(url).pathname
  let res: Response
  try {
    res = await f(url, {
      headers: { "Shortcut-Token": token, "Content-Type": "application/json" },
      redirect: "error",
    })
  } catch {
    throw new Error(`Shortcut request failed (network error) for ${path}`)
  }
  if (res.status === 401 || res.status === 403) {
    throw new Error(`Shortcut auth failed (${res.status})`)
  }
  if (!res.ok) {
    throw new Error(`Shortcut request failed (${res.status}) for ${path}`)
  }
  try {
    return JSON.parse(await res.text()) as T
  } catch {
    throw new Error(`Shortcut returned invalid JSON (status ${res.status})`)
  }
}

function toStory(s: ApiStory, epics: Map<number, string>): ShortcutStory {
  const prUrls = new Set<string>()
  for (const branch of s.branches ?? []) {
    for (const pr of branch.pull_requests ?? []) {
      if (pr.url) prUrls.add(pr.url)
    }
  }
  return {
    id: s.id,
    name: s.name ?? "",
    type: s.story_type ?? "unknown",
    estimate: s.estimate ?? null,
    completedAt: s.completed_at ?? s.completed_at_override ?? "",
    description: s.description ?? "",
    epic: s.epic_id != null ? (epics.get(s.epic_id) ?? null) : null,
    labels: (s.labels ?? []).map((l) => l.name),
    prUrls: [...prUrls],
  }
}

export async function collectShortcut(
  token: string,
  f: typeof fetch = fetch,
): Promise<ShortcutSummary> {
  const member = await getJson<{ mention_name?: string }>(
    f,
    token,
    `${BASE}/api/v3/member`,
  )
  if (!member.mention_name) {
    throw new Error("Shortcut member has no mention_name")
  }

  const query = encodeURIComponent(`owner:${member.mention_name} is:done`)
  let url: string | null =
    `${BASE}/api/v3/search/stories?query=${query}&page_size=25&detail=full`

  const raw: ApiStory[] = []
  const seen = new Set<string>()
  while (url) {
    if (seen.has(url)) throw new Error("Shortcut pagination loop detected")
    if (seen.size >= MAX_PAGES) {
      throw new Error(`Shortcut pagination exceeded ${MAX_PAGES} pages`)
    }
    seen.add(url)
    const page: SearchPage = await getJson<SearchPage>(f, token, url)
    raw.push(...page.data)
    if (page.next) {
      const nextUrl: URL = new URL(page.next, BASE)
      // The token goes with every request, so never follow another origin.
      if (nextUrl.origin !== BASE) {
        throw new Error("Shortcut returned an unexpected next link")
      }
      url = nextUrl.toString()
    } else {
      url = null
    }
  }

  const epics = new Map<number, string>()
  if (raw.some((s) => s.epic_id != null)) {
    const list = await getJson<{ id: number; name: string }[]>(
      f,
      token,
      `${BASE}/api/v3/epics`,
    )
    for (const e of list) epics.set(e.id, e.name)
  }

  const stories = raw.map((s) => toStory(s, epics))
  const byType: Record<string, number> = {}
  let points = 0
  for (const s of stories) {
    byType[s.type] = (byType[s.type] ?? 0) + 1
    points += s.estimate ?? 0
  }

  const dated = stories
    .map((s) => s.completedAt)
    .filter((d) => d && !Number.isNaN(Date.parse(d)))
    .sort((a, b) => Date.parse(a) - Date.parse(b))

  return {
    stories,
    total: stories.length,
    points,
    byType,
    firstCompletedAt: dated[0] ?? null,
    lastCompletedAt: dated.at(-1) ?? null,
  }
}

function groupLabel(s: ShortcutStory): string {
  if (s.epic) return s.epic
  if (s.labels[0]) return s.labels[0]
  const t = Date.parse(s.completedAt)
  if (Number.isNaN(t)) return "undated"
  const d = new Date(t)
  return `${d.getUTCFullYear()}-Q${Math.floor(d.getUTCMonth() / 3) + 1}`
}

export function groupStories(
  stories: ShortcutStory[],
): { label: string; stories: ShortcutStory[] }[] {
  const groups = new Map<string, ShortcutStory[]>()
  for (const s of stories) {
    const label = groupLabel(s)
    const list = groups.get(label)
    if (list) list.push(s)
    else groups.set(label, [s])
  }
  return [...groups.entries()]
    .map(([label, list]) => ({ label, stories: list }))
    .sort(
      (a, b) =>
        b.stories.length - a.stories.length || a.label.localeCompare(b.label),
    )
}
