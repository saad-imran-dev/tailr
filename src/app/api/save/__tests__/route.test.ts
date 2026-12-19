import { beforeEach, describe, expect, it, vi } from "vitest"

const { mkdir, writeFile, renderPdf } = vi.hoisted(() => ({
  mkdir: vi.fn(async () => undefined),
  writeFile: vi.fn(async () => undefined),
  renderPdf: vi.fn(async () => new Uint8Array([37, 80, 68, 70])),
}))
vi.mock("node:fs/promises", () => ({ mkdir, writeFile }))
vi.mock("@/lib/pdf", () => ({
  cvHtml: (inner: string) => `<doc>${inner}</doc>`,
  renderPdf,
}))

import { POST } from "../route"

const post = (body: unknown) =>
  POST(
    new Request("http://localhost/api/save", {
      method: "POST",
      body: typeof body === "string" ? body : JSON.stringify(body),
    }),
  )

beforeEach(() => {
  vi.clearAllMocks()
  vi.useRealTimers()
})

describe("POST /api/save (behavior as it is today)", () => {
  it("renders the html, writes the pdf under saved/ and names it after company, title and date", async () => {
    const res = await post({
      cvHtml: "<p>cv</p>",
      company: "Acme Corp",
      jobTitle: "Backend Dev",
    })
    expect(res.status).toBe(200)
    const body = await res.json()
    const date = new Date().toISOString().slice(0, 10)
    expect(body.cv).toBe(`acme-corp-backend-dev-${date}.pdf`)
    expect(body.coverLetter).toBeNull()
    expect(body.savedTo.endsWith("saved")).toBe(true)
    expect(renderPdf).toHaveBeenCalledWith("<doc><p>cv</p></doc>")
    expect(mkdir).toHaveBeenCalledTimes(1)
    expect(writeFile).toHaveBeenCalledTimes(1)
    const [file, data] = writeFile.mock.calls[0] as unknown as [
      string,
      Uint8Array,
    ]
    expect(file.endsWith(`saved/${body.cv}`)).toBe(true)
    expect(Array.from(data)).toEqual([37, 80, 68, 70])
  })

  it("also saves a cover letter as text when one is given", async () => {
    const res = await post({
      cvHtml: "<p>cv</p>",
      company: "Acme",
      jobTitle: "Dev",
      coverLetter: "Dear team",
    })
    const body = await res.json()
    expect(body.coverLetter).toBe(body.cv.replace(/\.pdf$/, ".txt"))
    expect(writeFile).toHaveBeenCalledTimes(2)
    const [file, text, enc] = writeFile.mock.calls[1] as unknown as [
      string,
      string,
      string,
    ]
    expect(file.endsWith(body.coverLetter)).toBe(true)
    expect([text, enc]).toEqual(["Dear team", "utf8"])
  })

  it("falls back to a dated name when there is no company or title", async () => {
    const body = await (await post({ cvHtml: "<p>cv</p>" })).json()
    expect(body.cv).toBe(`${new Date().toISOString().slice(0, 10)}.pdf`)
  })

  it("answers 400 and renders nothing when cvHtml is missing or blank", async () => {
    for (const bad of [{}, { cvHtml: "   " }, { cvHtml: "" }]) {
      const res = await post(bad)
      expect(res.status).toBe(400)
      expect((await res.json()).error).toBe("cvHtml is required")
    }
    expect(renderPdf).not.toHaveBeenCalled()
    expect(writeFile).not.toHaveBeenCalled()
  })

  it("answers 500 with the error message when the render fails, and writes nothing", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {})
    renderPdf.mockRejectedValueOnce(new Error("browser crashed"))
    const res = await post({ cvHtml: "<p>cv</p>" })
    expect(res.status).toBe(500)
    expect(await res.json()).toEqual({ error: "browser crashed" })
    expect(writeFile).not.toHaveBeenCalled()
  })

  it("answers 500 for a body that is not JSON", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {})
    const res = await post("not json")
    expect(res.status).toBe(500)
  })
})
