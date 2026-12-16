import { describe, expect, it, vi } from "vitest"
import { GithubRateLimitError, collectGithub } from "../github"

const API = "https://api.github.com"
const YEAR = new Date().getUTCFullYear()
const TOKEN = "ghp_ABC123SECRET"

type Handler = (url: string) => Response | object | null | undefined

function fakeFetch(handler: Handler) {
  const calls: { url: string; init?: RequestInit }[] = []
  const f = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    calls.push({ url, init })
    const out = handler(url)
    if (out instanceof Response) return out
    if (out === null || out === undefined) {
      return new Response("not routed", { status: 404 })
    }
    return new Response(JSON.stringify(out), { status: 200 })
  })
  return { f: f as unknown as typeof fetch, calls }
}

const searchUrl = (login: string, year: number, page = 1) =>
  `${API}/search/issues?q=author:${login}+type:pr+is:merged+merged:${year}-01-01..${year}-12-31&per_page=100&page=${page}`

const item = (
  repo: string,
  number: number,
  over: Record<string, unknown> = {},
) => ({
  number,
  title: `PR ${number}`,
  body: "body",
  repository_url: `${API}/repos/${repo}`,
  pull_request: { merged_at: `${YEAR}-02-01T00:00:00Z` },
  ...over,
})

const base =
  (extra: Handler = () => null): Handler =>
  (url) => {
    if (url === `${API}/user`) {
      return { login: "me", created_at: `${YEAR}-01-05T00:00:00Z` }
    }
    if (url === `${API}/user/orgs`) return [{ login: "my-org" }]
    if (url.startsWith(`${API}/users/me/repos`)) return []
    const m =
      /^https:\/\/api\.github\.com\/repos\/([^/]+\/[^/]+)\/pulls\/(\d+)$/.exec(
        url,
      )
    if (m) {
      return {
        additions: 10,
        deletions: 4,
        changed_files: 2,
        merged_at: `${YEAR}-02-01T00:00:00Z`,
      }
    }
    const lang = /\/repos\/[^/]+\/[^/]+\/languages$/.test(url)
    if (lang) return { TypeScript: 900, CSS: 100 }
    const repo = /\/repos\/([^/]+\/[^/]+)$/.exec(url)
    if (repo) {
      return {
        full_name: repo[1],
        fork: false,
        description: "d",
        stargazers_count: 3,
      }
    }
    if (url.startsWith(`${API}/search/issues`))
      return extra(url) ?? { items: [] }
    return extra(url)
  }

// Yields to the event loop n times: lets concurrent work overlap or run away
// without waiting on the clock.
const ticks = async (n: number) => {
  for (let i = 0; i < n; i++) await new Promise((r) => setImmediate(r))
}

