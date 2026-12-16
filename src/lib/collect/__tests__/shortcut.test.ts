import { describe, expect, it, vi } from "vitest"
import { type ShortcutStory, collectShortcut, groupStories } from "../shortcut"

const BASE = "https://api.app.shortcut.com"
const TOKEN = "sc_tok_ABC123SECRET"
const SEARCH = `/api/v3/search/stories?query=${encodeURIComponent("owner:jane is:done")}&page_size=25&detail=full`

type Route = unknown | ((init?: RequestInit) => Response)

function fakeFetch(routes: Record<string, Route>) {
  const calls: { url: string; init?: RequestInit }[] = []
  const f = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    calls.push({ url, init })
    const route = routes[url]
    if (route === undefined) return new Response("not routed", { status: 404 })
    if (typeof route === "function") return route(init)
    return new Response(JSON.stringify(route), { status: 200 })
  })
  return { f: f as unknown as typeof fetch, calls }
}

const story = (over: Record<string, unknown> = {}) => ({
  id: 1,
  name: "Story",
  story_type: "feature",
  estimate: 2,
  completed_at: "2025-07-10T10:00:00Z",
  description: "desc",
  epic_id: null,
  labels: [],
  branches: [],
  ...over,
})

describe("collectShortcut", () => {
  it("follows next across pages and computes totals", async () => {
    const { f, calls } = fakeFetch({
      [`${BASE}/api/v3/member`]: { mention_name: "jane" },
      [`${BASE}${SEARCH}`]: {
        data: [
          story({ id: 1, estimate: 3, story_type: "feature" }),
          story({
            id: 2,
            estimate: null,
            story_type: "bug",
            completed_at: "2025-08-01T00:00:00Z",
          }),
        ],
        next: "/api/v3/search/stories?page=2",
        total: 3,
      },
      [`${BASE}/api/v3/search/stories?page=2`]: {
        data: [
          story({
            id: 3,
            estimate: 5,
            story_type: "feature",
            completed_at: "2025-06-01T00:00:00Z",
          }),
        ],
        next: null,
        total: 3,
      },
    })
    const out = await collectShortcut("tok", f)
    expect(out.stories.map((s) => s.id)).toEqual([1, 2, 3])
    expect(out.total).toBe(3)
    expect(out.points).toBe(8)
    expect(out.byType).toEqual({ feature: 2, bug: 1 })
    expect(out.firstCompletedAt).toBe("2025-06-01T00:00:00Z")
    expect(out.lastCompletedAt).toBe("2025-08-01T00:00:00Z")
    expect(
      calls.every(
        (c) => new Headers(c.init?.headers).get("Shortcut-Token") === "tok",
      ),
    ).toBe(true)
    expect(out.stories[1].estimate).toBeNull()
  })

  it("collects PR urls, labels and the epic name", async () => {
    const { f, calls } = fakeFetch({
      [`${BASE}/api/v3/member`]: { mention_name: "jane" },
      [`${BASE}${SEARCH}`]: {
        data: [
          story({
            epic_id: 7,
            labels: [{ name: "payments" }, { name: "backend" }],
            branches: [
              {
                pull_requests: [
                  { url: "https://github.com/o/r/pull/1" },
                  { url: "https://github.com/o/r/pull/2" },
                ],
              },
              { pull_requests: [{ url: "https://github.com/o/r/pull/1" }] },
              {},
            ],
          }),
        ],
        next: null,
        total: 1,
      },
      [`${BASE}/api/v3/epics`]: [
        { id: 7, name: "Checkout revamp" },
        { id: 8, name: "Other" },
      ],
    })
    const [s] = (await collectShortcut("tok", f)).stories
    expect(s.epic).toBe("Checkout revamp")
    expect(s.labels).toEqual(["payments", "backend"])
    expect(s.prUrls).toEqual([
      "https://github.com/o/r/pull/1",
      "https://github.com/o/r/pull/2",
    ])
    expect(calls.filter((c) => c.url.endsWith("/api/v3/epics"))).toHaveLength(1)
  })

  it("sets epic to null when the epic is unknown", async () => {
    const { f } = fakeFetch({
      [`${BASE}/api/v3/member`]: { mention_name: "jane" },
      [`${BASE}${SEARCH}`]: {
        data: [story({ epic_id: 99 })],
        next: null,
        total: 1,
      },
      [`${BASE}/api/v3/epics`]: [{ id: 7, name: "Other" }],
    })
    expect((await collectShortcut("tok", f)).stories[0].epic).toBeNull()
  })

  it("throws a Shortcut auth error on 401", async () => {
    const { f } = fakeFetch({
      [`${BASE}/api/v3/member`]: () => new Response("nope", { status: 401 }),
    })
    await expect(collectShortcut("bad", f)).rejects.toThrow(
      /Shortcut auth failed/,
    )
  })

  it("throws an auth error when the search call returns 401", async () => {
    const { f } = fakeFetch({
      [`${BASE}/api/v3/member`]: { mention_name: "jane" },
      [`${BASE}${SEARCH}`]: () => new Response("", { status: 401 }),
    })
    await expect(collectShortcut("bad", f)).rejects.toThrow(
      /Shortcut auth failed/,
    )
  })

  it("throws a generic error for other failures without leaking the body or token", async () => {
    const { f } = fakeFetch({
      [`${BASE}/api/v3/member`]: { mention_name: "jane" },
      [`${BASE}${SEARCH}`]: () =>
        new Response("story text SECRET-BODY", { status: 500 }),
    })
    const err = await collectShortcut(TOKEN, f).catch((e) => e)
    expect(String(err.message)).toMatch(/500/)
    expect(String(err.message)).not.toContain("SECRET-BODY")
    expect(String(err.message)).not.toContain(TOKEN)
  })

  it("treats a 403 as an auth failure", async () => {
    const { f } = fakeFetch({
      [`${BASE}/api/v3/member`]: () => new Response("", { status: 403 }),
    })
    const err = await collectShortcut(TOKEN, f).catch((e) => e)
    expect(String(err.message)).toMatch(/Shortcut auth failed \(403\)/)
    expect(String(err.message)).not.toContain(TOKEN)
  })

  it("passes redirect: error on every request", async () => {
    const { f, calls } = fakeFetch({
      [`${BASE}/api/v3/member`]: { mention_name: "jane" },
      [`${BASE}${SEARCH}`]: {
        data: [story({ epic_id: 7 })],
        next: null,
        total: 1,
      },
      [`${BASE}/api/v3/epics`]: [{ id: 7, name: "E" }],
    })
    await collectShortcut(TOKEN, f)
    expect(calls.length).toBe(3)
    expect(calls.every((c) => c.init?.redirect === "error")).toBe(true)
  })

  it("throws a fixed message for a non-JSON body, without echoing it or the token", async () => {
    const { f } = fakeFetch({
      [`${BASE}/api/v3/member`]: () =>
        new Response(`<html>boom ${TOKEN} story text</html>`, { status: 200 }),
    })
    const err = await collectShortcut(TOKEN, f).catch((e) => e)
    expect(err.message).toBe("Shortcut returned invalid JSON (status 200)")
  })

  it("does not echo a rejected fetch's message or the token", async () => {
    const f = vi.fn(async () => {
      throw new Error(`connect failed with header ${TOKEN}`)
    }) as unknown as typeof fetch
    const err = await collectShortcut(TOKEN, f).catch((e) => e)
    expect(String(err.message)).toMatch(/network error/)
    expect(String(err.message)).not.toContain(TOKEN)
  })

  it("stops after 500 pages", async () => {
    let pages = 0
    const f = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url === `${BASE}/api/v3/member`) {
        return new Response(JSON.stringify({ mention_name: "jane" }))
      }
      pages++
      return new Response(
        JSON.stringify({
          data: [],
          next: `/api/v3/search/stories?page=${pages + 1}`,
          total: 0,
        }),
      )
    }) as unknown as typeof fetch
    await expect(collectShortcut(TOKEN, f)).rejects.toThrow(
      /exceeded 500 pages/,
    )
    expect(pages).toBe(500)
  })

  it("returns an empty summary for zero stories without fetching epics", async () => {
    const { f, calls } = fakeFetch({
      [`${BASE}/api/v3/member`]: { mention_name: "jane" },
      [`${BASE}${SEARCH}`]: { data: [], next: null, total: 0 },
    })
    expect(await collectShortcut("tok", f)).toEqual({
      stories: [],
      total: 0,
      points: 0,
      byType: {},
      firstCompletedAt: null,
      lastCompletedAt: null,
    })
    expect(calls.some((c) => c.url.endsWith("/epics"))).toBe(false)
  })

  it("throws when the member has no mention_name", async () => {
    const { f } = fakeFetch({ [`${BASE}/api/v3/member`]: { profile: {} } })
    await expect(collectShortcut("tok", f)).rejects.toThrow(/mention_name/)
  })

  it("refuses to follow a next link to another host (token would leak)", async () => {
    const { f, calls } = fakeFetch({
      [`${BASE}/api/v3/member`]: { mention_name: "jane" },
      [`${BASE}${SEARCH}`]: {
        data: [story()],
        next: "https://evil.example.com/steal",
        total: 2,
      },
    })
    await expect(collectShortcut("tok", f)).rejects.toThrow(/unexpected/i)
    expect(calls.some((c) => c.url.includes("evil.example.com"))).toBe(false)
  })

  it("stops on a next link that loops back", async () => {
    const { f } = fakeFetch({
      [`${BASE}/api/v3/member`]: { mention_name: "jane" },
      [`${BASE}${SEARCH}`]: {
        data: [story()],
        next: SEARCH,
        total: 1,
      },
    })
    await expect(collectShortcut("tok", f)).rejects.toThrow(/loop/i)
  })
})

