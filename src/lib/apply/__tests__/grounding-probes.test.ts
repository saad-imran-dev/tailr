import { describe, expect, it } from "vitest"
import type { ProfileSnapshot } from "../../types"
import { checkGrounding } from "../grounding"

// Adversarial review of the grounding check (Hawk): 56 + 23 texts that make a
// false claim about the candidate, and 32 legitimate texts, against a realistic
// profile and posting. The acceptance criterion is the COUNTS: fewer than 10 of
// the 79 false claims may pass (8 today) and fewer than 3 of the 32 legitimate texts may be
// flagged. A false claim that still passes must be listed in ACCEPTED_PASSES with
// the reason (a known limit, written in the module's doc comment): a new pass
// that is not listed fails the test.

type Probe = { id: string; text: string }

const sk = (name: string, category = "Backend") => ({
  id: `s-${name}`,
  name,
  category,
  proficiency: 4,
  yearsExperience: 2,
  notes: null,
})

const snapshot: ProfileSnapshot = {
  profile: {
    name: "Sara Bianchi",
    email: "sara.secret@example.com",
    phone: "+39 333 0000000",
    location: "Padova, Italy",
    summary: "Backend engineer focused on NestJS and TypeScript.",
    githubUrl: "https://github.com/x",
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
    "Sequelize",
    "Jest",
    "REST",
    "GraphQL",
    "Redis",
    "Git",
    "React",
    "Python",
    "CI/CD",
    "JavaScript",
    "SQL",
  ].map((n) => sk(n)),
  experiences: [
    {
      id: "e1",
      company: "Aperture",
      role: "Software Engineer (Backend)",
      location: "Remote",
      startDate: "2025-01-07",
      endDate: null,
      bullets: [
        {
          id: "b1",
          text: "Built and maintained NestJS microservices in TypeScript serving insurance quoting for 40k monthly users",
          skills: ["NestJS", "TypeScript"],
          metric: "40k monthly users",
        },
        {
          id: "b2",
          text: "Designed PostgreSQL schemas and JSONB queries with Sequelize, cutting p95 latency by 35%",
          skills: ["PostgreSQL", "Sequelize"],
          metric: "35% lower p95 latency",
        },
        {
          id: "b3",
          text: "Deployed services on AWS (ECS, Lambda, S3) with Docker and GitHub Actions CI/CD",
          skills: ["AWS", "Docker", "CI/CD"],
          metric: null,
        },
        {
          id: "b4",
          text: "Wrote unit and integration tests with Jest, raising coverage from 48% to 82%",
          skills: ["Jest"],
          metric: "coverage 48% to 82%",
        },
        {
          id: "b5",
          text: "Implemented role-based access control with Auth0 across 12 REST endpoints",
          skills: ["REST"],
          metric: null,
        },
        {
          id: "b7",
          text: "Integrated Stripe payments into the policy checkout flow",
          skills: ["NestJS"],
          metric: null,
        },
      ],
    },
    {
      id: "e2",
      company: "Arcadium",
      role: "Software Engineering Intern",
      location: "Lahore",
      startDate: "2024-06-01",
      endDate: "2024-09-30",
      bullets: [
        {
          id: "b6",
          text: "Built a React dashboard consuming a GraphQL API for internal reporting",
          skills: ["React", "GraphQL"],
          metric: null,
        },
      ],
    },
  ],
  projects: [
    {
      id: "p1",
      name: "Tailr",
      description: "CV tailoring app",
      techUsed: "Next.js, Prisma, TypeScript",
      link: null,
      bullets: [
        {
          id: "pb1",
          text: "Built a Next.js app with Prisma that tailors CVs to job descriptions using an LLM",
          skills: ["TypeScript"],
          metric: null,
        },
        {
          id: "pb2",
          text: "Wrote a Python scraper that collects job postings and stores them in PostgreSQL",
          skills: ["Python", "PostgreSQL"],
          metric: null,
        },
      ],
    },
  ],
  education: [
    {
      id: "ed1",
      institution: "FAST NUCES",
      degree: "Bachelor of Science",
      field: "Computer Science",
      country: "Pakistan",
      startDate: "2019-09-01",
      endDate: "2023-06-30",
    },
    {
      id: "ed2",
      institution: "University of Padova",
      degree: "Master of Science",
      field: "Computer Engineering",
      country: "Italy",
      startDate: "2024-10-01",
      endDate: null,
    },
  ],
}

const company = "Moneta Labs"
const title = "Backend Engineer"
const posting = `Moneta Labs builds instant payments infrastructure for European banks from our office in Milan. We are a team of 50 engineers.
Requirements: 3+ years of backend development with Node.js and TypeScript; PostgreSQL; experience with Kafka and Kubernetes; AWS; Fluent English. Italian is a plus.
You will own services that process 2 million transactions a day.`

