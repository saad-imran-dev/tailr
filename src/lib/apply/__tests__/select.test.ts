import { describe, expect, it } from "vitest"
import type { ProfileSnapshot } from "../../types"
import { LEVELS, ONE_PAGE, budgetFor, cvForJob } from "../select"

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

const texts = (cv: ReturnType<typeof cvForJob>, role: number) =>
  cv.selectedExperiences[role].bullets

// Every bullet of the newest role is a candidate; the variant's defaults are all.
const allOfNewest = ["b1", "b2", "b3", "b4", "b5", "b6"]
const recipe = (over: Record<string, unknown> = {}) => ({
  ...variant,
  poolBulletIds: allOfNewest,
  bulletQuotas: { e1: 3, e2: 2 },
  ...over,
})

describe("cvForJob: the pool is ranked by the posting and the top N are shown", () => {
  it("shows the top quota of the pool, the bullets the posting needs most first", () => {
    const cv = cvForJob(
      recipe(),
      snapshot,
      "s",
      [
        req("SQL tuning", { must: true, bulletId: "b5" }),
        req("End-to-end tests", { bulletId: "b1" }),
      ],
      null,
    )
    expect(texts(cv, 0)).toEqual([
      "Tuned SQL queries.",
      "Wrote Cypress tests.",
      "Built payment flows.",
    ])
  })

  it("ranks a bullet outside the variant's defaults when the posting needs it", () => {
    const cv = cvForJob(
      recipe({
        experienceBulletIds: ["b1", "b2", "b7", "b8"],
        bulletQuotas: { e1: 2, e2: 2 },
      }),
      snapshot,
      "s",
      [req("SQL tuning", { must: true, bulletId: "b5" })],
      null,
    )
    expect(texts(cv, 0)).toEqual(["Tuned SQL queries.", "Wrote Cypress tests."])
  })

  it("on a tie, shows the owner's default bullets before the others", () => {
    const cv = cvForJob(
      recipe({
        experienceBulletIds: ["b2", "b4", "b7"],
        bulletQuotas: { e1: 2, e2: 1 },
      }),
      snapshot,
      "s",
      [req("Kubernetes operators", { covered: false })],
      null,
    )
    expect(texts(cv, 0)).toEqual([
      "Built payment flows.",
      "Mentored two juniors.",
    ])
  })

  it("ranks by the words a bullet shares with a requirement when nothing cites or tags it", () => {
    const cv = cvForJob(
      recipe({ bulletQuotas: { e1: 1, e2: 1 } }),
      snapshot,
      "s",
      [req("Experience with payment processing", { covered: false })],
      null,
    )
    expect(texts(cv, 0)).toEqual(["Built payment flows."])
  })

  it("ranks a bullet by the skills it carries that the posting names", () => {
    const cv = cvForJob(
      recipe({ bulletQuotas: { e1: 1, e2: 1 } }),
      snapshot,
      "s",
      [req("We use C# and .NET", { must: true, covered: false })],
      null,
    )
    expect(texts(cv, 1)).toEqual(["Built REST APIs in .NET."])
  })

  it("shows everything in the pool when the quota is larger than the pool", () => {
    const cv = cvForJob(
      recipe({ bulletQuotas: { e1: 20, e2: 20 } }),
      snapshot,
      "s",
      [req("SQL", { must: true, bulletId: "b5" })],
      null,
    )
    expect(texts(cv, 0)).toHaveLength(6)
    expect(texts(cv, 1)).toHaveLength(3)
  })

  it("never shows a bullet outside the pool that no requirement cites", () => {
    const cv = cvForJob(
      recipe({
        experienceBulletIds: ["b1", "b2"],
        poolBulletIds: ["b1", "b2", "b3"],
        bulletQuotas: { e1: 6, e2: 1 },
      }),
      snapshot,
      "s",
      [req("Tuning", { bulletId: "b5" })],
      null,
    )
    expect(texts(cv, 0)).toEqual([
      "Tuned SQL queries.",
      "Wrote Cypress tests.",
      "Built payment flows.",
      "Designed a UI pattern library.",
    ])
  })

  it("shows the default selection, in stored order, when the posting has no requirements", () => {
    const cv = cvForJob(
      recipe({ bulletQuotas: { e1: 4, e2: 2 } }),
      snapshot,
      "s",
      [],
      null,
    )
    expect(texts(cv, 0)).toEqual([
      "Wrote Cypress tests.",
      "Built payment flows.",
      "Designed a UI pattern library.",
      "Mentored two juniors.",
    ])
    expect(texts(cv, 1)).toHaveLength(2)
  })

  it("shows as many as the default selection has when the variant sets no quota", () => {
    const cv = cvForJob(
      variant,
      snapshot,
      "s",
      [req("SQL", { bulletId: "b5" })],
      null,
    )
    expect(texts(cv, 0)).toHaveLength(6)
    expect(texts(cv, 1)).toHaveLength(3)
    expect(texts(cv, 0)[0]).toBe("Tuned SQL queries.")
  })

  it("leaves a role out when its quota is 0, and ignores a quota that is not a whole number", () => {
    const hidden = cvForJob(
      recipe({ bulletQuotas: { e1: 3, e2: 0 } }),
      snapshot,
      "s",
      [],
      null,
    )
    expect(hidden.selectedExperiences.map((e) => e.company)).toEqual(["Newest"])
    const junk = cvForJob(
      recipe({ bulletQuotas: { e1: -2, e2: "x" } }),
      snapshot,
      "s",
      [],
      null,
    )
    expect(texts(junk, 0)).toHaveLength(6)
    expect(texts(junk, 1)).toHaveLength(3)
  })

  describe("bullets the scorer cited from outside the pool", () => {
    const narrow = (over: Record<string, unknown> = {}) =>
      recipe({
        experienceBulletIds: ["b1", "b2"],
        poolBulletIds: ["b1", "b2"],
        bulletQuotas: { e1: 6, e2: 3 },
        ...over,
      })

    it("joins at most three, the most cited first", () => {
      const cv = cvForJob(
        narrow(),
        snapshot,
        "s",
        [
          req("a", { bulletId: "b3" }),
          req("b", { bulletId: "b4" }),
          req("c", { bulletId: "b5" }),
          req("d", { must: true, bulletId: "b6" }),
        ],
        null,
      )
      // b6 (must, 3) then b3 and b4 (1 each, the earlier first); b5 stays out.
      expect(texts(cv, 0)).toEqual([
        "Ran the release train.",
        "Designed a UI pattern library.",
        "Mentored two juniors.",
        "Wrote Cypress tests.",
        "Built payment flows.",
      ])
    })

    it("does not join for a role the variant hides, or for a requirement without evidence", () => {
      const cv = cvForJob(
        narrow({ bulletQuotas: { e1: 6, e2: 0 } }),
        snapshot,
        "s",
        [
          req("Clean code", { must: true, bulletId: "b7" }),
          req("Tuning", { covered: false, bulletId: "b5" }),
        ],
        null,
      )
      expect(cv.selectedExperiences.map((e) => e.company)).toEqual(["Newest"])
      expect(texts(cv, 0)).not.toContain("Tuned SQL queries.")
    })
  })

  it("never writes a line that is not in the profile", () => {
    const cv = cvForJob(
      recipe(),
      snapshot,
      "s",
      [req("Python", { must: true, bulletId: "b9" })],
      null,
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
})

describe("cvForJob: skills", () => {
  it("lists the skills the posting names first, then the variant's order", () => {
    const cv = cvForJob(
      { ...variant, skillQuota: 3 },
      snapshot,
      "s",
      [req("We use SQL and Cypress", { must: true, covered: false })],
      null,
    )
    expect(cv.selectedSkills.map((s) => s.name)).toEqual([
      "SQL",
      "Cypress",
      "Git",
    ])
  })

  it("ranks the whole profile, not only the variant's list", () => {
    const cv = cvForJob(
      { ...variant, skillOrder: ["Git"], skillQuota: 2 },
      snapshot,
      "s",
      [req("Python", { must: true, covered: false })],
      null,
    )
    expect(cv.selectedSkills.map((s) => s.name)).toEqual(["Python", "Git"])
  })

  it("puts a must-have before a nice-to-have", () => {
    const cv = cvForJob(
      { ...variant, skillQuota: 2 },
      snapshot,
      "s",
      [
        req("Docker", { covered: false }),
        req("SQL", { must: true, covered: false }),
      ],
      null,
    )
    expect(cv.selectedSkills.map((s) => s.name)).toEqual(["SQL", "Docker"])
  })

  it("matches skills with symbols and does not match inside words", () => {
    const cv = cvForJob(
      { ...variant, skillQuota: 2 },
      snapshot,
      "s",
      [req("C# and .NET, not sqlite", { covered: false })],
      null,
    )
    expect(cv.selectedSkills.map((s) => s.name)).toEqual(["C#", ".NET"])
  })

  it("shows the variant's order when there are no requirements, up to the quota", () => {
    const cv = cvForJob({ ...variant, skillQuota: 3 }, snapshot, "s", [], null)
    expect(cv.selectedSkills.map((s) => s.name)).toEqual([
      "Git",
      "Docker",
      "TypeScript",
    ])
  })

  it("shows up to 14 when the variant sets no quota, and lists a skill once", () => {
    const cv = cvForJob(variant, snapshot, "s", [], null)
    expect(cv.selectedSkills).toHaveLength(8)
  })
})

describe("cvForJob: projects", () => {
  it("shows the variant's listed projects as they are, whatever the posting says", () => {
    const cv = cvForJob(
      variant,
      snapshot,
      "s",
      [req("Python and LangChain", { must: true, covered: false })],
      null,
    )
    expect(cv.selectedProjects.map((p) => p.name)).toEqual([
      "Visualizer",
      "Rag",
    ])
    expect(cv.selectedProjects.map((p) => p.bullets.length)).toEqual([1, 3])
  })

  it("leaves out a project the variant does not list", () => {
    const cv = cvForJob(
      { ...variant, projectIds: ["p2"] },
      snapshot,
      "s",
      [],
      null,
    )
    expect(cv.selectedProjects.map((p) => p.name)).toEqual(["Rag"])
  })
})

describe("cvForJob: one-page budgets lower the quotas", () => {
  const six = recipe({ bulletQuotas: { e1: 6, e2: 3 } })

  it("cuts bullets from every role's quota at each level, lowest ranked first", () => {
    const reqs = [req("SQL tuning", { must: true, bulletId: "b5" })]
    const level2 = cvForJob(six, snapshot, "s", reqs, LEVELS[2])
    expect(texts(level2, 0)).toHaveLength(4)
    expect(texts(level2, 0)[0]).toBe("Tuned SQL queries.")
    expect(texts(level2, 1)).toHaveLength(2)
  })

  it("never goes below two bullets in a role, or below a quota that is smaller", () => {
    const tightest = LEVELS[LEVELS.length - 1]
    const cv = cvForJob(
      recipe({ bulletQuotas: { e1: 6, e2: 1 } }),
      snapshot,
      "s",
      [req("x", {})],
      tightest,
    )
    expect(texts(cv, 0)).toHaveLength(2)
    expect(texts(cv, 1)).toHaveLength(1)
  })

  it("caps the skills at the level, below the quota", () => {
    const cv = cvForJob({ ...variant, skillQuota: 14 }, snapshot, "s", [], {
      bulletsCut: 0,
      skills: 3,
    })
    expect(cv.selectedSkills).toHaveLength(3)
  })

  it("never touches the projects", () => {
    const cv = cvForJob(six, snapshot, "s", [], LEVELS[LEVELS.length - 1])
    expect(cv.selectedProjects.map((p) => p.bullets.length)).toEqual([1, 3])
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
