import { mkdtemp, readFile, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { afterEach, describe, expect, it, vi } from "vitest"

const { renderPdf } = vi.hoisted(() => ({
  renderPdf: vi.fn(async (_html: string) => new Uint8Array([37, 80, 68, 70])),
}))
vi.mock("../../pdf", () => ({ cvHtml: (inner: string) => inner, renderPdf }))

import type { TailoredCV } from "../../types"
import { renderCvPdf } from "../render-cv"

const dirs: string[] = []
afterEach(async () => {
  renderPdf.mockClear()
  for (const d of dirs.splice(0)) await rm(d, { recursive: true, force: true })
})

const profile = {
  name: "Ada <b>Lovelace</b>",
  email: "ada@example.com",
  phone: null,
  location: null,
  githubUrl: null,
  linkedinUrl: null,
  portfolioUrl: null,
}

const cv: TailoredCV = {
  selectedSummary: "Built R&D tools <script>alert(1)</script>",
  selectedSkills: [{ name: "C&C++", category: "Languages" }],
  selectedExperiences: [
    {
      company: "A & B",
      role: "Dev",
      location: null,
      startDate: "2025-01-01",
      endDate: null,
      bullets: ['Cut "latency" by <50%'],
    },
  ],
  selectedProjects: [],
  selectedEducation: [],
  matchedKeywords: [],
  missingKeywords: [],
}

describe("renderCvPdf", () => {
  it("escapes text, hands the html to the pdf helper and writes the file in a new directory", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "tailr-cv-"))
    dirs.push(root)
    const outPath = path.join(root, "nested", "deeper", "cv.pdf")

    await renderCvPdf({ cv, profile, outPath })

    expect(renderPdf).toHaveBeenCalledTimes(1)
    const html = renderPdf.mock.calls[0][0]
    expect(html).toContain("R&amp;D")
    expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;")
    expect(html).toContain("A &amp; B")
    expect(html).toContain("C&amp;C++")
    expect(html).toContain("Ada &lt;b&gt;Lovelace&lt;/b&gt;")
    expect(html).not.toContain("<script>")
    expect(html).not.toContain("<b>Lovelace")

    expect(Array.from(await readFile(outPath))).toEqual([37, 80, 68, 70])
  })
})

describe("renderCvPdf and the environment", () => {
  const real = process.getBuiltinModule
  afterEach(() => {
    process.getBuiltinModule = real
  })

  it("says what is needed when process.getBuiltinModule is missing", async () => {
    ;(process as unknown as { getBuiltinModule: unknown }).getBuiltinModule =
      undefined
    const err = await renderCvPdf({
      cv,
      profile,
      outPath: path.join(tmpdir(), "never-written.pdf"),
    }).catch((e: unknown) => e)
    expect(err).toBeInstanceOf(Error)
    expect((err as Error).message).toBe(
      `Tailr needs Node 22.3 or newer to render PDFs; you are running ${process.version}`,
    )
    expect((err as { code?: string }).code).toBe("NODE_TOO_OLD")
    expect((err as Error).name).toBe("RenderEnvironmentError")
    expect(renderPdf).not.toHaveBeenCalled()
  })

  it("says to start from the repository root when react-dom cannot be loaded", async () => {
    const cwd = process.cwd()
    const empty = await mkdtemp(path.join(tmpdir(), "tailr-nocwd-"))
    dirs.push(empty)
    process.chdir(empty)
    try {
      const err = await renderCvPdf({
        cv,
        profile,
        outPath: path.join(empty, "x.pdf"),
      }).catch((e: unknown) => e)
      expect((err as { code?: string }).code).toBe("REACT_DOM_NOT_FOUND")
      expect((err as Error).message).toMatch(/repository root/)
    } finally {
      process.chdir(cwd)
    }
  })
})