describe("collectGithub", () => {
  it("issues one search per year from account creation and combines them", async () => {
    const { f, calls } = fakeFetch((url) => {
      if (url === `${API}/user`) {
        return { login: "me", created_at: `${YEAR - 1}-06-01T00:00:00Z` }
      }
      if (url === searchUrl("me", YEAR - 1)) {
        return {
          items: [
            item("me/a", 1, {
              pull_request: { merged_at: `${YEAR - 1}-07-01T00:00:00Z` },
            }),
          ],
        }
      }
      if (url === searchUrl("me", YEAR)) return { items: [item("me/a", 2)] }
      return base()(url)
    })
    const out = await collectGithub({ token: "tok" }, f)
    expect(out.login).toBe("me")
    expect(out.prs.map((p) => p.number)).toEqual([1, 2])
    expect(calls.filter((c) => c.url.includes("/search/issues"))).toHaveLength(
      2,
    )
    expect(out.totals).toEqual({
      mergedPrs: 2,
      additions: 20,
      deletions: 8,
      repos: 1,
    })
    expect(out.prs[0]).toMatchObject({
      repo: "me/a",
      additions: 10,
      deletions: 4,
      changedFiles: 2,
      isOrg: false,
    })
    expect(out.repos).toEqual([
      {
        fullName: "me/a",
        description: "d",
        languages: ["TypeScript", "CSS"],
        stars: 3,
        isOrg: false,
      },
    ])
  })

  it("requests the next page when a page has 100 items", async () => {
    const full = Array.from({ length: 100 }, (_, i) => item("me/a", i + 1))
    const { f, calls } = fakeFetch((url) => {
      if (url === searchUrl("me", YEAR, 1)) return { items: full }
      if (url === searchUrl("me", YEAR, 2))
        return { items: [item("me/a", 101)] }
      return base()(url)
    })
    const out = await collectGithub({ token: "tok" }, f)
    expect(out.prs).toHaveLength(101)
    expect(calls.some((c) => c.url === searchUrl("me", YEAR, 3))).toBe(false)
  })

  it("keeps PRs in org repos (isOrg) and drops other owners", async () => {
    const { f } = fakeFetch((url) => {
      if (url === searchUrl("me", YEAR)) {
        return {
          items: [
            item("me/mine", 1),
            item("my-org/shared", 2),
            item("stranger/lib", 3),
            item("MY-ORG/upper", 4),
          ],
        }
      }
      return base()(url)
    })
    const out = await collectGithub({ token: "tok" }, f)
    expect(out.prs.map((p) => [p.repo, p.isOrg])).toEqual([
      ["me/mine", false],
      ["my-org/shared", true],
      ["MY-ORG/upper", true],
    ])
  })

  it("drops fork repos", async () => {
    const { f, calls } = fakeFetch((url) => {
      if (url === searchUrl("me", YEAR)) {
        return { items: [item("me/forked", 1), item("me/real", 2)] }
      }
      if (url === `${API}/repos/me/forked`) return { fork: true }
      return base()(url)
    })
    const out = await collectGithub({ token: "tok" }, f)
    expect(out.prs.map((p) => p.repo)).toEqual(["me/real"])
    expect(out.repos.map((r) => r.fullName)).toEqual(["me/real"])
    expect(calls.some((c) => c.url.includes("/repos/me/forked/pulls"))).toBe(
      false,
    )
  })

  it("skips a repo or PR that returns 404", async () => {
    const { f } = fakeFetch((url) => {
      if (url === searchUrl("me", YEAR)) {
        return {
          items: [item("me/gone", 1), item("me/ok", 2), item("me/ok", 3)],
        }
      }
      if (url === `${API}/repos/me/gone`)
        return new Response("", { status: 404 })
      if (url === `${API}/repos/me/ok/pulls/3`)
        return new Response("", { status: 404 })
      return base()(url)
    })
    const out = await collectGithub({ token: "tok" }, f)
    expect(out.prs.map((p) => p.number)).toEqual([2])
  })

  it("truncates PR bodies to 600 characters and tolerates null bodies", async () => {
    const { f } = fakeFetch((url) => {
      if (url === searchUrl("me", YEAR)) {
        return {
          items: [
            item("me/a", 1, { body: "x".repeat(2000) }),
            item("me/a", 2, { body: null }),
          ],
        }
      }
      return base()(url)
    })
    const out = await collectGithub({ token: "tok" }, f)
    expect(out.prs[0].body).toHaveLength(600)
    expect(out.prs[1].body).toBe("")
  })

  it("adds every non-fork public repo of the personal account", async () => {
    const { f } = fakeFetch((url) => {
      if (url.startsWith(`${API}/users/me/repos`)) {
        if (url.includes("page=1")) {
          return [
            {
              full_name: "me/pub",
              fork: false,
              description: null,
              stargazers_count: 5,
            },
            {
              full_name: "me/fork",
              fork: true,
              description: null,
              stargazers_count: 0,
            },
          ]
        }
        return []
      }
      return base()(url)
    })
    const out = await collectGithub({ token: "tok" }, f)
    expect(out.repos).toEqual([
      {
        fullName: "me/pub",
        description: null,
        languages: ["TypeScript", "CSS"],
        stars: 5,
        isOrg: false,
      },
    ])
    expect(out.totals.repos).toBe(1)
  })

  it("never requests file contents, blobs or patches", async () => {
    const { f, calls } = fakeFetch((url) => {
      if (url === searchUrl("me", YEAR)) return { items: [item("me/a", 1)] }
      return base()(url)
    })
    await collectGithub({ token: "tok" }, f)
    for (const c of calls) {
      expect(c.url).not.toMatch(
        /\/contents\/|\/git\/blobs\/|\.patch|\.diff|\/files/,
      )
      expect(c.url.startsWith(API)).toBe(true)
      expect(new Headers(c.init?.headers).get("Accept")).not.toMatch(
        /diff|patch/,
      )
    }
  })

  it("sends the token as a Bearer header only when given", async () => {
    const withTok = fakeFetch(base())
    await collectGithub({ token: "tok" }, withTok.f)
    expect(
      new Headers(withTok.calls[0].init?.headers).get("Authorization"),
    ).toBe("Bearer tok")

    const noTok = fakeFetch((url) => {
      if (url === `${API}/users/pub`)
        return { login: "pub", created_at: `${YEAR}-01-01T00:00:00Z` }
      if (url === `${API}/users/pub/orgs`) return []
      if (url.startsWith(`${API}/users/pub/repos`)) return []
      return { items: [] }
    })
    const out = await collectGithub({ login: "pub" }, noTok.f)
    expect(out.login).toBe("pub")
    for (const c of noTok.calls) {
      expect(new Headers(c.init?.headers).get("Authorization")).toBeNull()
    }
  })

  it("requires a login when there is no token and validates it", async () => {
    const { f } = fakeFetch(() => null)
    await expect(collectGithub({}, f)).rejects.toThrow(/login/i)
    await expect(collectGithub({ login: "a/../b" }, f)).rejects.toThrow(
      /login/i,
    )
  })

  it("never puts the token or a response body in an error", async () => {
    const { f } = fakeFetch((url) => {
      if (url === searchUrl("me", YEAR)) {
        return new Response("PRIVATE-BODY", { status: 500 })
      }
      return base()(url)
    })
    const err = await collectGithub({ token: TOKEN }, f).catch((e) => e)
    expect(String(err.message)).toMatch(/500/)
    expect(String(err.message)).not.toContain("PRIVATE-BODY")
    expect(String(err.message)).not.toContain(TOKEN)
  })

  it("throws an auth error on 401", async () => {
    const { f } = fakeFetch(() => new Response("", { status: 401 }))
    await expect(collectGithub({ token: "bad" }, f)).rejects.toThrow(
      /GitHub auth failed/,
    )
  })

  it("ignores a repository_url that is not under the API", async () => {
    const { f, calls } = fakeFetch((url) => {
      if (url === searchUrl("me", YEAR)) {
        return {
          items: [
            item("me/a", 1, {
              repository_url: "https://evil.example.com/repos/me/a",
            }),
            item("me/b", 2, { repository_url: `${API}/repos/me/../../x` }),
          ],
        }
      }
      return base()(url)
    })
    const out = await collectGithub({ token: "tok" }, f)
    expect(out.prs).toEqual([])
    expect(calls.every((c) => c.url.startsWith(API))).toBe(true)
  })

  it("never follows a Link header", async () => {
    const { f, calls } = fakeFetch((url) => {
      if (url === searchUrl("me", YEAR)) {
        return new Response(JSON.stringify({ items: [] }), {
          status: 200,
          headers: { Link: '<https://evil.example.com/x>; rel="next"' },
        })
      }
      return base()(url)
    })
    await collectGithub({ token: "tok" }, f)
    expect(calls.some((c) => c.url.includes("evil.example.com"))).toBe(false)
  })

  it("limits PR detail calls to 4 at a time", async () => {
    let inFlight = 0
    let max = 0
    const items = Array.from({ length: 12 }, (_, i) => item("me/a", i + 1))
    const handler = base((url) =>
      url === searchUrl("me", YEAR) ? { items } : null,
    )
    const f = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      const isPull = /\/pulls\/\d+$/.test(url)
      if (isPull) {
        inFlight++
        max = Math.max(max, inFlight)
        await ticks(3)
        inFlight--
      }
      const out = handler(url) ?? null
      if (out === null) return new Response("", { status: 404 })
      return new Response(JSON.stringify(out), { status: 200 })
    }) as unknown as typeof fetch
    const out = await collectGithub({ token: "tok" }, f)
    expect(out.prs).toHaveLength(12)
    expect(max).toBeGreaterThan(1)
    expect(max).toBeLessThanOrEqual(4)
  })
})

