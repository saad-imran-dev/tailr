import { describe, expect, it } from "vitest"
import type { ProfileSnapshot } from "../../types"
import {
  ALLOWED_PHRASES,
  SENTENCE_STARTERS,
  checkGrounding,
} from "../grounding"

// A realistic profile: one employer, one earlier internship, a master's in
// progress, a bachelor's, a project, a certification, metrics on two bullets.
const snapshot: ProfileSnapshot = {
  profile: {
    name: "Sara Bianchi",
    email: "sara@example.com",
    phone: null,
    location: "Milan, Italy",
    summary:
      "Backend engineer with 3 years of experience in TypeScript and Node.js, now studying in Padova.",
    githubUrl: null,
    linkedinUrl: null,
    portfolioUrl: null,
  },
  skills: [
    {
      id: "s1",
      name: "TypeScript",
      category: "Languages",
      proficiency: 5,
      yearsExperience: 3,
      notes: null,
    },
    {
      id: "s2",
      name: "Node.js",
      category: "Frameworks",
      proficiency: 4,
      yearsExperience: 3,
      notes: null,
    },
    {
      id: "s3",
      name: "NestJS",
      category: "Frameworks",
      proficiency: 4,
      yearsExperience: 2,
      notes: null,
    },
    {
      id: "s4",
      name: "PostgreSQL",
      category: "Databases",
      proficiency: 4,
      yearsExperience: 3,
      notes: null,
    },
    {
      id: "s5",
      name: "Docker",
      category: "Tools",
      proficiency: 3,
      yearsExperience: 2,
      notes: null,
    },
    {
      id: "s6",
      name: "C++",
      category: "Languages",
      proficiency: 2,
      yearsExperience: 1,
      notes: null,
    },
    {
      id: "s7",
      name: "GraphQL",
      category: "Frameworks",
      proficiency: 3,
      yearsExperience: 1,
      notes: null,
    },
    {
      id: "s8",
      name: "AWS Certified Developer",
      category: "Certifications",
      proficiency: 3,
      yearsExperience: 1,
      notes: null,
    },
  ],
  experiences: [
    {
      id: "e1",
      company: "Northwind Logistics",
      role: "Software Engineer",
      location: "Remote",
      startDate: "2025-01-01",
      endDate: null,
      bullets: [
        {
          id: "b1",
          text: "Built NestJS services handling 2,000 requests per minute",
          skills: ["NestJS"],
          metric: "40% fewer errors",
        },
        {
          id: "b2",
          text: "Designed PostgreSQL schemas for 5 clients",
          skills: ["PostgreSQL"],
          metric: null,
        },
      ],
    },
    {
      id: "e2",
      company: "Arcadium",
      role: "Intern",
      location: "Lahore",
      startDate: "2024-06-01",
      endDate: "2024-09-01",
      bullets: [
        { id: "b3", text: "Built a React dashboard", skills: [], metric: null },
      ],
    },
  ],
  projects: [
    {
      id: "p1",
      name: "Tailr Career Engine",
      description: "Career tool that scores jobs",
      techUsed: "Next.js, Prisma",
      link: null,
      bullets: [
        {
          id: "pb1",
          text: "Scores jobs against a profile",
          skills: [],
          metric: "20 jobs a day",
        },
      ],
    },
  ],
  education: [
    {
      id: "d1",
      institution: "University of Padova",
      degree: "Master of Science",
      field: "Computer Science",
      country: "Italy",
      startDate: "2024-09-01",
      endDate: null,
    },
    {
      id: "d2",
      institution: "FAST National University",
      degree: "Bachelor of Science",
      field: "Software Engineering",
      country: "Pakistan",
      startDate: "2019-09-01",
      endDate: "2023-06-01",
    },
  ],
}

// The posting never mentions any of the invented things below.
const JD =
  "Globex Labs builds logistics software in Milan. You will write Go and Node.js services."
const allowed = ["Globex Labs", "Backend Engineer"]
const check = (text: string, extra: string[] = allowed) =>
  checkGrounding(text, snapshot, JD, extra)

