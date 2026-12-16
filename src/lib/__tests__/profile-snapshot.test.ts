import { beforeEach, describe, expect, it, vi } from "vitest"

const { prismaMock } = vi.hoisted(() => {
  const model = () => ({
    findFirst: vi.fn(),
    findMany: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
    delete: vi.fn(),
  })
  return {
    prismaMock: {
      profile: model(),
      skill: model(),
      experience: model(),
      project: model(),
      education: model(),
      language: model(),
      experienceBullet: model(),
      projectBullet: model(),
    },
  }
})
vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }))

import { loadProfileSnapshot } from "../profile-snapshot"

beforeEach(() => {
  vi.clearAllMocks()
  // Sensible empty defaults; individual tests override.
  prismaMock.profile.findFirst.mockResolvedValue(null)
  prismaMock.skill.findMany.mockResolvedValue([])
  prismaMock.experience.findMany.mockResolvedValue([])
  prismaMock.project.findMany.mockResolvedValue([])
  prismaMock.education.findMany.mockResolvedValue([])
  prismaMock.language.findMany.mockResolvedValue([])
})

describe("loadProfileSnapshot", () => {
  it("returns a null profile when none exists", async () => {
    const snapshot = await loadProfileSnapshot()
    expect(snapshot.profile).toBeNull()
    expect(snapshot.skills).toEqual([])
  })

  it("maps profile fields through", async () => {
    prismaMock.profile.findFirst.mockResolvedValue({
      id: "x",
      name: "Ada",
      email: "ada@example.com",
      phone: null,
      location: "London",
      summary: "Summary",
      githubUrl: "https://github.com/ada",
      linkedinUrl: null,
      portfolioUrl: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    })
    const { profile } = await loadProfileSnapshot()
    expect(profile).toEqual({
      name: "Ada",
      email: "ada@example.com",
      phone: null,
      location: "London",
      summary: "Summary",
      githubUrl: "https://github.com/ada",
      linkedinUrl: null,
      portfolioUrl: null,
    })
  })

  it("maps skills and drops the internal relation fields", async () => {
    prismaMock.skill.findMany.mockResolvedValue([
      {
        id: "s1",
        name: "TS",
        category: "Lang",
        proficiency: 5,
        yearsExperience: 6,
        notes: "primary",
      },
    ])
    const { skills } = await loadProfileSnapshot()
    expect(skills).toEqual([
      {
        id: "s1",
        name: "TS",
        category: "Lang",
        proficiency: 5,
        yearsExperience: 6,
        notes: "primary",
      },
    ])
  })

  it("formats experience dates as YYYY-MM-DD and flattens bullet skills to names", async () => {
    prismaMock.experience.findMany.mockResolvedValue([
      {
        id: "e1",
        company: "Co",
        role: "Eng",
        location: null,
        startDate: new Date("2020-03-15T00:00:00.000Z"),
        endDate: new Date("2022-06-30T00:00:00.000Z"),
        order: 0,
        bullets: [
          {
            id: "b1",
            text: "Did things",
            order: 0,
            skills: [{ name: "TS" }, { name: "Go" }],
          },
        ],
      },
    ])
    const { experiences } = await loadProfileSnapshot()
    expect(experiences[0].startDate).toBe("2020-03-15")
    expect(experiences[0].endDate).toBe("2022-06-30")
    expect(experiences[0].bullets[0].skills).toEqual(["TS", "Go"])
  })

  it("keeps a null endDate for ongoing experiences", async () => {
    prismaMock.experience.findMany.mockResolvedValue([
      {
        id: "e1",
        company: "Co",
        role: "Eng",
        location: null,
        startDate: new Date("2020-01-01T00:00:00.000Z"),
        endDate: null,
        order: 0,
        bullets: [],
      },
    ])
    const { experiences } = await loadProfileSnapshot()
    expect(experiences[0].endDate).toBeNull()
  })

  it("maps projects with flattened bullet skills", async () => {
    prismaMock.project.findMany.mockResolvedValue([
      {
        id: "p1",
        name: "Proj",
        description: "desc",
        techUsed: "TS",
        link: null,
        order: 0,
        bullets: [
          { id: "pb1", text: "built", order: 0, skills: [{ name: "TS" }] },
        ],
      },
    ])
    const { projects } = await loadProfileSnapshot()
    expect(projects[0].name).toBe("Proj")
    expect(projects[0].bullets[0].skills).toEqual(["TS"])
  })

  it("formats education dates and preserves nullable fields", async () => {
    prismaMock.education.findMany.mockResolvedValue([
      {
        id: "ed1",
        institution: "Uni",
        degree: "BSc",
        field: null,
        country: "UK",
        startDate: new Date("2015-09-01T00:00:00.000Z"),
        endDate: null,
        order: 0,
      },
    ])
    const { education } = await loadProfileSnapshot()
    expect(education[0]).toEqual({
      id: "ed1",
      institution: "Uni",
      degree: "BSc",
      field: null,
      country: "UK",
      startDate: "2015-09-01",
      endDate: null,
    })
  })

  it("maps languages with their proficiency, which may be null, when asked", async () => {
    prismaMock.language.findMany.mockResolvedValue([
      { id: "l1", name: "English", proficiency: "Fluent" },
      { id: "l2", name: "Italian", proficiency: null },
    ])
    const { languages } = await loadProfileSnapshot({ includeLanguages: true })
    expect(languages).toEqual([
      { name: "English", proficiency: "Fluent" },
      { name: "Italian", proficiency: null },
    ])
    expect(prismaMock.language.findMany).toHaveBeenCalledWith({
      orderBy: [{ name: "asc" }, { id: "asc" }],
    })
  })

  it("returns an empty languages list when there are none and they are asked for", async () => {
    expect(
      (await loadProfileSnapshot({ includeLanguages: true })).languages,
    ).toEqual([])
  })

  it("leaves languages out, and does not query them, by default (the Gemini payload)", async () => {
    prismaMock.language.findMany.mockResolvedValue([
      { id: "l1", name: "English", proficiency: "Fluent" },
    ])
    const snapshot = await loadProfileSnapshot()
    expect(snapshot).not.toHaveProperty("languages")
    expect(prismaMock.language.findMany).not.toHaveBeenCalled()
  })

  it("sends the same JSON to Gemini with and without the languages feature", async () => {
    prismaMock.profile.findFirst.mockResolvedValue({
      id: "x",
      name: "Ada",
      email: "ada@example.com",
      phone: null,
      location: "London",
      summary: "Summary",
      githubUrl: null,
      linkedinUrl: null,
      portfolioUrl: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    })
    prismaMock.skill.findMany.mockResolvedValue([
      {
        id: "s1",
        name: "TS",
        category: "L",
        proficiency: 4,
        yearsExperience: 2,
        notes: null,
      },
    ])
    prismaMock.language.findMany.mockResolvedValue([
      { id: "l1", name: "English", proficiency: "Fluent" },
    ])
    const gemini = JSON.stringify(await loadProfileSnapshot())
    const { languages, ...rest } = await loadProfileSnapshot({
      includeLanguages: true,
    })
    expect(languages).toHaveLength(1)
    // the only difference is the added key: everything else, in order, is byte for byte the same
    expect(gemini).toBe(JSON.stringify(rest))
    expect(gemini).not.toContain("English")
    expect(gemini).not.toContain("languages")
  })
})

