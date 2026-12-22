import { execFileSync, spawnSync } from "node:child_process"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"
import { CVTemplate } from "../../templates/cv-template"
import { cvHtml, renderPdf } from "../pdf"
import type { TailoredCV } from "../types"

const hasPdftotext = spawnSync("pdftotext", ["-v"]).error === undefined

// A4 is 842pt tall. Text closer than this to a page edge reads as cut off.
const MIN_MARGIN_PT = 28
const PAGE_HEIGHT_PT = 842

const profile = {
  name: "Ada Lovelace",
  email: "ada@example.com",
  phone: null,
  location: "Milan, Italy",
  githubUrl: null,
  linkedinUrl: null,
  portfolioUrl: null,
}

// Fillers move the Skills section across the page boundary: one length puts it
// wholly on page 1, the next splits it, so a range of lengths finds the split.
const cv = (fillerBullets: number): TailoredCV => ({
  selectedSummary: "Backend engineer. ".repeat(8),
  selectedSkills: [
    { name: "TypeScript", category: "Languages" },
    { name: "SQL", category: "Languages" },
    { name: "React", category: "Frameworks" },
    { name: "NestJS", category: "Frameworks" },
    { name: "Git", category: "Tools" },
    { name: "Docker", category: "Tools" },
    { name: "Jest", category: "Libraries" },
    { name: "Algorithms", category: "Core Cs" },
    { name: "Teamwork", category: "Soft Skills" },
  ],
  selectedExperiences: [
    {
      company: "Acme",
      role: "Engineer",
      location: "Remote",
      startDate: "2024-06-01",
      endDate: null,
      bullets: Array.from(
        { length: fillerBullets },
        (_, i) =>
          `Filler bullet ${i}: ${"built a service end to end ".repeat(3)}`,
      ),
    },
  ],
  selectedProjects: [
    {
      name: "Tailr",
      description: "A tailoring tool.",
      techUsed: "Next.js",
      link: null,
      bullets: ["Designed the pipeline.", "Documented the design."],
    },
  ],
  selectedEducation: [],
  matchedKeywords: [],
  missingKeywords: [],
})

async function render(fillerBullets: number): Promise<string> {
  const markup = renderToStaticMarkup(
    createElement(CVTemplate, { profile, tailored: cv(fillerBullets) }),
  )
  const dir = mkdtempSync(path.join(tmpdir(), "tailr-pdf-"))
  const file = path.join(dir, "cv.pdf")
  writeFileSync(file, await renderPdf(cvHtml(markup)))
  return file
}

const pageTexts = (file: string): string[] =>
  execFileSync("pdftotext", ["-layout", file, "-"], { encoding: "utf8" })
    .split("\f")
    .filter((p) => p.trim() !== "")

// Vertical extent of the words on each page, from pdftotext's word boxes.
const pageExtents = (file: string): { top: number; bottom: number }[] => {
  const xhtml = execFileSync("pdftotext", ["-bbox", file, "-"], {
    encoding: "utf8",
  })
  return xhtml
    .split("<page ")
    .slice(1)
    .map((page) => {
      const ys = [
        ...page.matchAll(/yMin="([\d.]+)" xMax="[\d.]+" yMax="([\d.]+)"/g),
      ]
      return {
        top: Math.min(...ys.map((m) => Number(m[1]))),
        bottom: Math.max(...ys.map((m) => Number(m[2]))),
      }
    })
}

describe.skipIf(!hasPdftotext)("the CV PDF's page layout", () => {
  it("keeps the Skills section on one page at every length", async () => {
    for (let n = 14; n <= 34; n += 2) {
      const file = await render(n)
      try {
        const pages = pageTexts(file)
        const holding = pages.filter((p) => /Languages:|Soft Skills:/.test(p))
        const heading = pages.findIndex((p) => /SKILLS/.test(p))
        expect(holding.length, `${n} bullets: skills split`).toBe(1)
        expect(
          pages[heading],
          `${n} bullets: heading apart from its lines`,
        ).toMatch(/Soft Skills:/)
      } finally {
        rmSync(path.dirname(file), { recursive: true, force: true })
      }
    }
  }, 120_000)

  it("leaves a margin above and below the text on every page", async () => {
    for (const n of [14, 26, 34]) {
      const file = await render(n)
      try {
        for (const [i, e] of pageExtents(file).entries()) {
          expect(
            e.top,
            `${n} bullets, page ${i + 1} top`,
          ).toBeGreaterThanOrEqual(MIN_MARGIN_PT)
          expect(
            PAGE_HEIGHT_PT - e.bottom,
            `${n} bullets, page ${i + 1} bottom`,
          ).toBeGreaterThanOrEqual(MIN_MARGIN_PT)
        }
      } finally {
        rmSync(path.dirname(file), { recursive: true, force: true })
      }
    }
  }, 60_000)
})
