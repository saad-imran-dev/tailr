import { describe, expect, it } from "vitest"
import type { ProfileSnapshot } from "../../types"
import { cvFromVariant } from "../cv"

const snapshot: ProfileSnapshot = {
  profile: null,
  skills: [
    {
      id: "s1",
      name: "TypeScript",
      category: "Languages",
      proficiency: 5,
      yearsExperience: 4,
      notes: null,
    },
    {
      id: "s2",
      name: "NestJS",
      category: "Frameworks",
      proficiency: 4,
      yearsExperience: 3,
      notes: null,
    },
    {
      id: "s3",
      name: "Docker",
      category: "Tools",
      proficiency: 3,
      yearsExperience: 2,
      notes: null,
    },
  ],
  experiences: [
    {
      id: "e1",
      company: "Aperture",
      role: "Software Engineer",
      location: "Remote",
      startDate: "2025-01-01",
      endDate: null,
      bullets: [
        { id: "b1", text: "Built NestJS services", skills: ["NestJS"] },
        { id: "b2", text: "Designed schemas", skills: [] },
        { id: "b3", text: "Deployed with Docker", skills: ["Docker"] },
      ],
    },
    {
      id: "e2",
      company: "Arcadium",
      role: "Intern",
      location: null,
      startDate: "2024-06-01",
      endDate: "2024-09-01",
      bullets: [{ id: "b4", text: "Built a dashboard", skills: [] }],
    },
  ],
  projects: [
    {
      id: "p1",
      name: "Tailr",
      description: "Career tool",
      techUsed: "Next.js",
      link: null,
      bullets: [
        { id: "pb1", text: "Scores jobs", skills: [] },
        { id: "pb2", text: "Imports LinkedIn", skills: [] },
      ],
    },
    {
      id: "p2",
      name: "Other",
      description: "x",
      techUsed: "y",
      link: null,
      bullets: [],
    },
  ],
  education: [
    {
      id: "d1",
      institution: "University of Padova",
      degree: "MSc",
      field: null,
      country: "Italy",
      startDate: "2024-09-01",
      endDate: null,
    },
  ],
}

const variant = (over: Partial<Parameters<typeof cvFromVariant>[0]> = {}) => ({
  name: "Backend",
  summary: "stored summary",
  skillOrder: ["Docker", "TypeScript"],
  experienceBulletIds: ["b3", "b1"],
  projectIds: ["p1"],
  ...over,
})

