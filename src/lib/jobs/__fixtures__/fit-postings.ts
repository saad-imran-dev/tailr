import type { ProfileSnapshot } from "../../types"
import type { RequirementKind } from "../fit"

// Twelve realistic postings and a realistic profile, for judging the fit score
// as a whole. The requirement lists are what the extraction prompt would
// plausibly return for each posting, with kind and core set the way that prompt
// defines them (a line that names one specific technology is a "skill" even when
// it states years; core marks the main language or framework; the prompt asks for
// one requirement for each technology, so a list such as "Node.js and TypeScript"
// is two requirements, while a category with examples stays one). They are not
// tuned to a score.

export const NOW = new Date("2026-12-16T12:00:00Z")

const skill = (name: string) => ({
  id: `s-${name}`,
  name,
  category: "Backend",
  proficiency: 4,
  yearsExperience: 2,
  notes: null,
})

// A NestJS/TypeScript backend engineer and master's student with 2.27 years of
// experience at NOW.
export const profile: ProfileSnapshot = {
  profile: {
    name: "Test Candidate",
    email: "candidate@example.com",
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
  ].map(skill),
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
        },
        {
          id: "b2",
          text: "Designed PostgreSQL schemas and JSONB queries with Sequelize, cutting p95 latency by 35%",
          skills: ["PostgreSQL", "Sequelize"],
        },
        {
          id: "b3",
          text: "Deployed services on AWS (ECS, Lambda, S3) with Docker and GitHub Actions CI/CD",
          skills: ["AWS", "Docker", "CI/CD"],
        },
        {
          id: "b4",
          text: "Wrote unit and integration tests with Jest, raising coverage from 48% to 82%",
          skills: ["Jest"],
        },
        {
          id: "b5",
          text: "Implemented role-based access control with Auth0 across 12 REST endpoints",
          skills: ["REST"],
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
        },
        {
          id: "pb2",
          text: "Wrote a Python scraper that collects job postings and stores them in PostgreSQL",
          skills: ["Python", "PostgreSQL"],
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
  languages: [
    { name: "English", proficiency: "Fluent" },
    { name: "Italian", proficiency: "B1" },
  ],
}

type Req = {
  text: string
  must: boolean
  kind: RequirementKind
  core: boolean
}
const must = (
  text: string,
  kind: RequirementKind = "skill",
  core = false,
): Req => ({ text, must: true, kind, core })
const nice = (text: string, kind: RequirementKind = "skill"): Req => ({
  text,
  must: false,
  kind,
  core: false,
})

export type FitPosting = {
  id: string
  title: string
  company: string
  description: string
  requirements: Req[]
}

