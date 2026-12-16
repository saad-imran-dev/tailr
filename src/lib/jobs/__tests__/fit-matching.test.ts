import { describe, expect, it } from "vitest"
import type { ProfileSnapshot } from "../../types"
import { NOW, profile } from "../__fixtures__/fit-postings"
import { type MatchedRequirement, computeScore, matchRequirement } from "../fit"

const covered = (text: string, s: ProfileSnapshot = profile, must = true) =>
  matchRequirement({ text, must }, s, NOW).covered

describe("aliases and stemming: spellings of the profile's own stack are covered", () => {
  it.each([
    "Node",
    "NodeJS",
    "Node.JS backend",
    "Postgres",
    "Postgres or MySQL",
    "TS",
    "JS/TS",
    "Typescript",
    "Nest.js",
    "Amazon Web Services",
    "CI / CD",
    "CICD pipelines",
    "Restful APIs",
    "unit testing",
    "Jest or Mocha",
    "microservices",
    "Microservice architecture",
    "Dockerized services",
    "backend development",
    "API design",
  ])("covers %s", (text) => {
    expect(covered(text)).toBe(true)
  })

  it("covers a skill named by its alias when the profile lists the long name", () => {
    const s: ProfileSnapshot = {
      ...profile,
      skills: [{ ...profile.skills[0], name: "Kubernetes" }],
      experiences: [],
      projects: [],
    }
    expect(covered("Experience with k8s", s)).toBe(true)
    expect(covered("Golang", s)).toBe(false)
    const mongo: ProfileSnapshot = {
      ...s,
      skills: [{ ...profile.skills[0], name: "MongoDB" }],
    }
    expect(covered("Mongo", mongo)).toBe(true)
  })

  it("matches an alias in a bullet, not only in the requirement", () => {
    const s: ProfileSnapshot = {
      ...profile,
      skills: [{ ...profile.skills[0], name: "PostgreSQL" }],
      experiences: [
        {
          ...profile.experiences[0],
          bullets: [{ id: "x", text: "Tuned Postgres queries", skills: [] }],
        },
      ],
      projects: [],
    }
    expect(
      matchRequirement({ text: "PostgreSQL", must: true }, s, NOW),
    ).toMatchObject({
      covered: true,
      bulletId: "x",
    })
  })

  it("does not read a bare 'go' or 'nest' as the languages", () => {
    const s: ProfileSnapshot = {
      ...profile,
      skills: [
        { ...profile.skills[0], name: "Go" },
        { ...profile.skills[0], id: "n", name: "NestJS" },
      ],
      experiences: [],
      projects: [],
    }
    expect(covered("Willing to go the extra mile", s)).toBe(false)
    expect(covered("Golang", s)).toBe(true)
    expect(covered("Proficiency in Go", s)).toBe(true)
    expect(covered("Build a nest of services", s)).toBe(false)
  })

  it("does not let JS match inside Node.js", () => {
    const s: ProfileSnapshot = {
      ...profile,
      skills: [{ ...profile.skills[0], name: "JavaScript" }],
      experiences: [],
      projects: [],
    }
    expect(covered("JS", s)).toBe(true)
    expect(covered("Node.js", s)).toBe(false)
  })
})

describe("false coverage: generic words and near-name skills no longer cover", () => {
  it.each([
    "Writing unit tests in Java (JUnit)",
    "Building integration tests for Android apps",
    "Built systems that serve millions of users",
    "SQL Server and SSIS",
    "React Native mobile apps",
    "Experience with JavaScript frameworks like Angular",
    "PostgreSQL DBA with replication and tuning",
  ])("does not cover %s", (text) => {
    expect(covered(text)).toBe(false)
  })

  it("does not cover Python for data engineering with Airflow when it is the core, and earns half credit otherwise", () => {
    const text = "Python for data engineering with Airflow"
    expect(
      matchRequirement({ text, must: true, core: true }, profile, NOW).covered,
    ).toBe(false)
    expect(matchRequirement({ text, must: true }, profile, NOW)).toMatchObject({
      covered: true,
      partial: true,
      credit: 0.5,
    })
  })

  it("still covers the plain version of each", () => {
    for (const text of [
      "Python",
      "SQL",
      "React",
      "JavaScript",
      "PostgreSQL",
      "Writing unit and integration tests",
      "Python or R",
      "AWS, GCP or Azure",
      "Basic Git",
      "CI/CD pipelines",
    ]) {
      expect([text, covered(text)]).toEqual([text, true])
    }
  })
})

describe("REST, Make, Chef, Puppet, Unity and Bash only match with their exact case", () => {
  const withSkill = (name: string): ProfileSnapshot => ({
    ...profile,
    skills: [{ ...profile.skills[0], name }],
    experiences: [],
    projects: [],
  })

  it.each([
    ["REST", "Collaborate with the rest of the team"],
    ["Make", "We make sure the build passes"],
    ["Chef", "Our head chef is great"],
    ["Puppet", "A puppet show"],
    ["Unity", "A sense of unity"],
    ["Bash", "A bash on the head"],
  ])("%s is not read in: %s", (name, text) => {
    expect(covered(text, withSkill(name))).toBe(false)
  })

  it.each([
    ["REST", "Designing REST services"],
    ["Make", "Automation with Make"],
    ["Chef", "Configuration with Chef"],
    ["Puppet", "Configuration with Puppet"],
    ["Unity", "Experience in Unity"],
    ["Bash", "Scripting in Bash"],
  ])("%s is read in: %s", (name, text) => {
    expect(covered(text, withSkill(name))).toBe(true)
  })
})