describe("cvFromVariant", () => {
  it("keeps only the selected bullets, in snapshot order, as plain text", () => {
    const cv = cvFromVariant(variant(), snapshot, "S")
    expect(cv.selectedExperiences).toHaveLength(1)
    expect(cv.selectedExperiences[0].bullets).toEqual([
      "Built NestJS services",
      "Deployed with Docker",
    ])
    expect(cv.selectedExperiences[0]).toMatchObject({
      company: "Aperture",
      role: "Software Engineer",
      location: "Remote",
      startDate: "2025-01-01",
      endDate: null,
    })
  })

  it("omits an experience with no selected bullets", () => {
    const cv = cvFromVariant(
      variant({ experienceBulletIds: ["b4"] }),
      snapshot,
      "S",
    )
    expect(cv.selectedExperiences.map((e) => e.company)).toEqual(["Arcadium"])
    const none = cvFromVariant(
      variant({ experienceBulletIds: [] }),
      snapshot,
      "S",
    )
    expect(none.selectedExperiences).toEqual([])
  })

  it("keeps experiences in snapshot order whatever the id order", () => {
    const cv = cvFromVariant(
      variant({ experienceBulletIds: ["b4", "b1"] }),
      snapshot,
      "S",
    )
    expect(cv.selectedExperiences.map((e) => e.company)).toEqual([
      "Aperture",
      "Arcadium",
    ])
  })

  it("drops unknown skill names and keeps the order of skillOrder, with the snapshot's category", () => {
    const cv = cvFromVariant(
      variant({ skillOrder: ["Docker", "Cobol", "TypeScript"] }),
      snapshot,
      "S",
    )
    expect(cv.selectedSkills).toEqual([
      { name: "Docker", category: "Tools" },
      { name: "TypeScript", category: "Languages" },
    ])
  })

  it("returns every skill when skillOrder is empty", () => {
    const cv = cvFromVariant(variant({ skillOrder: [] }), snapshot, "S")
    expect(cv.selectedSkills.map((s) => s.name)).toEqual([
      "TypeScript",
      "NestJS",
      "Docker",
    ])
  })

  it("selects projects by id with all their bullets", () => {
    const cv = cvFromVariant(variant(), snapshot, "S")
    expect(cv.selectedProjects).toEqual([
      {
        name: "Tailr",
        description: "Career tool",
        techUsed: "Next.js",
        link: null,
        bullets: ["Scores jobs", "Imports LinkedIn"],
      },
    ])
    expect(
      cvFromVariant(variant({ projectIds: [] }), snapshot, "S")
        .selectedProjects,
    ).toEqual([])
  })

  it("includes all education and uses the given summary with no keywords", () => {
    const cv = cvFromVariant(variant(), snapshot, "the summary argument")
    expect(cv.selectedSummary).toBe("the summary argument")
    expect(cv.selectedEducation).toEqual([
      {
        institution: "University of Padova",
        degree: "MSc",
        field: null,
        country: "Italy",
        startDate: "2024-09-01",
        endDate: null,
      },
    ])
    expect(cv.matchedKeywords).toEqual([])
    expect(cv.missingKeywords).toEqual([])
  })
})

describe("cvFromVariant with stale or odd variants", () => {
  it("skips bullet and project ids that no longer exist without throwing", () => {
    const cv = cvFromVariant(
      variant({
        experienceBulletIds: ["deleted-bullet", "b1"],
        projectIds: ["deleted-project", "p1"],
      }),
      snapshot,
      "S",
    )
    expect(cv.selectedExperiences.map((e) => e.bullets)).toEqual([
      ["Built NestJS services"],
    ])
    expect(cv.selectedProjects.map((p) => p.name)).toEqual(["Tailr"])
    const all = cvFromVariant(
      variant({ experienceBulletIds: ["gone"], projectIds: ["gone"] }),
      snapshot,
      "S",
    )
    expect(all.selectedExperiences).toEqual([])
    expect(all.selectedProjects).toEqual([])
  })

  it("matches skill names exactly: a different case is dropped", () => {
    const cv = cvFromVariant(
      variant({ skillOrder: ["typescript", "TypeScript"] }),
      snapshot,
      "S",
    )
    expect(cv.selectedSkills.map((s) => s.name)).toEqual(["TypeScript"])
  })

  it("lists a skill once when skillOrder names it twice, keeping the first place", () => {
    const cv = cvFromVariant(
      variant({ skillOrder: ["Docker", "TypeScript", "Docker"] }),
      snapshot,
      "S",
    )
    expect(cv.selectedSkills.map((s) => s.name)).toEqual([
      "Docker",
      "TypeScript",
    ])
  })

  it("treats names that differ only in case as the same skill", () => {
    const twoCases: ProfileSnapshot = {
      ...snapshot,
      skills: [
        ...snapshot.skills,
        {
          id: "s9",
          name: "docker",
          category: "Tools",
          proficiency: 1,
          yearsExperience: 0,
          notes: null,
        },
      ],
    }
    const cv = cvFromVariant(
      variant({ skillOrder: ["docker", "Docker"] }),
      twoCases,
      "S",
    )
    expect(cv.selectedSkills.map((s) => s.name)).toEqual(["docker"])
    const all = cvFromVariant(variant({ skillOrder: [] }), twoCases, "S")
    expect(all.selectedSkills.map((s) => s.name)).toEqual([
      "TypeScript",
      "NestJS",
      "Docker",
    ])
  })
})