describe("loadProfileSnapshot ordering", () => {
  type Order = Record<string, "asc" | "desc">
  const keys = (orderBy: Order | Order[] | undefined) =>
    ([] as Order[]).concat(orderBy ?? []).flatMap((o) => Object.entries(o))

  // A findMany that applies orderBy like the database does, to rows given in
  // the order the test chooses (the database makes no promise for ties).
  const sorted = <T extends Record<string, unknown>>(
    rows: T[],
    orderBy: Order | Order[] | undefined,
  ) =>
    [...rows].sort((a, b) => {
      for (const [key, dir] of keys(orderBy)) {
        const x = a[key] as string | number
        const y = b[key] as string | number
        if (x === y) continue
        return (x < y ? -1 : 1) * (dir === "asc" ? 1 : -1)
      }
      return 0
    })

  it("adds the id as the last key of every ordering", async () => {
    await loadProfileSnapshot({ includeLanguages: true })
    const calls = [
      prismaMock.skill.findMany.mock.calls[0][0],
      prismaMock.experience.findMany.mock.calls[0][0],
      prismaMock.experience.findMany.mock.calls[0][0].include.bullets,
      prismaMock.project.findMany.mock.calls[0][0],
      prismaMock.project.findMany.mock.calls[0][0].include.bullets,
      prismaMock.education.findMany.mock.calls[0][0],
      prismaMock.language.findMany.mock.calls[0][0],
    ]
    expect(calls).toHaveLength(7)
    for (const call of calls) {
      const order = keys(call.orderBy)
      expect(order.length).toBeGreaterThanOrEqual(2)
      expect(order[order.length - 1]).toEqual(["id", "asc"])
    }
  })

  it("renders bullets with equal order values the same way whatever the row order", async () => {
    const bullet = (id: string, order: number) => ({
      id,
      order,
      text: `text ${id}`,
      skills: [],
    })
    const rows = [
      bullet("c", 1),
      bullet("a", 1),
      bullet("b", 1),
      bullet("d", 0),
    ]
    const experience = (bullets: ReturnType<typeof bullet>[]) => ({
      id: "e1",
      company: "Co",
      role: "Dev",
      location: null,
      startDate: new Date("2025-01-01"),
      endDate: null,
      bullets,
    })
    const run = async (input: typeof rows) => {
      prismaMock.experience.findMany.mockImplementation(
        async (args: {
          include: { bullets: { orderBy: Order | Order[] } }
        }) => [experience(sorted(input, args.include.bullets.orderBy))],
      )
      const snapshot = await loadProfileSnapshot()
      return snapshot.experiences[0].bullets.map((b) => b.id)
    }
    const first = await run(rows)
    const second = await run([...rows].reverse())
    expect(first).toEqual(["d", "a", "b", "c"])
    expect(second).toEqual(first)
  })
})

