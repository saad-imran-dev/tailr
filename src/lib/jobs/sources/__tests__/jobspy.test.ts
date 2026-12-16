import { afterEach, describe, expect, it, vi } from "vitest"
import { type JobspyQuery, searchJobspy } from "../jobspy"

const QUERY: JobspyQuery = {
  searchTerm: "backend engineer",
  location: "Italy",
  country: "italy",
  remote: false,
  sites: ["indeed"],
  resultsWanted: 3,
  hoursOld: 168,
}

const row = (over: Record<string, unknown> = {}) => ({
  site: "indeed",
  id: "abc",
  job_url: "https://it.indeed.com/viewjob?jk=abc",
  job_url_direct: "https://careers.acme.com/jobs/1",
  title: "Backend Engineer",
  company: "Acme",
  location: "Milan, IT",
  is_remote: false,
  description: "Build services",
  date_posted: "2026-12-01",
  min_amount: 40000,
  max_amount: 55000,
  currency: "EUR",
  ...over,
})

function fakeFetch(res: Response | (() => Response | Promise<Response>)) {
  const calls: { url: string; init?: RequestInit }[] = []
  const f = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ url: String(input), init })
    return typeof res === "function" ? res() : res
  })
  return { f: f as unknown as typeof fetch, calls }
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status })

afterEach(() => {
  vi.unstubAllEnvs()
})

describe("searchJobspy mapping", () => {
  it("maps a row to a RawJob", async () => {
    const { f } = fakeFetch(json({ rows: [row()], errors: [] }))
    const out = await searchJobspy(QUERY, f)
    expect(out.errors).toEqual([])
    expect(out.jobs).toEqual([
      {
        source: "jobspy_indeed",
        externalId: "indeed:abc",
        url: "https://it.indeed.com/viewjob?jk=abc",
        applyUrl: "https://careers.acme.com/jobs/1",
        company: "Acme",
        title: "Backend Engineer",
        location: "Milan, IT",
        remote: false,
        description: "Build services",
        postedAt: new Date(Date.UTC(2026, 11, 1)),
        salary: { min: 40000, max: 55000, currency: "EUR" },
      },
    ])
  })

  it("gives applyUrl null without job_url_direct (missing, null or empty)", async () => {
    const { f } = fakeFetch(
      json({
        rows: [
          row({ id: "1", job_url_direct: undefined }),
          row({ id: "2", job_url_direct: null }),
          row({ id: "3", job_url_direct: "" }),
        ],
        errors: [],
      }),
    )
    const out = await searchJobspy(QUERY, f)
    expect(out.jobs.map((j) => j.applyUrl)).toEqual([null, null, null])
  })

  it("uses the row's own site for source and externalId", async () => {
    const { f } = fakeFetch(
      json({
        rows: [
          row({ site: "linkedin", id: "li-9" }),
          row({ site: "glassdoor", id: 77 }),
        ],
        errors: [],
      }),
    )
    const out = await searchJobspy(
      { ...QUERY, sites: ["linkedin", "glassdoor"] },
      f,
    )
    expect(out.jobs.map((j) => [j.source, j.externalId])).toEqual([
      ["jobspy_linkedin", "linkedin:li-9"],
      ["jobspy_glassdoor", "glassdoor:77"],
    ])
  })

  it("handles missing optional fields", async () => {
    const { f } = fakeFetch(
      json({
        rows: [
          row({
            location: null,
            is_remote: null,
            description: null,
            date_posted: null,
            min_amount: null,
            max_amount: null,
            currency: null,
          }),
        ],
        errors: [],
      }),
    )
    const [job] = (await searchJobspy(QUERY, f)).jobs
    expect(job).toMatchObject({
      location: null,
      remote: null,
      description: "",
      postedAt: null,
      salary: null,
    })
  })

  it("keeps a salary with only one bound", async () => {
    const { f } = fakeFetch(
      json({
        rows: [row({ min_amount: 30000, max_amount: null, currency: "EUR" })],
        errors: [],
      }),
    )
    expect((await searchJobspy(QUERY, f)).jobs[0].salary).toEqual({
      min: 30000,
      max: null,
      currency: "EUR",
    })
  })

  it("reads date strings with a time and ignores unreadable ones", async () => {
    const { f } = fakeFetch(
      json({
        rows: [
          row({ id: "1", date_posted: "2026-12-01T10:30:00" }),
          row({ id: "2", date_posted: "not a date" }),
        ],
        errors: [],
      }),
    )
    const jobs = (await searchJobspy(QUERY, f)).jobs
    expect(jobs[0].postedAt).toBeInstanceOf(Date)
    expect(jobs[1].postedAt).toBeNull()
  })

  it("skips rows with no id and counts them once", async () => {
    const { f } = fakeFetch(
      json({
        rows: [
          row({ id: "ok" }),
          row({ id: null }),
          row({ id: "" }),
          { site: "indeed" },
        ],
        errors: [],
      }),
    )
    const out = await searchJobspy(QUERY, f)
    expect(out.jobs.map((j) => j.externalId)).toEqual(["indeed:ok"])
    expect(out.errors).toEqual(["jobspy: 3 jobs skipped (missing id)"])
  })

  it("skips rows with no site or no url", async () => {
    const { f } = fakeFetch(
      json({
        rows: [
          row({ id: "a", site: undefined }),
          row({ id: "b", job_url: "" }),
          row({ id: "c" }),
        ],
        errors: [],
      }),
    )
    const out = await searchJobspy(QUERY, f)
    expect(out.jobs.map((j) => j.externalId)).toEqual(["indeed:c"])
    expect(out.errors).toHaveLength(1)
  })

  it("passes the sidecar's errors through alongside the rows", async () => {
    const { f } = fakeFetch(
      json({
        rows: [row()],
        errors: [
          "linkedin: rate limited (429), gave up after one retry",
          42,
          "",
        ],
      }),
    )
    const out = await searchJobspy(QUERY, f)
    expect(out.jobs).toHaveLength(1)
    expect(out.errors).toEqual([
      "linkedin: rate limited (429), gave up after one retry",
    ])
  })
})

