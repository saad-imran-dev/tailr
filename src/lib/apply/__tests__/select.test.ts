import { describe, expect, it } from "vitest"
import type { ProfileSnapshot } from "../../types"
import { type Budget, LEVELS, ONE_PAGE, budgetFor, cvForJob } from "../select"

const bullet = (id: string, text: string, skills: string[] = []) => ({
  id,
  text,
  skills,
})

const snapshot: ProfileSnapshot = {
  profile: null,
  skills: [
    "TypeScript",
    "Python",
    "SQL",
    "Docker",
    "Cypress",
    "C#",
    ".NET",
    "Git",
  ].map((name, i) => ({
    id: `s${i}`,
    name,
    category: "Tools",
    proficiency: 3,
    yearsExperience: 1,
    notes: null,
  })),
  experiences: [
    {
      id: "e1",
      company: "Newest",
      role: "Engineer",
      location: null,
      startDate: "2024-06-01",
      endDate: null,
      bullets: [
        bullet("b1", "Wrote Cypress tests.", ["Cypress"]),
        bullet("b2", "Built payment flows.", ["TypeScript"]),
        bullet("b3", "Designed a UI pattern library."),
        bullet("b4", "Mentored two juniors."),
        bullet("b5", "Tuned SQL queries.", ["SQL"]),
        bullet("b6", "Ran the release train."),
      ],
    },
    {
      id: "e2",
      company: "Older",
      role: "Trainee",
      location: null,
      startDate: "2024-01-01",
      endDate: "2024-04-01",
      bullets: [
        bullet("b7", "Learned clean code."),
        bullet("b8", "Built REST APIs in .NET.", [".NET", "C#"]),
        bullet("b9", "Built responsive pages."),
      ],
    },
  ],
  projects: [
    {
      id: "p1",
      name: "Visualizer",
      description: "Sorting.",
      techUsed: "JavaScript",
      link: null,
      bullets: [bullet("pb1", "Animated sorts.")],
    },
    {
      id: "p2",
      name: "Rag",
      description: "Answers questions.",
      techUsed: "Python, LangChain",
      link: null,
      bullets: [
        bullet("pb2", "Uploaded PDFs.", ["Python"]),
        bullet("pb3", "Stored embeddings.", ["Python"]),
        bullet("pb4", "Answered with context.", ["LangChain"]),
      ],
    },
  ],
  education: [],
}

const variant = {
  name: "V",
  summary: "",
  skillOrder: [
    "Git",
    "Docker",
    "TypeScript",
    "Python",
    "SQL",
    "Cypress",
    "C#",
    ".NET",
  ],
  experienceBulletIds: ["b1", "b2", "b3", "b4", "b5", "b6", "b7", "b8", "b9"],
  projectIds: ["p1", "p2"],
}

const req = (
  text: string,
  over: Partial<{
    must: boolean
    covered: boolean
    bulletId: string | null
  }> = {},
) => ({ text, must: false, covered: true, bulletId: null, ...over })

const small: Budget = {
  bullets: "relevant",
  projects: 1,
  bulletsPerProject: 2,
  skills: 3,
}

const texts = (cv: ReturnType<typeof cvForJob>, role: number) =>
  cv.selectedExperiences[role].bullets

