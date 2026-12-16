import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { afterAll, describe, expect, it, vi } from "vitest"

const { renderPdf } = vi.hoisted(() => ({
  renderPdf: vi.fn(async (_html: string) => new Uint8Array([37, 80, 68, 70])),
}))
// The real cvHtml wrapper; only the Chromium step is replaced.
vi.mock("../../pdf", async () => ({
  ...(await vi.importActual<typeof import("../../pdf")>("../../pdf")),
  renderPdf,
}))

import type { TailoredCV } from "../../types"
import { renderCvPdf } from "../render-cv"

// The exact HTML that goes to the PDF renderer is pinned in a file: moving the
// rendering around (for the production build) must not change a byte of it.
const cv: TailoredCV = {
  selectedSummary: "Backend engineer. Built NestJS services & shipped <fast>.",
  selectedSkills: [
    { name: "TypeScript", category: "Languages" },
    { name: "NestJS", category: "Frameworks" },
    { name: "PostgreSQL", category: "Databases" },
    { name: "Go", category: "Languages" },
  ],
  selectedExperiences: [
    {
      company: "Aperture",
      role: "Software Engineer",
      location: "Remote",
      startDate: "2025-01-07",
      endDate: null,
      bullets: [
        "Built NestJS services handling 2,000 requests",
        'Cut "p95" latency by 35%',
      ],
    },
    {
      company: "Arcadium",
      role: "Intern",
      location: null,
      startDate: "2024-06-01",
      endDate: "2024-09-30",
      bullets: ["Built a React dashboard"],
    },
  ],
  selectedProjects: [
    {
      name: "Tailr",
      description: "Career tool",
      techUsed: "Next.js, Prisma",
      link: "https://example.com/tailr",
      bullets: ["Scores jobs against a profile"],
    },
    {
      name: "Bad link",
      description: "d",
      techUsed: "t",
      link: "javascript:alert(1)",
      bullets: [],
    },
  ],
  selectedEducation: [
    {
      institution: "University of Padova",
      degree: "Master of Science",
      field: "Computer Engineering",
      country: "Italy",
      startDate: "2024-10-01",
      endDate: null,
    },
    {
      institution: "FAST NUCES",
      degree: "Bachelor of Science",
      field: null,
      country: null,
      startDate: "2019-09-01",
      endDate: "2023-06-30",
    },
  ],
  matchedKeywords: [],
  missingKeywords: [],
}

const profile = {
  name: "Sara Bianchi",
  email: "sara+abc123@x.com",
  phone: "+39 333 0000000",
  location: "Padova, Italy",
  githubUrl: "https://github.com/sara",
  linkedinUrl: "https://linkedin.com/in/sara",
  portfolioUrl: null,
}

let root: string | null = null
afterAll(async () => {
  if (root) await rm(root, { recursive: true, force: true })
})

describe("the CV html is pinned", () => {
  it("is byte-identical to the golden file", async () => {
    root = await mkdtemp(path.join(tmpdir(), "tailr-golden-"))
    await renderCvPdf({ cv, profile, outPath: path.join(root, "cv.pdf") })
    expect(renderPdf).toHaveBeenCalledTimes(1)
    await expect(renderPdf.mock.calls[0][0]).toMatchFileSnapshot(
      "./__snapshots__/cv.golden.html",
    )
  })
})