describe("grounding: positive cases that must pass", () => {
  it.each([
    "Backend engineer with 3 years of experience in TypeScript and Node.js.",
    "Built NestJS services on PostgreSQL with Docker and GraphQL, plus some C++.",
    "Worked at Northwind Logistics as a Software Engineer, after an internship at Arcadium.",
    "Studying for a Master of Science in Computer Science at the University of Padova.",
    "Holds a Bachelor of Science in Software Engineering from FAST National University.",
    "Created Tailr Career Engine, a tool that scores jobs.",
    "Earned the AWS Certified Developer certification.",
    "Sara Bianchi is based in Milan, Italy and applies to Globex Labs as a Backend Engineer.",
    "Based in Milan. Open to remote work from Lahore or Padova.",
    "Cut errors by 40% and handled 20 jobs a day for 5 clients.",
    "Handled 2000 requests per minute.",
    "Dear Hiring Manager, thank you for your time. Kind regards, Sara Bianchi",
    "Started in January 2025 and finished in June 2024 on a Monday.",
  ])("accepts: %s", (text) => {
    expect(check(text)).toEqual([])
  })

  it("accepts every skill the profile lists, in any case or alias spelling", () => {
    for (const skill of snapshot.skills) {
      expect(check(`Worked with ${skill.name}.`), skill.name).toEqual([])
    }
    expect(
      check("Wrote NodeJS and nodejs and typescript and postgres code."),
    ).toEqual([])
  })

  it("accepts the target company and title only when they are passed as allowed", () => {
    expect(check("Globex Labs needs a Backend Engineer.")).toEqual([])
    expect(
      checkGrounding("Globex Labs needs a Backend Engineer.", snapshot, JD),
    ).not.toEqual([])
  })
})

describe("grounding (a): technologies the profile does not list", () => {
  it.each([
    "Terraform",
    "Kubernetes",
    "Ansible",
    "Salesforce",
    "Redis",
    "Kafka",
    "Python",
    "React Native",
  ])("flags %s even though the posting never mentions it", (tech) => {
    const issues = check(`Ran ${tech} in production.`)
    expect(issues.join(" "), tech).toContain(tech.split(" ")[0])
  })

  it("flags tokens with a dot, plus, hash or camelCase shape", () => {
    for (const bad of [
      "Vue.js",
      "C#",
      "ASP.NET",
      "F#",
      "gRPC",
      "RxJS",
      "SwiftUI",
    ]) {
      expect(check(`Built it with ${bad}.`).join(" "), bad).toMatch(/\S/)
    }
  })

  it("flags a lowercase mention, but not an ordinary English word", () => {
    expect(check("Deployed with terraform.").length).toBeGreaterThan(0)
    expect(check("Wanted to express thanks and spring into action.")).toEqual(
      [],
    )
  })

  it("does not flag e.g. or i.e.", () => {
    expect(check("Used tools (e.g. Docker, i.e. containers) etc.")).toEqual([])
  })

  it("allows a technology that the profile names only inside a bullet or a project", () => {
    expect(
      check("Built a React dashboard and used Prisma with Next.js."),
    ).toEqual([])
  })

  it("reports a technology once however often it is written", () => {
    expect(check("Terraform, Terraform and terraform.")).toHaveLength(1)
  })
})

describe("grounding (b): invented names of two or more capitalised words", () => {
  it.each([
    "Google Cloud",
    "Stanford University",
    "Acme Corp",
    "Deutsche Bank",
    "Goldman Sachs",
  ])("flags %s", (name) => {
    expect(
      check(`Spent a year with ${name} as a consultant.`).join(" "),
      name,
    ).toContain(name.split(" ")[0])
  })

  it("flags an invented employer after at, for, from or joined", () => {
    for (const text of [
      "Led engineering at Google.",
      "Worked for Spotify.",
      "Joined Stripe in 2025.",
      "Moved from Amazon to a smaller team.",
    ]) {
      expect(check(text).length, text).toBeGreaterThan(0)
    }
  })

  it("accepts a name from the profile, the allowed names, months, days and common phrases", () => {
    expect(
      check(
        "Open Source work with Northwind Logistics, Globex Labs and Tailr Career Engine, Best Regards.",
      ),
    ).toEqual([])
    expect(
      check("On Monday March 3 and Friday in December.").every(
        (i) => !/Monday|March|Friday|December/.test(i),
      ),
    ).toBe(true)
  })

  it("exposes the allowed phrases so they are tested, not hidden", () => {
    expect(ALLOWED_PHRASES).toContain("best regards")
    expect(ALLOWED_PHRASES).toContain("open source")
  })
})