export const postings: FitPosting[] = [
  {
    id: "J1",
    title: "Backend Engineer (Node.js / TypeScript)",
    company: "Fintech Milano",
    description:
      "Build APIs for a payments platform in Milan. Requirements: 3+ years of experience in backend development; strong knowledge of Node.js and TypeScript; experience with relational databases (PostgreSQL); experience with AWS; Bachelor's degree in Computer Science or related field; good communication skills in English. Nice to have: Kubernetes, Italian.",
    requirements: [
      must("3+ years of experience in backend development", "years"),
      must("Strong knowledge of Node.js", "skill", true),
      must("Strong knowledge of TypeScript", "skill", true),
      must("Experience with relational databases (PostgreSQL)"),
      must("Experience with AWS"),
      must(
        "Bachelor's degree in Computer Science or related field",
        "education",
      ),
      must("Good communication skills in English", "language"),
      nice("Experience with Kubernetes"),
      nice("Knowledge of Italian", "language"),
    ],
  },
  {
    id: "J2",
    title: "Senior Java Developer",
    company: "Consulenza IT Srl",
    description:
      "Requisiti: almeno 5 anni di esperienza con Java; Spring Boot e Spring Cloud; architettura a microservizi; database SQL (Oracle, PostgreSQL); laurea in Informatica.",
    requirements: [
      must("At least 5 years of experience with Java", "skill", true),
      must("Spring Boot", "skill", true),
      must("Spring Cloud"),
      must("Microservices architecture"),
      must("SQL databases (Oracle, PostgreSQL)"),
      must("Degree in Computer Science", "education"),
    ],
  },
  {
    id: "J3",
    title: "Backend Engineer (Go)",
    company: "Logistics Co",
    description:
      "Go backend for a logistics platform. You know Go well, have designed RESTful APIs and gRPC services, and understand distributed systems. PostgreSQL is our database. Kafka is a plus.",
    requirements: [
      must("Proficiency in Go", "skill", true),
      must("Experience designing RESTful APIs"),
      must("Experience with gRPC services"),
      must("Experience with distributed systems"),
      must("PostgreSQL"),
      nice("Kafka"),
    ],
  },
  {
    id: "J4",
    title: "Data Scientist",
    company: "Insurer",
    description:
      "Statistical modelling and machine learning for pricing. Requirements: statistics in R or Python; building machine learning models; SQL; MSc in Statistics, Mathematics or a related field. Spark is a plus.",
    requirements: [
      must("Statistics in R or Python", "skill", true),
      must("Building machine learning models", "skill", true),
      must("SQL"),
      must("MSc in Statistics, Mathematics or related field", "education"),
      nice("Experience with Spark"),
    ],
  },
  {
    id: "J5",
    title: "iOS Engineer",
    company: "App Studio",
    description:
      "Native iOS apps. 3+ years building iOS apps with Swift, SwiftUI, App Store publishing, and consuming REST APIs.",
    requirements: [
      must("3+ years building iOS apps with Swift", "skill", true),
      must("SwiftUI", "skill", true),
      must("Experience publishing apps to the App Store"),
      must("Consuming REST APIs"),
    ],
  },
  {
    id: "J6",
    title: "Full-stack Developer (part-time, students)",
    company: "Startup Padova",
    description:
      "Part-time role for students. Currently enrolled in a Master's degree in Computer Science or Engineering; TypeScript; React; basic Git; fluent English. NestJS is a plus.",
    requirements: [
      must(
        "Currently enrolled in a Master's degree in Computer Science or Engineering",
        "education",
      ),
      must("Knowledge of TypeScript", "skill", true),
      must("Familiarity with React", "skill", true),
      must("Basic Git"),
      must("Fluent English", "language"),
      nice("NestJS"),
    ],
  },
  {
    id: "J7",
    title: "Senior Platform Engineer",
    company: "Cloud Co",
    description:
      "7+ years of experience in infrastructure or platform engineering; Kubernetes in production; Terraform; AWS; CI/CD pipelines; on-call rotation.",
    requirements: [
      must(
        "7+ years of experience in infrastructure or platform engineering",
        "years",
      ),
      must("Kubernetes in production", "skill", true),
      must("Terraform", "skill", true),
      must("AWS"),
      must("CI/CD pipelines"),
      must("Participation in on-call rotation", "other"),
    ],
  },
  {
    id: "J8",
    title: "Embedded Software Engineer",
    company: "Automotive",
    description:
      "C and C++ programming, embedded Linux, RTOS (FreeRTOS, Zephyr); degree in Electronics or Computer Engineering.",
    requirements: [
      must("C programming", "skill", true),
      must("C++ programming", "skill", true),
      must("Embedded Linux"),
      must("RTOS (FreeRTOS, Zephyr)"),
      must("Degree in Electronics or Computer Engineering", "education"),
    ],
  },
  {
    id: "J9",
    title: ".NET Backend Developer",
    company: "Bank",
    description:
      "C# and .NET Core, Entity Framework, SQL Server, Azure, building REST APIs.",
    requirements: [
      must("C#", "skill", true),
      must(".NET Core", "skill", true),
      must("Entity Framework", "skill", true),
      must("SQL Server"),
      must("Azure"),
      must("Building REST APIs"),
    ],
  },
  {
    id: "J10",
    title: "Junior Node.js Developer",
    company: "Agency",
    description:
      "We have 15 years of experience serving customers. Requirements: 1-2 years with Node.js; Express.js or NestJS; MongoDB; Docker.",
    requirements: [
      must("1-2 years with Node.js", "skill", true),
      must("Express.js or NestJS", "skill", true),
      must("MongoDB"),
      must("Docker"),
    ],
  },
  {
    id: "J11",
    title: "Backend Developer",
    company: "Telco",
    description:
      "Strong experience with Java and Spring Boot backend services; designing scalable microservices; writing unit and integration tests; relational databases and SQL queries.",
    requirements: [
      must("Strong experience with Java backend services", "skill", true),
      must("Spring Boot", "skill", true),
      must("Designing scalable microservices"),
      must("Writing unit and integration tests"),
      must("Relational databases"),
      must("SQL queries"),
    ],
  },
  {
    id: "J12",
    title: "Sviluppatore Backend Node.js",
    company: "Software House",
    description:
      "Requisiti: almeno 5 anni di esperienza come sviluppatore backend; ottima conoscenza di Node.js e TypeScript; PostgreSQL; inglese fluente.",
    requirements: [
      must("At least 5 years of experience as a backend developer", "years"),
      must("Excellent knowledge of Node.js", "skill", true),
      must("Excellent knowledge of TypeScript", "skill", true),
      must("PostgreSQL"),
      must("Fluent English", "language"),
    ],
  },
  // Hawk's impact postings (round 6): each has a requirement that the matcher
  // used to cover wrongly, or to miss, and moved the whole score.
  {
    id: "J13",
    title: "Backend Developer (Python / Django)",
    company: "Web Agency",
    description:
      "Python and Django backend for client sites. Requirements: Python and Django; PostgreSQL; REST APIs; Docker. Celery is a plus.",
    requirements: [
      must("Python", "skill", true),
      must("Django", "skill", true),
      must("PostgreSQL"),
      must("REST APIs"),
      must("Docker"),
      nice("Celery"),
    ],
  },
  {
    id: "J14",
    title: "Rust Backend Engineer",
    company: "Infra Startup",
    description:
      "Rust services with a TypeScript admin tool. Requirements: Rust and TypeScript; PostgreSQL; Docker; AWS.",
    requirements: [
      must("Rust", "skill", true),
      must("TypeScript"),
      must("PostgreSQL"),
      must("Docker"),
      must("AWS"),
    ],
  },
  {
    id: "J15",
    title: "Frontend Engineer (Angular)",
    company: "Retail Group",
    description:
      "Angular single-page apps. Requirements: Angular and TypeScript; REST APIs; Git.",
    requirements: [
      must("Angular", "skill", true),
      must("TypeScript", "skill", true),
      must("REST APIs"),
      must("Git"),
    ],
  },
  {
    id: "J16",
    title: "Backend Engineer (Node.js / TypeScript), Italian speakers",
    company: "Local Fintech",
    description:
      "Node.js and TypeScript backend for Italian customers. Requirements: Node.js and TypeScript; PostgreSQL; AWS; Italian, mother tongue.",
    requirements: [
      must("Node.js", "skill", true),
      must("TypeScript", "skill", true),
      must("PostgreSQL"),
      must("AWS"),
      must("Italian mother tongue", "language"),
    ],
  },
  {
    id: "J17",
    title: "Backend Engineer (Node.js / TypeScript), bilingual",
    company: "Cross-border Payments",
    description:
      "Node.js and TypeScript backend. Requirements: Node.js and TypeScript; PostgreSQL; AWS; fluent Italian and English.",
    requirements: [
      must("Node.js", "skill", true),
      must("TypeScript", "skill", true),
      must("PostgreSQL"),
      must("AWS"),
      must("Fluent Italian and English", "language"),
    ],
  },
  {
    id: "J18",
    title: "Node.js Engineer",
    company: "Logistics Platform",
    description:
      "Node.js 18+ and TypeScript services on Postgres (RDS) with Docker.",
    requirements: [
      must("Node.js 18+", "skill", true),
      must("TypeScript", "skill", true),
      must("Postgres (RDS)"),
      must("Docker"),
    ],
  },
  {
    id: "J19",
    title: "Backend Engineer (Node.js / TypeScript)",
    company: "Health Platform",
    description:
      "Node.js and TypeScript backend. Requirements: Node.js and TypeScript; PostgreSQL; REST APIs; Bachelor's degree in CS or related field.",
    requirements: [
      must("Node.js", "skill", true),
      must("TypeScript", "skill", true),
      must("PostgreSQL"),
      must("REST APIs"),
      must("Bachelor's degree in CS or related field", "education"),
    ],
  },
  // Hawk's strong-fit postings (round 7): ordinary lines that the all-parts rule
  // of round 6 made miss, which hid three jobs a recruiter would rate 4 to 4.5.
  {
    id: "J20",
    title: "Node.js Backend Engineer",
    company: "Platform Scale-up",
    description:
      "Node.js and Express APIs in TypeScript. Requirements: Node.js and Express; TypeScript; relational databases (PostgreSQL, MySQL); Docker and Kubernetes; CI/CD pipelines (GitHub Actions, Jenkins); fluent English.",
    requirements: [
      must("Node.js", "skill", true),
      must("Express", "skill", true),
      must("TypeScript", "skill", true),
      must("Relational databases (PostgreSQL, MySQL)"),
      must("Docker"),
      must("Kubernetes"),
      must("CI/CD pipelines (GitHub Actions, Jenkins)"),
      must("Fluent English", "language"),
    ],
  },
  {
    id: "J21",
    title: "Backend Developer (TypeScript / Node.js)",
    company: "Product Studio",
    description:
      "Strong TypeScript and Node.js. SQL and NoSQL databases; testing frameworks (Jest, Mocha); experience with cloud services (AWS preferred); fluent English, German is a plus.",
    requirements: [
      must("Strong TypeScript", "skill", true),
      must("Strong Node.js", "skill", true),
      must("SQL"),
      must("NoSQL databases"),
      must("Testing frameworks (Jest, Mocha)"),
      must("Experience with cloud services (AWS preferred)"),
      must("Fluent English", "language"),
      nice("German", "language"),
    ],
  },
  {
    id: "J22",
    title: "NestJS Engineer",
    company: "Streaming Co",
    description:
      "NestJS services on Node.js and TypeScript with PostgreSQL and Kafka. Docker. English (C1).",
    requirements: [
      must("NestJS", "skill", true),
      must("Node.js", "skill", true),
      must("TypeScript", "skill", true),
      must("PostgreSQL"),
      must("Kafka"),
      must("Docker"),
      must("English (C1)", "language"),
    ],
  },
]

