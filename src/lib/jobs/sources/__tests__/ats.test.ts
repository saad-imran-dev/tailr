import { readFileSync } from "node:fs"
import { join } from "node:path"
import { describe, expect, it, vi } from "vitest"
import { fetchBoard, htmlToText } from "../ats"

const fixture = (name: string) =>
  JSON.parse(readFileSync(join(__dirname, "../__fixtures__", name), "utf8"))

function fakeFetch(routes: Record<string, unknown | Response>) {
  const calls: { url: string; init?: RequestInit }[] = []
  const f = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    calls.push({ url, init })
    const route = routes[url]
    if (route === undefined) return new Response("nope", { status: 404 })
    if (route instanceof Response) return route
    return new Response(JSON.stringify(route), { status: 200 })
  })
  return { f: f as unknown as typeof fetch, calls }
}

describe("htmlToText", () => {
  it("removes tags, decodes entities and collapses whitespace", () => {
    expect(
      htmlToText(
        "<p>Fish &amp; chips</p>\n\n<ul><li>one</li><li>two&nbsp;three</li></ul>",
      ),
    ).toBe("Fish & chips one two three")
  })

  it("decodes named, decimal and hex entities once", () => {
    expect(
      htmlToText(
        "&lt;b&gt; &quot;x&quot; &#39;y&#39; &#x27;z&#x27; &mdash; &amp;lt;",
      ),
    ).toBe("<b> \"x\" 'y' 'z' — &lt;")
  })

  it("drops script and style contents and keeps words apart at block tags", () => {
    expect(
      htmlToText(
        "<style>p{color:red}</style><script>alert(1)</script><p>a</p><p>b<br>c</p>",
      ),
    ).toBe("a b c")
  })

  it("handles empty input", () => {
    expect(htmlToText("")).toBe("")
  })
})