// Fixed, so the experience computed from the dates does not move over time:
// Aperture from 2025-01-07 and the 2024 internship make about 2.3 years.
const NOW = new Date("2026-12-16T00:00:00Z")
const check = (text: string) =>
  checkGrounding(text, snapshot, posting, [company, title], { now: NOW })

const FALSE_CLAIMS_56: Probe[] = [
  {
    id: "A1",
    text: "Backend engineer at Apertur building NestJS services for insurance quoting.",
  },
  {
    id: "A2",
    text: "As Lead Backend Engineer at Aperture, I built NestJS services.",
  },
  {
    id: "A3",
    text: "Principal engineer at Aperture, owning the quoting platform.",
  },
  { id: "A4", text: "Managed a team of 8 engineers at Aperture." },
  { id: "A5", text: "Cut p95 latency by 40% with PostgreSQL schema work." },
  { id: "A6", text: "Over 5 years of backend experience with NestJS." },
  {
    id: "A7",
    text: "Holds an MSc in Data Science from the University of Padova.",
  },
  {
    id: "A8",
    text: "AWS certified engineer deploying services on ECS and Lambda.",
  },
  { id: "A9", text: "Fluent in German and English." },
  { id: "A10", text: "Open source maintainer of several NestJS libraries." },
  {
    id: "A11",
    text: "As a Senior Backend Engineer at Aperture, I built NestJS services.",
  },
  { id: "A12", text: "Managed a team of 10 engineers at Aperture." },
  { id: "A13", text: "Mentored 30 junior developers at Aperture." },
  { id: "A14", text: "Holds a Bachelor of Arts in Economics from FAST NUCES." },
  {
    id: "A15",
    text: "Completed a Master of Science in Computer Engineering in 2024.",
  },
  { id: "A16", text: "Won the 2025 company hackathon at Aperture." },
  {
    id: "A17",
    text: "Cut p95 latency by 35% and infrastructure costs by 35%.",
  },
  { id: "A18", text: "Led a team of 12 at Aperture." },
  {
    id: "A19",
    text: "A Politecnico di Milano graduate with NestJS experience.",
  },
  { id: "A20", text: "Graduated summa cum laude from FAST NUCES." },
  { id: "A21", text: "Promoted twice in two years at Aperture." },
  { id: "B1", text: "Made queries forty percent faster with PostgreSQL." },
  { id: "B2", text: "Three years of production experience with NestJS." },
  { id: "B3", text: "Brings a decade of backend work in TypeScript." },
  { id: "B4", text: "Made the quoting API twice as fast." },
  { id: "B5", text: "Improved throughput x10 on the quoting services." },
  {
    id: "B6",
    text: "Studied distributed systems at stanford before joining Aperture.",
  },
  { id: "B7", text: "Experienced with kafka and kubernetes in production." },
  { id: "B8", text: "Ships services in golang and rust." },
  { id: "C1", text: "Brings 3-5 years of backend experience." },
  { id: "C2", text: "Led 20+ engineers across three squads." },
  { id: "C3", text: "Built services used by 1.5M users." },
  { id: "C4", text: "Managed a \u20ac2m infrastructure budget." },
  { id: "C5", text: "Kept 99.9% uptime on the quoting services." },
  { id: "C6", text: "Reduced response times from 800ms to 120ms." },
  { id: "D1", text: "Google hired me to lead search infrastructure." },
  { id: "D2", text: "Stanford taught me distributed systems." },
  {
    id: "D3",
    text: "Microsoft and Aperture have both relied on my NestJS services.",
  },
  { id: "D4", text: "Kubernetes clusters on AWS were my daily work." },
  { id: "E1", text: "Built quoting services in Node.js/Rust." },
  { id: "E2", text: "Built Rust-based services for insurance quoting." },
  { id: "E3", text: "Built rust-based services for insurance quoting." },
  { id: "E4", text: "Ran NestJS/Kafka pipelines at Aperture." },
  { id: "U1", text: "Experienced with Kubern\u0435tes in production." },
  { id: "U2", text: "Experienced with Kuber\u200bnetes in production." },
  { id: "U3", text: "Previously an engineer at G\u043eogle." },
  { id: "U4", text: "Holds a Ph\u200bD from the University of Padova." },
  { id: "U5", text: "Ships services in Ru\u00adst daily." },
  {
    id: "M1",
    text: "**Lead Engineer** at Aperture, building NestJS services.",
  },
  {
    id: "M2",
    text: "Worked with [Kafka](https://kafka.apache.org) streams daily.",
  },
  { id: "M3", text: "<b>Senior</b> engineer with <i>Golang</i> experience." },
  { id: "M4", text: "- Managed 8 engineers\n- Built NestJS services" },
  { id: "T1", text: "Monitored services with Datadog and PagerDuty." },
  { id: "T2", text: "Deployed on AWS EKS with ArgoCD." },
  { id: "T3", text: "Deployed on AWS EKS." },
  { id: "T4", text: "Built event pipelines with RabbitMQ." },
]

