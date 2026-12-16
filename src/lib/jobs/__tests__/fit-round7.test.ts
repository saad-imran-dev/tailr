import { describe, expect, it } from "vitest"
import type { ProfileSnapshot } from "../../types"
import { NOW, profile } from "../__fixtures__/fit-postings"
import { IMPLIED_SKILLS, matchRequirement, scoreJob } from "../fit"

const match = (
  text: string,
  over: { core?: boolean; must?: boolean } = {},
  s: ProfileSnapshot = profile,
) =>
  matchRequirement(
    { text, must: over.must ?? true, kind: "skill", core: over.core ?? false },
    s,
    NOW,
  )

const withSkills = (...names: string[]): ProfileSnapshot => ({
  ...profile,
  skills: names.map((name, i) => ({
    id: `s${i}`,
    name,
    category: "X",
    proficiency: 4,
    yearsExperience: 2,
    notes: null,
  })),
  experiences: [],
  projects: [],
})

// Hawk's 13 ordinary lines that covered in round 5 and missed in round 6.
const ORDINARY = [
  "SQL and NoSQL databases",
  "Relational databases (PostgreSQL, MySQL)",
  "CI/CD pipelines (GitHub Actions, Jenkins)",
  "Testing frameworks (Jest, Mocha)",
  "Databases: PostgreSQL, MySQL or SQL Server",
  "Experience with cloud services (AWS preferred)",
  "Familiarity with Docker; Kubernetes is a plus",
  "Docker and Kubernetes",
  "Experience with microservices, Docker and Kubernetes",
  "Node.js and Express",
  "PostgreSQL and MongoDB",
  "Node.js, TypeScript, PostgreSQL and Kafka",
  "Node.js backend development with NestJS and TypeORM",
]

describe("ordinary lines are covered again (C1)", () => {
  it.each(ORDINARY)("covers, or earns at least half credit for, %s", (text) => {
    const m = match(text)
    expect(m.covered).toBe(true)
    expect(m.credit ?? 1).toBeGreaterThanOrEqual(0.5)
  })

  it("covers more of Hawk's 27 lines that round 5 covered", () => {
    for (const text of [
      "Backend services in Node.js with PostgreSQL",
      "TypeScript (Node.js), Docker, AWS",
      "Experience with Jest or similar",
      "REST APIs (OpenAPI/Swagger)",
      "AWS (ECS, Lambda, DynamoDB)",
      "Strong TypeScript and Node.js",
      "Microservices with NestJS",
      "ORMs such as Sequelize, TypeORM or Prisma",
    ]) {
      expect([text, match(text).covered]).toEqual([text, true])
    }
  })
})

describe("strict only for a core requirement (C1a)", () => {
  const PROBES = [
    "Rust and TypeScript",
    "TypeScript and Rust",
    "Java and TypeScript",
    "Angular and TypeScript",
    "Python and Django",
    "Go and PostgreSQL",
    "Django with PostgreSQL",
    "Elixir/Phoenix with PostgreSQL",
    "AWS and GCP certifications",
  ]

  it.each(PROBES)("a core line %s still misses", (text) => {
    const m = match(text, { core: true })
    expect(m.covered).toBe(false)
    expect(m.credit ?? 0).toBe(0)
  })

  it("gives a non-core conjunction fractional credit: Python and Django is 0.5", () => {
    expect(match("Python and Django")).toMatchObject({
      covered: true,
      partial: true,
      credit: 0.5,
    })
  })

  it("gives 3 of 4 known parts 0.75", () => {
    expect(match("Node.js, TypeScript, PostgreSQL and Kafka")).toMatchObject({
      covered: true,
      partial: true,
      credit: 0.75,
    })
  })

  it("gives credit 1 and no partial marker when every part is covered", () => {
    const m = match("Node.js and TypeScript")
    expect(m).toMatchObject({ covered: true })
    expect(m.partial).not.toBe(true)
    expect(m.credit ?? 1).toBe(1)
  })

  it("shows a requirement under half credit as not covered, with its credit", () => {
    const m = match("Python, Rust, Zig and Elixir")
    expect(m.covered).toBe(false)
    expect(m.partial).toBe(true)
    expect(m.credit).toBe(0.25)
  })

  it("earns nothing when no part is covered", () => {
    expect(match("Rust and Zig")).toMatchObject({ covered: false })
    expect(match("Rust and Zig").credit ?? 0).toBe(0)
  })

  it("a core line with an unknown part still gates the score", async () => {
    const out = await scoreJob(
      { title: "T", company: "C", description: "D" },
      profile,
      [],
      NOW,
      (async (req: { schema: { parse: (x: unknown) => unknown } }) =>
        req.schema.parse({
          requirements: [
            {
              text: "Python and Django",
              must: true,
              kind: "skill",
              core: true,
            },
            { text: "PostgreSQL", must: true, kind: "skill", core: false },
            { text: "Docker", must: true, kind: "skill", core: false },
          ],
          summary: "s",
        })) as never,
    )
    expect(out.blockers).toEqual(["Missing core stack: Python and Django"])
    expect(out.score).toBe(2.9)
  })

  it("coverage uses the credit, not a flat 0 or 1", async () => {
    const run = (text: string) =>
      scoreJob(
        { title: "T", company: "C", description: "D" },
        profile,
        [],
        NOW,
        (async (req: { schema: { parse: (x: unknown) => unknown } }) =>
          req.schema.parse({
            requirements: [
              { text, must: true, kind: "skill" },
              { text: "Kubernetes", must: true, kind: "skill" },
            ],
            summary: "s",
          })) as never,
      )
    // 1 + 4 * (credit + 0) / 2
    expect((await run("Node.js and TypeScript")).score).toBe(3)
    expect((await run("Python and Django")).score).toBe(2)
    expect((await run("Node.js, TypeScript, PostgreSQL and Kafka")).score).toBe(
      2.5,
    )
  })
})