const m = (over: Partial<MatchedRequirement>): MatchedRequirement => ({
  text: "r",
  must: true,
  covered: true,
  bulletId: null,
  evidence: null,
  ...over,
})
const run = (matched: MatchedRequirement[], signals: string[] = []) =>
  computeScore({ matched, requiredYears: null, experienceYears: 2, signals })

describe("computeScore: core stack", () => {
  it("weighs a core requirement double", () => {
    // core covered (2) + one covered (1) of 4 weight: 1 + 4 * 3/4
    expect(run([m({ core: true }), m({}), m({ covered: false })]).score).toBe(4)
    // core missed (0 of 2) + two covered (2) of 4 weight: 1 + 4 * 2/4 = 3, then
    // capped at 2.9 because the core is missing
    expect(run([m({ core: true, covered: false }), m({}), m({})]).score).toBe(
      2.9,
    )
  })

  it("adds a blocker naming each uncovered core requirement", () => {
    const out = run([
      m({ text: "Java", core: true, covered: false }),
      m({ text: "Spring Boot", core: true, covered: false }),
      m({ text: "SQL" }),
    ])
    expect(out.blockers).toEqual(["Missing core stack: Java; Spring Boot"])
  })

  it("adds no blocker when the core requirements are covered", () => {
    expect(run([m({ core: true }), m({ covered: false })]).blockers).toEqual([])
  })

  it("ignores a core flag on a nice-to-have, and on a years or soft line", () => {
    const out = run([
      m({}),
      m({ must: false, core: true, covered: false }),
      m({ kind: "years", core: true, covered: false }),
      m({ kind: "soft", core: true, covered: false }),
    ])
    expect(out).toEqual({ score: 5, blockers: [] })
  })

  it("puts the missing-core blocker after the years blocker", () => {
    const out = computeScore({
      matched: [m({ text: "Java", core: true, covered: false })],
      requiredYears: 9,
      experienceYears: 2,
      signals: [],
    })
    expect(out.blockers).toEqual([
      "Requires 9+ years; you have 2.0",
      "Missing core stack: Java",
    ])
  })
})

describe("computeScore: ghost signals", () => {
  it("does not charge a single ghost signal", () => {
    expect(run([m({})], ["No location"]).score).toBe(5)
  })

  it("charges two or more ghost signals 0.5, once", () => {
    expect(run([m({})], ["a", "b"]).score).toBe(4.5)
    expect(run([m({})], ["a", "b", "c", "d"]).score).toBe(4.5)
  })
})

describe("computeScore: core cap (R26)", () => {
  it("caps at 2.9 when a core item is uncovered, even if everything else is covered", () => {
    const out = run([
      m({ text: "Java", core: true, covered: false }),
      m({}),
      m({}),
      m({}),
      m({}),
      m({}),
      m({}),
      m({}),
    ])
    // uncapped: 1 + 4 * 7/9 = 4.1
    expect(out.score).toBe(2.9)
    expect(out.blockers).toEqual(["Missing core stack: Java"])
  })

  it("does not lift a score that is already lower", () => {
    const out = run([
      m({ core: true, covered: false }),
      m({ covered: false }),
      m({ covered: false }),
    ])
    expect(out.score).toBe(1)
  })

  it("does not apply when no core item is flagged", () => {
    expect(run([m({ covered: false }), m({}), m({}), m({}), m({})]).score).toBe(
      4.2,
    )
  })

  it("does not apply when every core item is covered", () => {
    expect(run([m({ core: true }), m({}), m({ covered: false })]).score).toBe(4)
  })

  it("does not apply for a core flag that is not in the basis", () => {
    expect(
      run([m({}), m({ must: false, core: true, covered: false })]).score,
    ).toBe(5)
  })
})

describe("computeScore: years penalty scales with the gap (R27)", () => {
  const years = (requiredYears: number, experienceYears = 2) =>
    computeScore({
      matched: [m({})],
      requiredYears,
      experienceYears,
      signals: [],
    })

  it.each([
    [1.0, 4], // exactly 1: unchanged
    [1.5, 3.8], // 1 + 0.5 * 0.5 = 1.25
    [2.73, 3.1], // 1 + 0.5 * 1.73 = 1.865
    [7.0, 2], // capped at 3
  ])("a gap of %s leaves %s", (gap, score) => {
    // experience 2, so required = 2 + gap; a hair over 1 is still "1"
    expect(years(2 + gap + (gap === 1 ? 1e-9 : 0)).score).toBe(score)
  })

  it("is exactly 1 at the edge of the grace, then grows by 0.5 per year", () => {
    expect(years(3.01).score).toBe(4)
    expect(years(4).score).toBe(3.5)
    expect(years(5).score).toBe(3)
  })

  it("is capped at 3", () => {
    expect(years(9).score).toBe(2)
    expect(years(50).score).toBe(2)
  })

  it("gives no blocker and no penalty within the grace (gap 0.9, 1.0)", () => {
    for (const req of [2.9, 3]) {
      expect(years(req)).toEqual({ score: 5, blockers: [] })
    }
  })

  it("keeps the blocker text", () => {
    expect(years(5).blockers).toEqual(["Requires 5+ years; you have 2.0"])
  })
})