describe("hardening", () => {
  it("passes redirect: error on every request", async () => {
    const { f, calls } = fakeFetch((url) => {
      if (url === searchUrl("me", YEAR)) return { items: [item("me/a", 1)] }
      return base()(url)
    })
    await collectGithub({ token: TOKEN }, f)
    expect(calls.length).toBeGreaterThan(5)
    expect(calls.every((c) => c.init?.redirect === "error")).toBe(true)
  })

  it("throws a fixed message for a non-JSON body without echoing it or the token", async () => {
    const { f } = fakeFetch((url) =>
      url === `${API}/user`
        ? new Response(`<html>${TOKEN} private</html>`, { status: 200 })
        : null,
    )
    const err = await collectGithub({ token: TOKEN }, f).catch((e) => e)
    expect(err.message).toBe("GitHub returned invalid JSON (status 200)")
  })

  it("does not echo a rejected fetch's message or the token", async () => {
    const f = vi.fn(async () => {
      throw new Error(`failed with ${TOKEN}`)
    }) as unknown as typeof fetch
    const err = await collectGithub({ token: TOKEN }, f).catch((e) => e)
    expect(String(err.message)).toMatch(/network error/)
    expect(String(err.message)).not.toContain(TOKEN)
  })

  it("keeps the token out of messages for 401 and 500 too", async () => {
    for (const status of [401, 500]) {
      const { f } = fakeFetch(() => new Response("", { status }))
      const err = await collectGithub({ token: TOKEN }, f).catch((e) => e)
      expect(String(err.message)).not.toContain(TOKEN)
    }
  })

  it("throws instead of truncating when page 10 of a year is full", async () => {
    const full = Array.from({ length: 100 }, (_, i) => item("me/a", i + 1))
    const { f, calls } = fakeFetch((url) => {
      if (url.startsWith(`${API}/search/issues`)) return { items: full }
      return base()(url)
    })
    await expect(collectGithub({ token: TOKEN }, f)).rejects.toThrow(
      `more than 1000 merged PRs in ${YEAR}`,
    )
    const pages = calls.filter((c) => c.url.includes("/search/issues"))
    expect(pages).toHaveLength(10)
    expect(calls.some((c) => c.url.includes("page=11"))).toBe(false)
  })

  it("throws when total_count is above 1000", async () => {
    const { f } = fakeFetch((url) => {
      if (url === searchUrl("me", YEAR))
        return { total_count: 1001, items: [item("me/a", 1)] }
      return base()(url)
    })
    await expect(collectGithub({ token: TOKEN }, f)).rejects.toThrow(
      `more than 1000 merged PRs in ${YEAR}`,
    )
  })

  it("rejects '..', '.' and leading '-' repo segments but accepts .github", async () => {
    const { f, calls } = fakeFetch((url) => {
      if (url === searchUrl("me", YEAR)) {
        return {
          items: [
            item("me/..", 1, { repository_url: `${API}/repos/me/..` }),
            item("me/.", 2, { repository_url: `${API}/repos/me/.` }),
            item("-me/x", 3, { repository_url: `${API}/repos/-me/x` }),
            item("me/-x", 4, { repository_url: `${API}/repos/me/-x` }),
            item("me/.github", 5),
          ],
        }
      }
      return base()(url)
    })
    const out = await collectGithub({ token: TOKEN }, f)
    expect(out.prs.map((p) => p.repo)).toEqual(["me/.github"])
    const requested = calls.map((c) => c.url)
    expect(
      requested.some((u) => /\/repos\/(-|me\/-|me\/\.{1,2}(\/|$))/.test(u)),
    ).toBe(false)
  })

  it("stops dispatching PR detail calls after the first failure and rejects with it", async () => {
    const items = Array.from({ length: 20 }, (_, i) => item("me/a", i + 1))
    const handler = base((url) =>
      url === searchUrl("me", YEAR) ? { items } : null,
    )
    let pulls = 0
    const f = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (/\/pulls\/\d+$/.test(url)) {
        pulls++
        // Only the first call fails; the rest would succeed if they were sent.
        if (pulls === 1) return new Response("", { status: 500 })
        await ticks(3)
        return new Response(
          JSON.stringify({ additions: 1, deletions: 1, changed_files: 1 }),
        )
      }
      const out = handler(url)
      if (out === null || out === undefined)
        return new Response("", { status: 404 })
      return new Response(JSON.stringify(out), { status: 200 })
    }) as unknown as typeof fetch
    const err = await collectGithub({ token: TOKEN }, f).catch((e) => e)
    expect(String(err.message)).toMatch(/\(500\).*pulls/)
    // Give any runaway worker time to keep dispatching before counting.
    await ticks(50)
    expect(pulls).toBeLessThanOrEqual(4)
  })
})

