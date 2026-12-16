import { beforeEach, describe, expect, it, vi } from "vitest"

const { generateContent, prismaMock } = vi.hoisted(() => {
  const m = () => ({ findFirst: vi.fn(), findMany: vi.fn() })
  return {
    generateContent: vi.fn(),
    prismaMock: {
      profile: m(),
      skill: m(),
      experience: m(),
      project: m(),
      education: m(),
      language: m(),
    },
  }
})
vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }))
vi.mock("@google/genai", () => ({
  GoogleGenAI: function (this: { models: unknown }) {
    this.models = { generateContent }
  },
}))

import { loadProfileSnapshot } from "../profile-snapshot"
import { tailorCV } from "../tailoring"

const cv = {
  selectedSummary: "S",
  selectedSkills: [],
  selectedExperiences: [],
  selectedProjects: [],
  selectedEducation: [],
  matchedKeywords: [],
  missingKeywords: [],
}

beforeEach(() => {
  vi.clearAllMocks()
  process.env.GEMINI_API_KEY = "test-key"
  generateContent.mockResolvedValue({ text: JSON.stringify(cv) })
  prismaMock.profile.findFirst.mockResolvedValue(null)
  prismaMock.skill.findMany.mockResolvedValue([])
  prismaMock.education.findMany.mockResolvedValue([])
  prismaMock.language.findMany.mockResolvedValue([])
  prismaMock.project.findMany.mockResolvedValue([])
  prismaMock.experience.findMany.mockResolvedValue([
    {
      id: "e1",
      company: "Aperture",
      role: "Engineer",
      location: null,
      startDate: new Date("2025-01-01"),
      endDate: null,
      bullets: [
        {
          id: "b1",
          text: "Built services",
          metric: "SECRET-METRIC-40%",
          skills: [],
        },
      ],
    },
  ])
})

describe("the Gemini path never receives metrics", () => {
  it("does not put the metric key or value in the tailoring request when the snapshot is loaded as /api/tailor loads it", async () => {
    const snapshot = await loadProfileSnapshot()
    await tailorCV(snapshot, "A job description")
    expect(generateContent).toHaveBeenCalledTimes(1)
    const sent = JSON.stringify(generateContent.mock.calls[0][0])
    expect(sent).not.toContain("metric")
    expect(sent).not.toContain("SECRET-METRIC")
  })

  it("the tailor route loads the snapshot with no options", async () => {
    const source = (await import("node:fs")).readFileSync(
      "src/app/api/tailor/route.ts",
      "utf8",
    )
    expect(source).toContain("loadProfileSnapshot()")
    expect(source).not.toContain("includeMetrics")
  })

  it("would leak the metric if the snapshot were loaded with it (so the test above is meaningful)", async () => {
    const snapshot = await loadProfileSnapshot({ includeMetrics: true })
    await tailorCV(snapshot, "A job description")
    expect(JSON.stringify(generateContent.mock.calls[0][0])).toContain(
      "SECRET-METRIC",
    )
  })
})