describe("grounding (c): degree and school claims", () => {
  it.each([
    "A PhD from Stanford University.",
    "Holds a PhD in physics.",
    "Earned an MBA at night.",
    "A Doctorate in Law.",
    "Completed the Ph.D. program.",
    "Studied at the Institute of Technology.",
    "Studied at Bocconi University.",
    "A degree from the University of Bologna.",
  ])("flags: %s", (text) => {
    expect(check(text).length, text).toBeGreaterThan(0)
  })

  it("accepts degrees the profile has, in either spelling", () => {
    expect(
      check(
        "Holds an MSc in Computer Science and a BSc in Software Engineering.",
      ),
    ).toEqual([])
    expect(check("A Master's degree and a Bachelor's degree.")).toEqual([])
    expect(check("Studying at the University of Padova.")).toEqual([])
  })

  it("does not read the verb master as a degree", () => {
    expect(check("Quick to master new tools.")).toEqual([])
  })

  it("flags a degree the profile lacks even when it has others", () => {
    expect(
      check("A PhD in Computer Science from the University of Padova.").join(
        " ",
      ),
    ).toMatch(/PhD/)
  })
})

describe("grounding: numbers are judged with their unit", () => {
  it("flags '5 projects' when the profile only has 5 clients", () => {
    const issues = check("Delivered 5 projects.")
    expect(issues.join(" ")).toContain("5 projects")
    expect(issues.join(" ")).toContain("5 clients")
  })

  it("flags '5 years' as more than the work history, whatever the profile says about 5", () => {
    const issues = check("Over 5 years of backend experience.")
    expect(issues.join(" ")).toContain("5 years")
    expect(issues.join(" ")).toMatch(/work history/)
  })

  it("accepts the same number with the same unit, in either number or plural form", () => {
    expect(check("Served 5 clients.")).toEqual([])
    expect(
      check("Served 1 client and 5 clients.").some((i) => i.includes("5")),
    ).toBe(false)
    expect(check("3 years of experience.")).toEqual([])
    expect(check("3 yrs of experience.")).toEqual([])
    expect(check("Cut errors by 40 percent.")).toEqual([])
    expect(check("Cut errors by 40%.")).toEqual([])
  })

  it("does not judge a number the profile has without a unit (a date)", () => {
    expect(check("Since 2025 I build services.")).toEqual([])
  })
})

describe("grounding: sentence-initial words and places", () => {
  it.each(["Proven", "Strong", "Experienced", "Skilled", "Solid", "Dedicated"])(
    "does not flag %s at the start of a sentence even when the posting uses it",
    (word) => {
      const jd = `${JD} We want a ${word} engineer.`
      expect(
        checkGrounding(`${word} backend engineer.`, snapshot, jd, allowed),
      ).toEqual([])
      expect(SENTENCE_STARTERS).toContain(word.toLowerCase())
    },
  )

  it("does not flag a place name from the profile, used with the posting", () => {
    expect(check("Based in Milan and open to Padova or Lahore.")).toEqual([])
  })

  it("still flags a sentence-initial technology", () => {
    expect(check("Terraform experience across teams.").length).toBeGreaterThan(
      0,
    )
  })

  it("allows a place the posting names, and flags one that neither names", () => {
    const jd = `${JD} The office is in Zurich.`
    expect(
      checkGrounding("Happy to relocate to Zurich.", snapshot, jd, allowed),
    ).toEqual([])
    expect(
      checkGrounding(
        "Happy to relocate to Zurich.",
        snapshot,
        JD,
        allowed,
      ).join(" "),
    ).toContain("Zurich")
  })
})

describe("grounding: the metric", () => {
  it("accepts a number that is only in a bullet's metric", () => {
    expect(check("Cut errors by 40%.")).toEqual([])
  })

  it("flags it when the snapshot was loaded without metrics", () => {
    const without: ProfileSnapshot = {
      ...snapshot,
      experiences: snapshot.experiences.map((e) => ({
        ...e,
        bullets: e.bullets.map(({ metric: _drop, ...rest }) => rest),
      })),
      projects: snapshot.projects.map((p) => ({
        ...p,
        bullets: p.bullets.map(({ metric: _drop, ...rest }) => rest),
      })),
    }
    expect(
      checkGrounding("Cut errors by 40%.", without, JD, allowed).join(" "),
    ).toContain("40%")
  })
})
