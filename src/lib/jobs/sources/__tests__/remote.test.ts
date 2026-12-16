import { readFileSync } from "node:fs"
import { join } from "node:path"
import { describe, expect, it, vi } from "vitest"
import { fetchRemoteOk, fetchRemotive } from "../remote"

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

describe("fetchRemotive", () => {
  const url = "https://remotive.com/api/remote-jobs?search=backend%20engineer"

  it("maps jobs to RawJobs", async () => {
    const data = fixture("remotive.json")
    const { f, calls } = fakeFetch({ [url]: data })
    const out = await fetchRemotive("backend engineer", f)
    expect(out.errors).toEqual([])
    expect(out.jobs).toHaveLength(2)
    const [job] = out.jobs
    expect(job.source).toBe("remotive")
    expect(job.externalId).toBe(`remotive:${data.jobs[0].id}`)
    expect(job.url).toBe(data.jobs[0].url)
    expect(job.company).toBe(data.jobs[0].company_name.trim())
    expect(job.title).toBe(data.jobs[0].title)
    expect(job.location).toBe(data.jobs[0].candidate_required_location)
    expect(job.remote).toBe(true)
    expect(job.description).not.toMatch(/<[a-z]/i)
    expect(job.postedAt).toEqual(new Date(`${data.jobs[0].publication_date}Z`))
    expect(new Headers(calls[0].init?.headers).get("User-Agent")).toBe(
      "tailr-dev",
    )
  })

  it("returns an error entry on a non-200 and on a rejected fetch", async () => {
    const bad = await fetchRemotive("x", fakeFetch({}).f)
    expect(bad.jobs).toEqual([])
    expect(bad.errors[0]).toMatch(/remotive.*404/)
    const down = await fetchRemotive(
      "x",
      vi.fn(async () => {
        throw new Error("offline")
      }) as unknown as typeof fetch,
    )
    expect(down.errors[0]).toContain("offline")
  })
})

describe("fetchRemoteOk", () => {
  const url = "https://remoteok.com/api"

  it("skips the legal notice and maps the jobs", async () => {
    const data = fixture("remoteok.json")
    const { f } = fakeFetch({ [url]: data })
    const out = await fetchRemoteOk(f)
    expect(out.errors).toEqual([])
    expect(out.jobs).toHaveLength(2)
    const [job] = out.jobs
    expect(job.source).toBe("remoteok")
    expect(job.externalId).toBe(`remoteok:${data[1].id}`)
    expect(job.title).toBe(data[1].position)
    expect(job.company).toBe(data[1].company)
    expect(job.url).toBe(data[1].url)
    expect(job.remote).toBe(true)
    expect(job.postedAt).toEqual(new Date(data[1].date))
    expect(job.description).not.toMatch(/<[a-z]/i)
    expect(out.jobs.every((j) => !j.externalId.includes("undefined"))).toBe(
      true,
    )
  })

  it("maps salary only when it is positive", async () => {
    const { f } = fakeFetch({
      [url]: [
        { legal: "x" },
        {
          id: "1",
          url: "https://remoteok.com/r/1",
          position: "A",
          company: "C",
          date: "2026-01-01T00:00:00+00:00",
          description: "d",
          salary_min: 80000,
          salary_max: 120000,
        },
        {
          id: "2",
          url: "https://remoteok.com/r/2",
          position: "B",
          company: "C",
          date: "2026-01-01T00:00:00+00:00",
          description: "d",
          salary_min: 0,
          salary_max: 0,
        },
      ],
    })
    const out = await fetchRemoteOk(f)
    expect(out.jobs[0].salary).toEqual({
      min: 80000,
      max: 120000,
      currency: "USD",
    })
    expect(out.jobs[1].salary).toBeNull()
  })

  it("returns an error entry when the response is not an array", async () => {
    const out = await fetchRemoteOk(fakeFetch({ [url]: { not: "array" } }).f)
    expect(out.jobs).toEqual([])
    expect(out.errors[0]).toContain("remoteok")
  })

  it("returns an error entry on a non-200", async () => {
    const out = await fetchRemoteOk(
      fakeFetch({ [url]: new Response("", { status: 429 }) }).f,
    )
    expect(out.errors[0]).toMatch(/remoteok.*429/)
  })
})

describe("remote source hardening", () => {
  it("turns a timeout into an error entry for both sources", async () => {
    const f = vi.fn(async () => {
      throw new DOMException("timed out", "TimeoutError")
    }) as unknown as typeof fetch
    expect((await fetchRemotive("x", f)).errors).toEqual([
      "remotive: timed out after 15s",
    ])
    expect((await fetchRemoteOk(f)).errors).toEqual([
      "remoteok: timed out after 15s",
    ])
  })

  it("passes an abort signal", async () => {
    const { f, calls } = fakeFetch({
      "https://remoteok.com/api": [{ legal: "x" }],
    })
    await fetchRemoteOk(f)
    expect(calls[0].init?.signal).toBeInstanceOf(AbortSignal)
  })

  it("skips remotive jobs without an id and counts them", async () => {
    const { f } = fakeFetch({
      "https://remotive.com/api/remote-jobs?search=x": {
        jobs: [
          { id: 5, title: "A" },
          { title: "no id" },
          { id: "", title: "empty" },
        ],
      },
    })
    const out = await fetchRemotive("x", f)
    expect(out.jobs.map((j) => j.externalId)).toEqual(["remotive:5"])
    expect(out.errors).toEqual(["remotive: 2 jobs skipped (missing id)"])
  })

  it("skips remoteok postings without an id but not the legal notice", async () => {
    const { f } = fakeFetch({
      "https://remoteok.com/api": [
        { legal: "terms" },
        { id: "1", position: "A", company: "C" },
        { position: "no id", company: "C" },
      ],
    })
    const out = await fetchRemoteOk(f)
    expect(out.jobs.map((j) => j.externalId)).toEqual(["remoteok:1"])
    expect(out.errors).toEqual(["remoteok: 1 job skipped (missing id)"])
  })
})