// Hawk's three strong-fit postings with the lines exactly as a posting writes them,
// for a model that does NOT split a list into one requirement per technology.
export const unsplitPostings: FitPosting[] = [
  {
    id: "U1",
    title: "Node backend",
    company: "C",
    description: "Node.js and Express backend.",
    requirements: [
      must("Node.js and Express", "skill", true),
      must("TypeScript", "skill", true),
      must("Relational databases (PostgreSQL, MySQL)"),
      must("Docker and Kubernetes"),
      must("CI/CD pipelines (GitHub Actions, Jenkins)"),
      must("Fluent English", "language"),
    ],
  },
  {
    id: "U2",
    title: "Node/TS backend, typical lines",
    company: "C",
    description: "Typical lines.",
    requirements: [
      must("Strong TypeScript and Node.js", "skill", true),
      must("SQL and NoSQL databases"),
      must("Testing frameworks (Jest, Mocha)"),
      must("Experience with cloud services (AWS preferred)"),
      must("Fluent English, German is a plus", "language"),
    ],
  },
  {
    // A whole list flagged core: one library the profile lacks (Kafka) gates the
    // job. This is what the prompt's one-requirement-per-technology rule prevents.
    id: "U3",
    title: "NestJS role, stack list flagged core",
    company: "C",
    description: "Stack list.",
    requirements: [
      must("Node.js, TypeScript, PostgreSQL and Kafka", "skill", true),
      must("NestJS"),
      must("Docker"),
      must("English (C1)", "language"),
    ],
  },
]