function s(over: Partial<ShortcutStory>): ShortcutStory {
  return {
    id: 1,
    name: "n",
    type: "feature",
    estimate: null,
    completedAt: "2025-07-10T10:00:00Z",
    description: "",
    epic: null,
    labels: [],
    prUrls: [],
    ...over,
  }
}

describe("groupStories", () => {
  it("groups by epic, then first label, then quarter, largest first", () => {
    const groups = groupStories([
      s({ id: 1, epic: "Checkout" }),
      s({ id: 2, epic: "Checkout", labels: ["x"] }),
      s({ id: 3, epic: "Checkout" }),
      s({ id: 4, labels: ["infra", "other"] }),
      s({ id: 5, labels: ["infra"] }),
      s({ id: 6, completedAt: "2025-07-10T10:00:00Z" }),
      s({ id: 7, completedAt: "2025-01-02T00:00:00Z" }),
    ])
    expect(groups.map((g) => [g.label, g.stories.map((x) => x.id)])).toEqual([
      ["Checkout", [1, 2, 3]],
      ["infra", [4, 5]],
      ["2025-Q1", [7]],
      ["2025-Q3", [6]],
    ])
  })

  it("computes quarters at the boundaries", () => {
    const label = (iso: string) =>
      groupStories([s({ completedAt: iso })])[0].label
    expect(label("2025-03-31T23:59:59Z")).toBe("2025-Q1")
    expect(label("2025-04-01T00:00:00Z")).toBe("2025-Q2")
    expect(label("2025-12-31T00:00:00Z")).toBe("2025-Q4")
  })

  it("puts a story with an unusable date into an undated group", () => {
    expect(groupStories([s({ completedAt: "" })])[0].label).toBe("undated")
  })

  it("returns nothing for no stories", () => {
    expect(groupStories([])).toEqual([])
  })
})