describe("searchJobspy request", () => {
  it("POSTs the query as snake_case JSON to /search on the default sidecar", async () => {
    const { f, calls } = fakeFetch(json({ rows: [], errors: [] }))
    await searchJobspy(
      { ...QUERY, remote: true, sites: ["indeed", "linkedin"] },
      f,
    )
    expect(calls).toHaveLength(1)
    expect(calls[0].url).toBe("http://localhost:8099/search")
    expect(calls[0].init?.method).toBe("POST")
    expect(new Headers(calls[0].init?.headers).get("content-type")).toBe(
      "application/json",
    )
    expect(JSON.parse(String(calls[0].init?.body))).toEqual({
      search_term: "backend engineer",
      location: "Italy",
      country: "italy",
      remote: true,
      sites: ["indeed", "linkedin"],
      results_wanted: 3,
      hours_old: 168,
    })
  })

  it("uses a custom base URL, ignoring a trailing slash", async () => {
    const { f, calls } = fakeFetch(json({ rows: [], errors: [] }))
    await searchJobspy(QUERY, f, "http://jobspy.internal:9000/")
    expect(calls[0].url).toBe("http://jobspy.internal:9000/search")
  })

  it("falls back to JOBSPY_URL from the environment", async () => {
    vi.stubEnv("JOBSPY_URL", "http://sidecar:8099")
    const { f, calls } = fakeFetch(json({ rows: [], errors: [] }))
    await searchJobspy(QUERY, f)
    expect(calls[0].url).toBe("http://sidecar:8099/search")
  })

  it("sends an abort signal for the 330 second timeout", async () => {
    const { f, calls } = fakeFetch(json({ rows: [], errors: [] }))
    await searchJobspy(QUERY, f)
    expect(calls[0].init?.signal).toBeInstanceOf(AbortSignal)
  })
})

describe("searchJobspy never throws", () => {
  it("returns an error entry when fetch rejects (sidecar down)", async () => {
    const f = vi.fn(async () => {
      throw new TypeError("fetch failed")
    }) as unknown as typeof fetch
    const out = await searchJobspy(QUERY, f)
    expect(out.jobs).toEqual([])
    expect(out.errors).toHaveLength(1)
    expect(out.errors[0]).toContain("fetch failed")
  })

  it("returns a timeout entry for a TimeoutError", async () => {
    const f = vi.fn(async () => {
      throw new DOMException("timed out", "TimeoutError")
    }) as unknown as typeof fetch
    const out = await searchJobspy(QUERY, f)
    expect(out.errors).toEqual(["jobspy: timed out after 330s"])
  })

  it.each([400, 404, 422, 500, 502, 503])(
    "returns an error entry for a %i without the body",
    async (status) => {
      const { f } = fakeFetch(
        new Response("SECRET-BODY-TEXT job description", { status }),
      )
      const out = await searchJobspy(QUERY, f)
      expect(out.jobs).toEqual([])
      expect(out.errors).toHaveLength(1)
      expect(out.errors[0]).toContain(String(status))
      expect(out.errors[0]).not.toContain("SECRET-BODY-TEXT")
    },
  )

  it("returns an error entry for invalid JSON without echoing it", async () => {
    const { f } = fakeFetch(
      new Response("<html>SECRET-BODY-TEXT</html>", { status: 200 }),
    )
    const out = await searchJobspy(QUERY, f)
    expect(out.jobs).toEqual([])
    expect(out.errors).toEqual(["jobspy: response was not valid JSON"])
  })

  it.each([
    null,
    [],
    "text",
    { rows: "nope", errors: [] },
    { rows: [], errors: "nope" },
    {},
  ])("returns an error entry for an unexpected shape %j", async (body) => {
    const { f } = fakeFetch(json(body))
    const out = await searchJobspy(QUERY, f)
    expect(out.jobs).toEqual([])
    expect(out.errors[0]).toContain("unexpected response")
  })

  it("returns an error entry when reading the body fails", async () => {
    const { f } = fakeFetch(() => {
      const res = new Response("{}", { status: 200 })
      res.text = async () => {
        throw new Error("stream broke")
      }
      return res
    })
    const out = await searchJobspy(QUERY, f)
    expect(out.jobs).toEqual([])
    expect(out.errors).toHaveLength(1)
  })
})