describe("cvForJob", () => {
  it("keeps the bullets the posting's requirements point at", () => {
    const cv = cvForJob(
      variant,
      snapshot,
      "s",
      [req("End-to-end testing", { must: true, bulletId: "b1" })],
      small,
    )
    expect(texts(cv, 0)).toContain("Wrote Cypress tests.")
  })

  it("keeps every relevant bullet, however many there are", () => {
    const cv = cvForJob(
      variant,
      snapshot,
      "s",
      [
        req("a", { bulletId: "b1" }),
        req("b", { bulletId: "b2" }),
        req("c", { must: true, bulletId: "b5" }),
        req("d", { bulletId: "b6" }),
      ],
      small,
    )
    expect(texts(cv, 0)).toEqual([
      "Wrote Cypress tests.",
      "Built payment flows.",
      "Tuned SQL queries.",
      "Ran the release train.",
    ])
  })

  it("drops the bullets the posting does not touch, past the first two", () => {
    const cv = cvForJob(
      variant,
      snapshot,
      "s",
      [req("a", { bulletId: "b5" })],
      small,
    )
    expect(texts(cv, 0)).toEqual(["Wrote Cypress tests.", "Tuned SQL queries."])
  })

  it("shows a role with nothing relevant by its first two bullets", () => {
    const cv = cvForJob(variant, snapshot, "s", [], small)
    expect(texts(cv, 0)).toEqual([
      "Wrote Cypress tests.",
      "Built payment flows.",
    ])
    expect(texts(cv, 1)).toEqual([
      "Learned clean code.",
      "Built REST APIs in .NET.",
    ])
  })

  it("keeps every bullet of the variant when asked for all", () => {
    const cv = cvForJob(variant, snapshot, "s", [], {
      ...small,
      bullets: "all",
    })
    expect(texts(cv, 0)).toHaveLength(6)
    expect(texts(cv, 1)).toHaveLength(3)
  })

  it("never drops a relevant bullet, even at the tightest level", () => {
    const tightest = LEVELS[LEVELS.length - 1]
    const cv = cvForJob(
      variant,
      snapshot,
      "s",
      ["b1", "b2", "b3", "b5", "b6"].map((id) => req(id, { bulletId: id })),
      tightest,
    )
    expect(texts(cv, 0)).toHaveLength(5)
  })

  it("keeps the chosen bullets in their stored order", () => {
    const cv = cvForJob(
      variant,
      snapshot,
      "s",
      [req("a", { bulletId: "b5" }), req("b", { bulletId: "b1" })],
      small,
    )
    expect(texts(cv, 0)).toEqual(["Wrote Cypress tests.", "Tuned SQL queries."])
  })

  it("scores a bullet by the skills it carries that the posting names", () => {
    const cv = cvForJob(
      variant,
      snapshot,
      "s",
      [req("Experience with C# and .NET", { must: true, covered: false })],
      small,
    )
    expect(texts(cv, 1)).toContain("Built REST APIs in .NET.")
  })

  it("lists the skills the posting names first, then the variant's order", () => {
    const cv = cvForJob(
      variant,
      snapshot,
      "s",
      [req("We use SQL and Cypress", { must: true, covered: false })],
      { ...small, skills: 4 },
    )
    expect(cv.selectedSkills.map((s) => s.name)).toEqual([
      "SQL",
      "Cypress",
      "Git",
      "Docker",
    ])
  })

  it("matches skills with symbols and does not match inside words", () => {
    const cv = cvForJob(
      variant,
      snapshot,
      "s",
      [req("C# and .NET, not sqlite", { covered: false })],
      { ...small, skills: 2 },
    )
    expect(cv.selectedSkills.map((s) => s.name)).toEqual(["C#", ".NET"])
  })

  it("keeps the project the posting's technology points at, with its best bullets", () => {
    const cv = cvForJob(
      variant,
      snapshot,
      "s",
      [req("Python and LangChain", { must: true, covered: false })],
      small,
    )
    expect(cv.selectedProjects.map((p) => p.name)).toEqual(["Rag"])
    expect(cv.selectedProjects[0].bullets).toHaveLength(2)
  })

  it("never writes a line that is not in the profile", () => {
    const cv = cvForJob(
      variant,
      snapshot,
      "s",
      [req("Python", { must: true, bulletId: "b9" })],
      small,
    )
    const stored = new Set([
      ...snapshot.experiences.flatMap((e) => e.bullets.map((b) => b.text)),
      ...snapshot.projects.flatMap((p) => p.bullets.map((b) => b.text)),
    ])
    for (const e of cv.selectedExperiences)
      for (const b of e.bullets) expect(stored.has(b)).toBe(true)
    for (const p of cv.selectedProjects)
      for (const b of p.bullets) expect(stored.has(b)).toBe(true)
  })

  it("is the whole variant when there is no limit", () => {
    const cv = cvForJob(variant, snapshot, "s", [], null)
    expect(texts(cv, 0)).toHaveLength(6)
    expect(cv.selectedProjects).toHaveLength(2)
    expect(cv.selectedSkills).toHaveLength(8)
  })
})

describe("budgetFor", () => {
  it("is one page for internships, part-time and student jobs", () => {
    expect(budgetFor(["internship", "part_time", "student_job"])).toEqual(
      ONE_PAGE,
    )
    expect(budgetFor(["full_time", "internship"])).toEqual(ONE_PAGE)
  })

  it("has no limit for full-time only, or when the profile is unknown", () => {
    expect(budgetFor(["full_time"])).toBeNull()
    expect(budgetFor(undefined)).toBeNull()
  })
})
