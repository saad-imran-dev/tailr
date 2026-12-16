import { describe, expect, it } from "vitest"
import type { ProfileSnapshot } from "../../types"
import {
  MAX_GROUNDING_CHARS,
  checkGrounding,
  profileCorpus,
  scanGrounding,
} from "../grounding"

// The check must not be a way to stall the server: the input is capped, and a
// text at the cap is scanned in well under a second. The assertions are loose
// (5000 ms) so a slow machine does not fail them; the real times are in the
// report. A scan that grew with the square of the length took 286 s on 1 MB.
const LIMIT_MS = 5000

const sk = (name: string) => ({
  id: `s-${name}`,
  name,
  category: "Backend",
  proficiency: 4,
  yearsExperience: 2,
  notes: null,
})

const snapshot: ProfileSnapshot = {
  profile: {
    name: "Sara Bianchi",
    email: "sara@example.com",
    phone: null,
    location: "Padova, Italy",
    summary: "Backend engineer focused on NestJS and TypeScript.",
    githubUrl: null,
    linkedinUrl: null,
    portfolioUrl: null,
  },
  skills: [
    "TypeScript",
    "NestJS",
    "Node.js",
    "PostgreSQL",
    "AWS",
    "Docker",
    "Jest",
    "React",
  ].map(sk),
  experiences: [
    {
      id: "e1",
      company: "Aperture",
      role: "Software Engineer",
      location: "Remote",
      startDate: "2025-01-07",
      endDate: null,
      bullets: [
        {
          id: "b1",
          text: "Built NestJS microservices serving 40k monthly users",
          skills: ["NestJS"],
          metric: "40k monthly users",
        },
        {
          id: "b2",
          text: "Cut p95 latency by 35% with PostgreSQL",
          skills: [],
          metric: "35% lower latency",
        },
      ],
    },
  ],
  projects: [],
  education: [
    {
      id: "d1",
      institution: "University of Padova",
      degree: "Master of Science",
      field: "Computer Engineering",
      country: "Italy",
      startDate: "2024-10-01",
      endDate: null,
    },
  ],
}

const POSTING =
  "Moneta Labs builds payments in Milan. We use Kafka and Kubernetes."
const NOW = new Date("2026-12-16T00:00:00Z")
const run = (text: string) =>
  checkGrounding(text, snapshot, POSTING, ["Moneta Labs", "Backend Engineer"], {
    now: NOW,
  })
const timed = (text: string) => {
  const start = performance.now()
  const issues = run(text)
  return { issues, ms: performance.now() - start }
}
const fill = (unit: string, length: number) =>
  unit.repeat(Math.ceil(length / unit.length)).slice(0, length)

describe("the input cap", () => {
  it("is 20,000 characters", () => {
    expect(MAX_GROUNDING_CHARS).toBe(20_000)
  })

  it("refuses 1 MB at once, with one issue and no scan", () => {
    const { issues, ms } = timed(fill("Alpha Beta Gamma ", 1_000_000))
    expect(ms).toBeLessThan(LIMIT_MS)
    expect(issues).toHaveLength(1)
    expect(issues[0]).toMatch(/input too long/i)
  })

  it("refuses one character over the cap and scans a text exactly at it", () => {
    expect(run(fill("a ", MAX_GROUNDING_CHARS + 1)).join(" ")).toMatch(
      /input too long/i,
    )
    expect(run(fill("a ", MAX_GROUNDING_CHARS)).join(" ")).not.toMatch(
      /input too long/i,
    )
  })

  it("counts characters, not the text after normalising", () => {
    // Zero-width characters are removed later, but they are still input.
    expect(run("​".repeat(MAX_GROUNDING_CHARS + 1)).join(" ")).toMatch(
      /input too long/i,
    )
  })
})

describe("a text at the cap is scanned fast", () => {
  it.each([
    ["repeated capitalised words", "Alpha Beta Gamma Delta "],
    ["repeated numbers", "Cut 40% and 12 users, 3.5M and 99.9% over 5 years. "],
    [
      "repeated technology names",
      "Terraform Kubernetes Kafka Redis Docker React. ",
    ],
    ["repeated sentences", "I built things. Then I shipped them. "],
    [
      "repeated multipliers and names",
      "Doubled it twice with Google Cloud and Stanford University. ",
    ],
    ["one long line without spaces", "x"],
  ])("%s", (_name, unit) => {
    const { ms } = timed(fill(unit, MAX_GROUNDING_CHARS))
    expect(ms).toBeLessThan(LIMIT_MS)
  })

  it("does not take much longer for twice the size of a text that is allowed", () => {
    // Doubling the input may not multiply the time by more than a loose factor;
    // a quadratic scan grows by about four. Both sizes are under the cap.
    const small = fill("Alpha Beta Gamma Delta ", 8_000)
    const large = fill("Alpha Beta Gamma Delta ", 16_000)
    run(small)
    const a = timed(small).ms
    const b = timed(large).ms
    expect(b).toBeLessThan(Math.max(a * 8, 200))
  })
})

describe("the scan itself is linear", () => {
  // Far past the cap, through the uncapped scan: a scan that grows with the
  // square of the length (a slice from the start of the text for every word, or
  // a pattern that backtracks along a run of capitals) needs many seconds here.
  const BIG = 300_000
  const corpus = profileCorpus(snapshot)
  it.each([
    ["capitalised words", "Alpha Beta Gamma Delta "],
    ["numbers", "Cut 40% and 12 users, 3.5M and 99.9% over 5 years. "],
    [
      "years followed by words",
      "Since 2024 Aperture built 2025 things and 2026 plans. ",
    ],
    ["sentences", "I built things. Then I shipped them. "],
    [
      "names and schools",
      "Stanford University and University of Oxford, Google Cloud. ",
    ],
  ])("%s, %s characters", (_name, unit) => {
    const start = performance.now()
    scanGrounding(fill(unit, BIG), corpus, POSTING, ["Moneta Labs"], {
      now: NOW,
    })
    expect(performance.now() - start).toBeLessThan(LIMIT_MS)
  })
})