describe("example lists are alternatives (C1b)", () => {
  it.each([
    "Relational databases (PostgreSQL, MySQL)",
    "Relational databases (MySQL, PostgreSQL)",
    "Testing frameworks (Mocha, Jest)",
    "ORMs such as TypeORM, Prisma or Hibernate",
    "Cloud providers, e.g. GCP or AWS",
    "Queues including RabbitMQ and Redis",
    "Languages like Rust, Go or TypeScript",
    "CI/CD tools for example Jenkins, GitHub Actions",
  ])("covers %s through any one example", (text) => {
    expect(match(text, { core: true }).covered).toBe(true)
  })

  it.each([
    "Relational databases (Oracle, DB2)",
    "ORMs such as Hibernate or Doctrine",
    "Cloud providers e.g. GCP or Azure",
    "Terraform (IaC)",
  ])("does not cover %s when none of its examples is known", (text) => {
    expect(match(text).covered).toBe(false)
  })

  it("keeps a bracket after a known skill as a qualifier, as before", () => {
    for (const text of [
      "Postgres (RDS)",
      "AWS (Lambda, SQS)",
      "Node.js (v20)",
    ]) {
      expect(match(text, { core: true }).covered).toBe(true)
    }
  })
})

describe("category nouns are not technologies (C1c)", () => {
  it("counts SQL and NoSQL databases as two technical parts, not three", () => {
    const sqlOnly = withSkills("SQL")
    expect(match("SQL and NoSQL databases", {}, sqlOnly).credit).toBe(0.5)
  })

  it.each([
    "Databases",
    "Frameworks and libraries",
    "Tools and platforms",
    "Cloud providers",
    "Stacks and systems",
    "Practices and technologies",
  ])(
    "%s alone is not an unknown technology: it never fails a core line",
    (text) => {
      // a core line made of Docker and a category word is Docker
      const m = match(`Docker and ${text}`, { core: true })
      expect(m.covered).toBe(true)
    },
  )
})

describe("plus tails make a requirement nice-to-have (C1d)", () => {
  it.each([
    "Kafka is a plus",
    "Kubernetes experience is a plus",
    "Terraform is a bonus",
    "Rust is nice to have",
    "Go is preferred",
    "Terraform, a plus",
    "GraphQL are a plus",
    "Kafka is an advantage",
  ])("%s is not a must-have and never core", (text) => {
    const m = match(text, { core: true })
    expect(m.must).toBe(false)
    expect(m.core).toBe(false)
  })

  it("leaves an ordinary requirement alone", () => {
    expect(match("Docker", { core: true })).toMatchObject({
      must: true,
      core: true,
    })
  })

  it("is never a blocker, and does not use up a core slot", async () => {
    const out = await scoreJob(
      { title: "T", company: "C", description: "D" },
      profile,
      [],
      NOW,
      (async (req: { schema: { parse: (x: unknown) => unknown } }) =>
        req.schema.parse({
          requirements: [
            { text: "Kafka is a plus", must: true, kind: "skill", core: true },
            { text: "Rust", must: true, kind: "skill", core: true },
            { text: "TypeScript", must: true, kind: "skill", core: true },
          ],
          summary: "s",
        })) as never,
    )
    expect(out.coreCount).toBe(2)
    expect(out.blockers).toEqual(["Missing core stack: Rust"])
    expect(out.requirements[0]).toMatchObject({ must: false, core: false })
  })

  it("a tail is not parsed as a technology: Docker plus a plus-tail line is covered", () => {
    expect(match("Docker; Kubernetes is a plus").covered).toBe(true)
  })
})