describe("loadProfileSnapshot metrics", () => {
  const DEFAULT_JSON =
    '{"profile":{"name":"Ada","email":"a@x.io","phone":null,"location":"Milan, Italy","summary":"S","githubUrl":null,"linkedinUrl":null,"portfolioUrl":null},"skills":[{"id":"s1","name":"TypeScript","category":"Languages","proficiency":5,"yearsExperience":3,"notes":null}],"experiences":[{"id":"e1","company":"Aperture","role":"Engineer","location":null,"startDate":"2025-01-01","endDate":null,"bullets":[{"id":"b1","text":"Built services","skills":["TypeScript"]},{"id":"b2","text":"Wrote tests","skills":[]}]}],"projects":[{"id":"p1","name":"Tailr","description":"d","techUsed":"Next.js","link":null,"bullets":[{"id":"pb1","text":"Scores jobs","skills":[]}]}],"education":[{"id":"d1","institution":"University of Padova","degree":"MSc","field":null,"country":"Italy","startDate":"2024-09-01","endDate":null}]}'

  const withRows = () => {
    prismaMock.profile.findFirst.mockResolvedValue({
      name: "Ada",
      email: "a@x.io",
      phone: null,
      location: "Milan, Italy",
      summary: "S",
      githubUrl: null,
      linkedinUrl: null,
      portfolioUrl: null,
    })
    prismaMock.skill.findMany.mockResolvedValue([
      {
        id: "s1",
        name: "TypeScript",
        category: "Languages",
        proficiency: 5,
        yearsExperience: 3,
        notes: null,
      },
    ])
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
            metric: "40% fewer errors",
            skills: [{ name: "TypeScript" }],
          },
          { id: "b2", text: "Wrote tests", metric: null, skills: [] },
        ],
      },
    ])
    prismaMock.project.findMany.mockResolvedValue([
      {
        id: "p1",
        name: "Tailr",
        description: "d",
        techUsed: "Next.js",
        link: null,
        bullets: [
          {
            id: "pb1",
            text: "Scores jobs",
            metric: "20 jobs a day",
            skills: [],
          },
        ],
      },
    ])
    prismaMock.education.findMany.mockResolvedValue([
      {
        id: "d1",
        institution: "University of Padova",
        degree: "MSc",
        field: null,
        country: "Italy",
        startDate: new Date("2024-09-01"),
        endDate: null,
      },
    ])
  }

  it("leaves the default snapshot byte-identical to what it was before metrics existed", async () => {
    withRows()
    const json = JSON.stringify(await loadProfileSnapshot())
    expect(json).toBe(DEFAULT_JSON)
    expect(json).not.toContain("metric")
  })

  it("has no metric key at all when the option is off or false", async () => {
    withRows()
    for (const opts of [{}, { includeMetrics: false }]) {
      const snapshot = await loadProfileSnapshot(opts)
      for (const b of [
        ...snapshot.experiences[0].bullets,
        ...snapshot.projects[0].bullets,
      ]) {
        expect("metric" in b).toBe(false)
      }
    }
  })

  it("adds each bullet's metric, null when it has none, when asked", async () => {
    withRows()
    const snapshot = await loadProfileSnapshot({ includeMetrics: true })
    expect(snapshot.experiences[0].bullets.map((b) => b.metric)).toEqual([
      "40% fewer errors",
      null,
    ])
    expect(snapshot.projects[0].bullets.map((b) => b.metric)).toEqual([
      "20 jobs a day",
    ])
    // Everything else is unchanged.
    expect(snapshot.experiences[0].bullets[0]).toMatchObject({
      id: "b1",
      text: "Built services",
      skills: ["TypeScript"],
    })
  })

  it("can be combined with languages", async () => {
    withRows()
    prismaMock.language.findMany.mockResolvedValue([
      { name: "English", proficiency: "Native" },
    ])
    const snapshot = await loadProfileSnapshot({
      includeLanguages: true,
      includeMetrics: true,
    })
    expect(snapshot.languages).toHaveLength(1)
    expect(snapshot.experiences[0].bullets[0].metric).toBe("40% fewer errors")
  })
})