describe("rate limiting", () => {
  it("throws GithubRateLimitError with resetAt from the header", async () => {
    const reset = 1_800_000_000
    const { f } = fakeFetch((url) => {
      if (url === searchUrl("me", YEAR)) {
        return new Response("rate limited", {
          status: 403,
          headers: {
            "x-ratelimit-remaining": "0",
            "x-ratelimit-reset": String(reset),
          },
        })
      }
      return base()(url)
    })
    const err = await collectGithub({ token: TOKEN }, f).catch((e) => e)
    expect(err).toBeInstanceOf(GithubRateLimitError)
    expect(err.resetAt).toEqual(new Date(reset * 1000))
    expect(String(err.message)).not.toContain(TOKEN)
  })

  it("treats a 403 without an exhausted limit as a plain failure", async () => {
    const { f } = fakeFetch((url) => {
      if (url === searchUrl("me", YEAR)) {
        return new Response("", {
          status: 403,
          headers: { "x-ratelimit-remaining": "42" },
        })
      }
      return base()(url)
    })
    const err = await collectGithub({ token: "tok" }, f).catch((e) => e)
    expect(err).not.toBeInstanceOf(GithubRateLimitError)
    expect(String(err.message)).toMatch(/403/)
  })

  it("treats a 429 with an exhausted limit as a rate limit", async () => {
    const reset = 1_800_000_000
    const { f } = fakeFetch((url) => {
      if (url === searchUrl("me", YEAR)) {
        return new Response("", {
          status: 429,
          headers: {
            "x-ratelimit-remaining": "0",
            "x-ratelimit-reset": String(reset),
          },
        })
      }
      return base()(url)
    })
    const err = await collectGithub({ token: TOKEN }, f).catch((e) => e)
    expect(err).toBeInstanceOf(GithubRateLimitError)
    expect(err.resetAt).toEqual(new Date(reset * 1000))
  })

  it("falls back to now + 60 s when the reset header is missing or invalid", async () => {
    vi.useFakeTimers({ toFake: ["Date"] })
    vi.setSystemTime(new Date("2026-06-01T00:00:00Z"))
    try {
      const cases: Record<string, string>[] = [
        { "x-ratelimit-remaining": "0" },
        { "x-ratelimit-remaining": "0", "x-ratelimit-reset": "soon" },
      ]
      for (const headers of cases) {
        const { f } = fakeFetch((url) =>
          url === searchUrl("me", YEAR)
            ? new Response("", { status: 403, headers })
            : base()(url),
        )
        const err = await collectGithub({ token: TOKEN }, f).catch((e) => e)
        expect(err).toBeInstanceOf(GithubRateLimitError)
        expect(err.resetAt).toEqual(new Date("2026-06-01T00:01:00Z"))
      }
    } finally {
      vi.useRealTimers()
    }
  })

  it("treats a 403 with retry-after as a rate limit (secondary limit)", async () => {
    vi.useFakeTimers({ toFake: ["Date"] })
    vi.setSystemTime(new Date("2026-06-01T00:00:00Z"))
    try {
      const { f } = fakeFetch((url) =>
        url === searchUrl("me", YEAR)
          ? new Response("", {
              status: 403,
              headers: { "retry-after": "120", "x-ratelimit-remaining": "42" },
            })
          : base()(url),
      )
      const err = await collectGithub({ token: TOKEN }, f).catch((e) => e)
      expect(err).toBeInstanceOf(GithubRateLimitError)
      expect(err.resetAt).toEqual(new Date("2026-06-01T00:02:00Z"))
    } finally {
      vi.useRealTimers()
    }
  })
})