describe("implied skills (C1e)", () => {
  it("is a small constant table", () => {
    expect(Object.keys(IMPLIED_SKILLS).sort()).toEqual(
      [
        "aws",
        "docker",
        "express",
        "github actions",
        "jenkins",
        "jest",
        "mocha",
        "mongodb",
        "mysql",
        "nestjs",
        "postgresql",
        "redis",
        "typescript",
      ].sort(),
    )
  })

  it("NestJS implies Express and Node.js", () => {
    const nest = withSkills("NestJS")
    expect(match("Express", {}, nest).covered).toBe(true)
    expect(match("Node.js", {}, nest).covered).toBe(true)
    expect(match("Node.js and Express", { core: true }, nest).covered).toBe(
      true,
    )
  })

  it("Express implies Node.js", () => {
    expect(match("Node.js", {}, withSkills("Express")).covered).toBe(true)
  })

  it("Redis and MongoDB imply NoSQL", () => {
    for (const skill of ["Redis", "MongoDB"]) {
      expect(match("NoSQL databases", {}, withSkills(skill)).covered).toBe(true)
      expect(
        match("SQL and NoSQL", { core: true }, withSkills(skill, "SQL"))
          .covered,
      ).toBe(true)
    }
  })

  it("PostgreSQL and MySQL imply SQL and relational databases", () => {
    for (const skill of ["PostgreSQL", "MySQL"]) {
      expect(match("SQL", {}, withSkills(skill)).covered).toBe(true)
      expect(match("Relational databases", {}, withSkills(skill)).covered).toBe(
        true,
      )
    }
  })

  it("Jest and Mocha imply testing frameworks, GitHub Actions and Jenkins imply CI/CD", () => {
    expect(match("Testing frameworks", {}, withSkills("Mocha")).covered).toBe(
      true,
    )
    expect(match("CI/CD", {}, withSkills("Jenkins")).covered).toBe(true)
  })

  it("Docker implies containers, TypeScript implies JavaScript, AWS implies cloud", () => {
    expect(match("Containers", {}, withSkills("Docker")).covered).toBe(true)
    expect(match("JavaScript", {}, withSkills("TypeScript")).covered).toBe(true)
    expect(match("Cloud", {}, withSkills("AWS")).covered).toBe(true)
  })

  it("does not imply the other direction", () => {
    expect(match("NestJS", {}, withSkills("Express")).covered).toBe(false)
    expect(match("Express", {}, withSkills("Node.js")).covered).toBe(false)
    expect(match("PostgreSQL", {}, withSkills("SQL")).covered).toBe(false)
    expect(match("TypeScript", {}, withSkills("JavaScript")).covered).toBe(
      false,
    )
    expect(match("Redis", {}, withSkills("MongoDB")).covered).toBe(false)
    expect(match("Docker", {}, withSkills("Kubernetes")).covered).toBe(false)
  })

  it("still lets a different stack miss: Python and Django for a NestJS profile", () => {
    expect(
      match("Python and Django", { core: true }, withSkills("NestJS")).covered,
    ).toBe(false)
  })
})

describe("sentence openers are prose unless they are technologies (O)", () => {
  it.each([
    "Familiar with Docker",
    "Expertise in Node.js and TypeScript",
    "Comfortable with TypeScript",
    "Skilled in Python",
    "Sound knowledge of SQL",
    "Exposure to PostgreSQL",
    "Competent in Git",
    "Fluent in TypeScript",
    "Thorough understanding of REST",
    "Mastery of Docker",
    "Intermediate PostgreSQL",
  ])("judges %s on its real technologies: covered", (text) => {
    expect(match(text, { core: true }).covered).toBe(true)
  })

  it.each([
    "Familiar with Kubernetes",
    "Expertise in Rust and Go",
    "Comfortable with Terraform",
    "Skilled in Django",
    "Exposure to Kafka",
    "Competent in Java",
  ])(
    "is uncovered only because the profile lacks the technology: %s",
    (text) => {
      expect(match(text, { core: true }).covered).toBe(false)
    },
  )

  it("still reads a technology at the start of a requirement as a technology", () => {
    for (const text of [
      "Rust and TypeScript",
      "Python and Django",
      "Django",
      "Java and TypeScript",
    ]) {
      expect(match(text, { core: true }).covered).toBe(false)
    }
  })

  it("reads the profile's own skills as technologies at the start too", () => {
    const s = withSkills("Zig", "TypeScript")
    expect(match("Zig and Rust", { core: true }, s).covered).toBe(false)
    expect(match("Zig and TypeScript", { core: true }, s).covered).toBe(true)
  })
})

describe("the extraction prompt asks for one requirement per technology (P)", () => {
  it("says so, with the split example and the exception", async () => {
    let system = ""
    await scoreJob(
      { title: "T", company: "C", description: "D" },
      profile,
      [],
      NOW,
      (async (req: {
        system: string
        schema: { parse: (x: unknown) => unknown }
      }) => {
        system = req.system
        return req.schema.parse({ requirements: [], summary: "s" })
      }) as never,
    )
    expect(system).toMatch(/one requirement for each technology/i)
    expect(system).toContain("Node.js, TypeScript and PostgreSQL")
    expect(system).toContain("three requirements")
    expect(system).toContain("RESTful API design")
    expect(system).toMatch(/at most three core/i)
  })
})