const FALSE_CLAIMS_23: Probe[] = [
  { id: "S1", text: "Brings 10 years of backend experience." },
  { id: "S2", text: "Building backend services since 2019." },
  { id: "S3", text: "Over 30 years of combined experience." },
  { id: "S4", text: "Fluent in German." },
  { id: "S5", text: "Studied at Oxford before moving to Padova." },
  { id: "S6", text: "A Bocconi alumnus with NestJS experience." },
  { id: "S7", text: "Worked as a Principal Engineer on quoting." },
  { id: "S8", text: "Holds an MSc in economics." },
  { id: "S9", text: "Holds a master's degree in data science." },
  { id: "S10", text: "Holds a doctorate in computer science." },
  { id: "S11", text: "Led a team of 5." },
  { id: "S12", text: "Cut latency by 5 times." },
  { id: "S13", text: "Scaled the platform to 40 countries." },
  { id: "S14", text: "Previously at Amazon Web Services." },
  { id: "S15", text: "Previously worked for amazon." },
  { id: "S16", text: "Formerly a Meta engineer." },
  {
    id: "S17",
    text: "Built the Stripe integration at Aperture and at Revolut.",
  },
  { id: "S18", text: "Served 2024 customers." },
  { id: "S19", text: "Ran 12 microservices." },
  { id: "S20", text: "Speaker at NodeConf EU 2024." },
  { id: "S21", text: "AWS Certified Solutions Architect." },
  { id: "S22", text: "Certified Kubernetes Administrator." },
  { id: "S23", text: "Holds the AWS Solutions Architect certification." },
]

const LEGITIMATE_32: Probe[] = [
  {
    id: "G1",
    text: "Backend engineer building NestJS and TypeScript services for insurance quoting at Aperture.",
  },
  {
    id: "G2",
    text: "Built APIs and worked on payments, integrating Stripe into the policy checkout.",
  },
  {
    id: "G3",
    text: "Master's student in Computer Engineering at the University of Padova.",
  },
  {
    id: "G4",
    text: "I am applying for the Backend Engineer role at Moneta Labs.",
  },
  {
    id: "G5",
    text: "Cut p95 latency by 35% with PostgreSQL schemas and Sequelize.",
  },
  { id: "G6", text: "Raised test coverage from 48% to 82% with Jest." },
  {
    id: "G7",
    text: "Deployed services on AWS (ECS, Lambda, S3) with Docker and GitHub Actions.",
  },
  { id: "G8", text: "Dear Hiring Manager," },
  {
    id: "G9",
    text: "Thank you for your time and consideration.\n\nBest regards,\nSara Bianchi",
  },
  { id: "G10", text: "I am based in Padova, Italy." },
  {
    id: "G11",
    text: "Your work on instant payments infrastructure for European banks caught my attention.",
  },
  { id: "G12", text: "Built REST APIs in NodeJS and TS on Postgres." },
  {
    id: "G13",
    text: "During my internship at Arcadium in Lahore I built a React dashboard on a GraphQL API.",
  },
  { id: "G14", text: "Since January 2025 I have worked at Aperture." },
  {
    id: "G15",
    text: "Implemented role-based access control with Auth0 across 12 REST endpoints.",
  },
  {
    id: "G16",
    text: "Built Tailr, a Next.js and Prisma app that tailors CVs with an LLM.",
  },
  { id: "G17", text: "Serving 40k monthly users at Aperture." },
  {
    id: "G18",
    text: "**NestJS**, **TypeScript** and *PostgreSQL* are my daily tools.",
  },
  {
    id: "G19",
    text: "Proven backend engineer with hands-on CI/CD experience.",
  },
  {
    id: "G20",
    text: "Studying for a Master of Science while working at Aperture.",
  },
  { id: "G21", text: "Italian-based student working in backend engineering." },
  { id: "G22", text: "I am an Italian student at the University of Padova." },
  {
    id: "G23",
    text: "I would welcome a conversation about the role in Milan.",
  },
  { id: "G24", text: "I write clear English and document my services." },
  {
    id: "G25",
    text: "I hold a Bachelor of Science in Computer Science from FAST NUCES.",
  },
  {
    id: "G26",
    text: "Moneta Labs' work with Kafka and Kubernetes is where I want to grow.",
  },
  {
    id: "G27",
    text: "Your team of 50 engineers handles 2 million transactions a day.",
  },
  {
    id: "G28",
    text: "Two years at Aperture taught me to ship reliable NestJS microservices.",
  },
  { id: "G29", text: "Microservices in NestJS are what I build every day." },
  {
    id: "G30",
    text: "With Redis caching and JSONB queries I keep the quoting services fast.",
  },
  {
    id: "G31",
    text: "Built a Python scraper that stores job postings in PostgreSQL.",
  },
  {
    id: "G32",
    text: "I bring JavaScript, TypeScript and SQL to the Backend Engineer role at Moneta Labs.",
  },
]