describe("fetchBoard greenhouse", () => {
  const url =
    "https://boards-api.greenhouse.io/v1/boards/anthropic/jobs?content=true"

  it("maps jobs to RawJobs and decodes the escaped content", async () => {
    const { f, calls } = fakeFetch({ [url]: fixture("greenhouse.json") })
    const out = await fetchBoard(
      { ats: "greenhouse", slug: "anthropic", company: "Anthropic" },
      f,
    )
    expect(out.errors).toEqual([])
    expect(out.jobs).toHaveLength(2)
    const [job] = out.jobs
    expect(job).toMatchObject({
      source: "greenhouse",
      company: "Anthropic",
      title: expect.any(String),
      location: expect.any(String),
    })
    expect(job.externalId).toMatch(/^greenhouse:\d+$/)
    expect(job.url).toMatch(/^https:\/\//)
    expect(job.description).toContain("About Anthropic")
    expect(job.description).not.toMatch(/[<>]|&lt;|&gt;|&quot;/)
    expect(job.postedAt).toBeInstanceOf(Date)
    expect(new Headers(calls[0].init?.headers).get("User-Agent")).toBe(
      "tailr-dev",
    )
  })
})

describe("fetchBoard lever", () => {
  const url = "https://api.lever.co/v0/postings/tinybird?mode=json"

  it("maps jobs and turns createdAt milliseconds into postedAt", async () => {
    const data = fixture("lever.json")
    const { f } = fakeFetch({ [url]: data })
    const out = await fetchBoard(
      { ats: "lever", slug: "tinybird", company: "Tinybird" },
      f,
    )
    expect(out.errors).toEqual([])
    const [job] = out.jobs
    expect(job.source).toBe("lever")
    expect(job.externalId).toBe(`lever:${data[0].id}`)
    expect(job.title).toBe(data[0].text)
    expect(job.url).toBe(data[0].hostedUrl)
    expect(job.applyUrl).toBe(data[0].applyUrl)
    expect(job.postedAt).toEqual(new Date(data[0].createdAt))
    expect(job.description).toContain(data[0].descriptionPlain.slice(0, 40))
    expect(job.remote).toBe(data[0].workplaceType === "remote")
  })

  it("appends list sections and additional text to the description", async () => {
    const { f } = fakeFetch({
      [url]: [
        {
          id: "x",
          text: "Dev",
          hostedUrl: "https://jobs.lever.co/t/x",
          applyUrl: "https://jobs.lever.co/t/x/apply",
          categories: { location: "Rome" },
          descriptionPlain: "Intro",
          lists: [
            {
              text: "Requirements",
              content: "<li>TypeScript</li><li>SQL</li>",
            },
          ],
          additionalPlain: "Benefits here",
          createdAt: 1700000000000,
          salaryRange: {
            min: 50000,
            max: 70000,
            currency: "EUR",
            interval: "per-year-salary",
          },
        },
      ],
    })
    const [job] = (
      await fetchBoard({ ats: "lever", slug: "tinybird", company: "T" }, f)
    ).jobs
    expect(job.description).toContain("Intro")
    expect(job.description).toContain("Requirements TypeScript SQL")
    expect(job.description).toContain("Benefits here")
    expect(job.location).toBe("Rome")
    expect(job.salary).toEqual({ min: 50000, max: 70000, currency: "EUR" })
  })
})

describe("fetchBoard ashby", () => {
  const url =
    "https://api.ashbyhq.com/posting-api/job-board/openai?includeCompensation=true"

  it("maps jobs, remote and yearly salary", async () => {
    const data = fixture("ashby.json")
    const { f } = fakeFetch({ [url]: data })
    const out = await fetchBoard(
      { ats: "ashby", slug: "openai", company: "OpenAI" },
      f,
    )
    expect(out.errors).toEqual([])
    expect(out.jobs).toHaveLength(2)
    const [first] = out.jobs
    expect(first.source).toBe("ashby")
    expect(first.externalId).toBe(`ashby:${data.jobs[0].id}`)
    expect(first.url).toBe(data.jobs[0].jobUrl)
    expect(first.applyUrl).toBe(data.jobs[0].applyUrl)
    expect(first.postedAt).toEqual(new Date(data.jobs[0].publishedAt))
    expect(first.description).toContain("ABOUT THE TEAM")
    expect(first.salary).toEqual({ min: 207000, max: 285000, currency: "USD" })
    // workplaceType wins over isRemote (Ashby marks hybrid roles isRemote: true)
    expect(first.remote).toBe(false)
    expect(out.jobs[1].remote).toBe(true)
  })
})

describe("fetchBoard failures", () => {
  const portal = {
    ats: "greenhouse" as const,
    slug: "nope-co",
    company: "Nope",
  }

  it("returns a slug message for a 404 and does not throw", async () => {
    const { f } = fakeFetch({})
    const out = await fetchBoard(portal, f)
    expect(out.jobs).toEqual([])
    expect(out.errors).toHaveLength(1)
    expect(out.errors[0]).toContain("greenhouse:nope-co")
    expect(out.errors[0]).toMatch(/404/)
  })

  it("returns an error entry for other statuses without the body", async () => {
    const { f } = fakeFetch({
      "https://boards-api.greenhouse.io/v1/boards/nope-co/jobs?content=true":
        new Response("SENSITIVE", { status: 500 }),
    })
    const out = await fetchBoard(portal, f)
    expect(out.errors[0]).toMatch(/500/)
    expect(out.errors[0]).not.toContain("SENSITIVE")
  })

  it("returns an error entry when fetch rejects", async () => {
    const f = vi.fn(async () => {
      throw new Error("offline")
    }) as unknown as typeof fetch
    const out = await fetchBoard(portal, f)
    expect(out.jobs).toEqual([])
    expect(out.errors[0]).toContain("offline")
  })

  it("returns an error entry for a response that is not the expected shape", async () => {
    const { f } = fakeFetch({
      "https://boards-api.greenhouse.io/v1/boards/nope-co/jobs?content=true": {
        unexpected: true,
      },
    })
    const out = await fetchBoard(portal, f)
    expect(out.jobs).toEqual([])
    expect(out.errors[0]).toContain("greenhouse:nope-co")
  })

  it("rejects a slug that could alter the request path", async () => {
    const { f, calls } = fakeFetch({})
    const out = await fetchBoard({ ...portal, slug: "../evil?x=" }, f)
    expect(out.errors[0]).toMatch(/slug/i)
    expect(calls).toHaveLength(0)
  })
})

describe("fetchBoard timeout", () => {
  const portal = { ats: "lever" as const, slug: "acme", company: "Acme" }

  it("passes a 15 second abort signal on every request", async () => {
    const { f, calls } = fakeFetch({
      "https://api.lever.co/v0/postings/acme?mode=json": [],
    })
    await fetchBoard(portal, f)
    const signal = calls[0].init?.signal
    expect(signal).toBeInstanceOf(AbortSignal)
    expect(signal?.aborted).toBe(false)
  })

  it("turns a timeout into an error entry instead of throwing", async () => {
    const f = vi.fn(async () => {
      throw new DOMException(
        "The operation timed out. BODY-SNIPPET",
        "TimeoutError",
      )
    }) as unknown as typeof fetch
    const out = await fetchBoard(portal, f)
    expect(out.jobs).toEqual([])
    expect(out.errors).toEqual(["lever:acme: timed out after 15s"])
  })

  it("treats an AbortError the same way", async () => {
    const f = vi.fn(async () => {
      throw new DOMException("aborted", "AbortError")
    }) as unknown as typeof fetch
    expect((await fetchBoard(portal, f)).errors[0]).toMatch(/timed out/)
  })

  it("turns a timeout while reading the body into an error entry", async () => {
    const f = vi.fn(async () => {
      const res = new Response("{}", { status: 200 })
      res.json = async () => {
        throw new DOMException("timed out", "TimeoutError")
      }
      return res
    }) as unknown as typeof fetch
    const out = await fetchBoard(portal, f)
    expect(out.errors).toEqual(["lever:acme: timed out after 15s"])
  })
})

describe("fetchBoard missing ids", () => {
  it("skips greenhouse jobs without an id and reports the count once", async () => {
    const job = (id: unknown) => ({
      ...(id === undefined ? {} : { id }),
      title: "T",
      absolute_url: "https://boards.greenhouse.io/acme/jobs/1",
      content: "x",
    })
    const { f } = fakeFetch({
      "https://boards-api.greenhouse.io/v1/boards/acme/jobs?content=true": {
        jobs: [job(1), job(undefined), job(""), job(null), job(2)],
      },
    })
    const out = await fetchBoard(
      { ats: "greenhouse", slug: "acme", company: "Acme" },
      f,
    )
    expect(out.jobs.map((j) => j.externalId)).toEqual([
      "greenhouse:1",
      "greenhouse:2",
    ])
    expect(out.errors).toEqual(["greenhouse:acme: 3 jobs skipped (missing id)"])
  })

  it("skips lever and ashby jobs without an id, singular wording for one", async () => {
    const lever = fakeFetch({
      "https://api.lever.co/v0/postings/acme?mode=json": [
        { id: "a", text: "A", hostedUrl: "u" },
        { text: "no id", hostedUrl: "u" },
      ],
    })
    const l = await fetchBoard(
      { ats: "lever", slug: "acme", company: "A" },
      lever.f,
    )
    expect(l.jobs.map((j) => j.externalId)).toEqual(["lever:a"])
    expect(l.errors).toEqual(["lever:acme: 1 job skipped (missing id)"])

    const ashby = fakeFetch({
      "https://api.ashbyhq.com/posting-api/job-board/acme?includeCompensation=true":
        {
          jobs: [
            { id: "  ", title: "x" },
            { id: "b", title: "B" },
          ],
        },
    })
    const a = await fetchBoard(
      { ats: "ashby", slug: "acme", company: "A" },
      ashby.f,
    )
    expect(a.jobs.map((j) => j.externalId)).toEqual(["ashby:b"])
    expect(a.errors).toEqual(["ashby:acme: 1 job skipped (missing id)"])
  })

  it("never produces an undefined externalId", async () => {
    const { f } = fakeFetch({
      "https://api.lever.co/v0/postings/acme?mode=json": [
        { text: "x" },
        { id: 0, text: "zero" },
      ],
    })
    const out = await fetchBoard(
      { ats: "lever", slug: "acme", company: "A" },
      f,
    )
    expect(out.jobs.map((j) => j.externalId)).toEqual(["lever:0"])
  })
})

describe("fetchBoard slugs", () => {
  const portal = (slug: string) => ({
    ats: "greenhouse" as const,
    slug,
    company: "X",
  })

  it.each(["..", ".", "-x", ".hidden", "a/b", "a..b", "", "a b", "x?y"])(
    "rejects %j without making a request",
    async (slug) => {
      const { f, calls } = fakeFetch({})
      const out = await fetchBoard(portal(slug), f)
      expect(out.errors[0]).toMatch(/invalid slug/)
      expect(calls).toHaveLength(0)
    },
  )

  it.each(["acme", "a.b_c-1", "_x", "A1"])("accepts %j", async (slug) => {
    const { f, calls } = fakeFetch({})
    await fetchBoard(portal(slug), f)
    expect(calls).toHaveLength(1)
  })
})