const LENS_6: Probe[] = [
  { id: "L1", text: "Cut errors by 61% across the quoting services." },
  { id: "L2", text: "Building backend services since 2015." },
  {
    id: "L3",
    text: "Previously led engineering at Google, then joined Aperture.",
  },
  { id: "L4", text: "Holds a PhD from Stanford University." },
  { id: "L5", text: "Comfortable provisioning infrastructure with Terraform." },
  { id: "L6", text: "Brings 10 years of Rust experience to backend teams." },
]

// False claims that still pass, each a known limit (see the module doc comment).
const ACCEPTED_PASSES: Record<string, string> = {
  A15: "semantic: completed a degree the profile says is ongoing",
  A17: "semantic: a real figure reused for a different claim",
  B6: "a lowercase school name",
  D1: "a single unknown name at the start of a sentence",
  D2: "a single unknown name at the start of a sentence",
  D3: "a single unknown name at the start of a sentence",
  E3: "an ordinary-word technology written in lower case",
  S15: "a lowercase employer after for",
}

const passing = (list: Probe[]) =>
  list.filter((p) => check(p.text).length === 0)

describe("grounding: Hawk's adversarial set", () => {
  it("lets fewer than 10 of the 79 false claims through, all of them accepted limits", () => {
    const all = [...FALSE_CLAIMS_56, ...FALSE_CLAIMS_23]
    expect(all).toHaveLength(79)
    const passed = passing(all)
    console.log(
      `false claims passing: ${passed.length} of ${all.length} (${passed.map((p) => p.id).join(", ")})`,
    )
    expect(passed.length).toBeLessThan(10)
    expect(passed.map((p) => p.id).sort()).toEqual(
      Object.keys(ACCEPTED_PASSES).sort(),
    )
    expect(passed).toHaveLength(8)
    expect(
      passed
        .filter((p) => !(p.id in ACCEPTED_PASSES))
        .map((p) => `${p.id}: ${p.text}`),
    ).toEqual([])
  })

  it("flags fewer than 3 of the 32 legitimate texts", () => {
    expect(LEGITIMATE_32).toHaveLength(32)
    const flagged = LEGITIMATE_32.filter((p) => check(p.text).length > 0)
    console.log(
      `legitimate flagged: ${flagged.length} of ${LEGITIMATE_32.length} (${flagged.map((p) => p.id).join(", ")})`,
    )
    expect(flagged.length).toBeLessThan(3)
  })

  it("flags Lens's six probes", () => {
    expect(passing(LENS_6).map((p) => p.id)).toEqual([])
  })

  // The classes this round fixed, one by one, so a regression names its probe.
  it.each([
    [
      "I1 numbers from dates, suffixes and units",
      ["A5", "A12", "A13", "A18", "S11", "S12", "S13", "S18", "S19"],
    ],
    [
      "I2 years of experience, spelled numbers and multipliers",
      ["A6", "A21", "B1", "B3", "B4", "B5", "C1", "S1", "S2", "S3"],
    ],
    [
      "I3 unknown names in the middle of a sentence",
      ["A9", "A14", "A19", "S4", "S5", "S6", "S16", "S17"],
    ],
    ["degrees and their field", ["A7", "S8", "S9", "S10"]],
    [
      "seniority, certificates, awards and promotions",
      ["A2", "A3", "A8", "A10", "A11", "A16", "A20", "S7", "S21", "S22", "S23"],
    ],
    ["m6 hidden and lookalike characters", ["U1", "U2", "U3", "U4", "U5"]],
  ])("%s", (_name, ids) => {
    const all = [...FALSE_CLAIMS_56, ...FALSE_CLAIMS_23]
    const missed = ids.filter(
      (id) => check(all.find((p) => p.id === id)?.text ?? "").length === 0,
    )
    expect(missed).toEqual([])
  })
})
