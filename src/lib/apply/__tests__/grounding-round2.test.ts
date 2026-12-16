import { describe, expect, it } from "vitest"
import type { ProfileSnapshot } from "../../types"
import { checkGrounding } from "../grounding"

const NOW = new Date("2026-12-16T00:00:00Z")

type Over = {
  summary?: string
  bullets?: { text: string; metric?: string | null }[]
  start?: string
  end?: string | null
  eduStart?: string
  eduEnd?: string | null
  languages?: { name: string; proficiency: string | null }[]
}

// A small profile whose only numbers are the ones the test gives it.
const profile = (over: Over = {}): ProfileSnapshot => ({
  profile: {
    name: "Sara Bianchi",
    email: "sara@example.com",
    phone: null,
    location: "Padova, Italy",
    summary: over.summary ?? "Backend engineer.",
    githubUrl: null,
    linkedinUrl: null,
    portfolioUrl: null,
  },
  skills: [
    {
      id: "s1",
      name: "TypeScript",
      category: "Languages",
      proficiency: 4,
      yearsExperience: 2,
      notes: null,
    },
    {
      id: "s2",
      name: "API",
      category: "Concepts",
      proficiency: 4,
      yearsExperience: 2,
      notes: null,
    },
  ],
  experiences: [
    {
      id: "e1",
      company: "Aperture",
      role: "Engineer",
      location: "Remote",
      startDate: over.start ?? "2025-01-07",
      endDate: over.end === undefined ? null : over.end,
      bullets: (over.bullets ?? []).map((b, i) => ({
        id: `b${i}`,
        text: b.text,
        skills: [],
        metric: b.metric ?? null,
      })),
    },
  ],
  projects: [],
  education: [
    {
      id: "d1",
      institution: "University of Padova",
      degree: "Master of Science",
      field: "Computer Science",
      country: "Italy",
      startDate: over.eduStart ?? "2019-10-30",
      endDate: over.eduEnd === undefined ? null : over.eduEnd,
    },
  ],
  ...(over.languages ? { languages: over.languages } : {}),
})

const JD =
  "Moneta Labs builds payments for European banks in Milan. Fluent English."
const run = (text: string, over: Over = {}, jd = JD) =>
  checkGrounding(text, profile(over), jd, ["Moneta Labs", "Backend Engineer"], {
    now: NOW,
  })
const flagged = (text: string, over: Over = {}, jd = JD) =>
  run(text, over, jd).length > 0

describe("I1: numbers come from claims about work, not from dates", () => {
  it("does not take 10, 30 or the year from the date 2019-10-30 as a count", () => {
    for (const text of [
      "Managed 10 engineers.",
      "Cut costs by 30%.",
      "Mentored 30 developers.",
      "Led a team of 10.",
      "Served 2019 customers.",
    ]) {
      expect(flagged(text), text).toBe(true)
    }
  })

  it("still accepts the year of a date, as a year", () => {
    expect(flagged("Started my studies in 2019.")).toBe(false)
    expect(flagged("Since 2025 I build services at Aperture.")).toBe(false)
  })

  it("does not read the parts of any ISO date, whatever the field", () => {
    const over = {
      start: "2025-03-12",
      eduStart: "2018-07-21",
      eduEnd: "2020-11-05",
    }
    for (const text of [
      "Cut errors by 12%.",
      "Led 21 engineers.",
      "Led 7 engineers.",
      "Cut latency by 11%.",
    ]) {
      expect(flagged(text, over), text).toBe(true)
    }
  })

  it("keeps a suffix as part of the number: 40k is not 40", () => {
    const over = { bullets: [{ text: "Served 40k monthly users" }] }
    expect(flagged("Served 40k monthly users.", over)).toBe(false)
    expect(flagged("Served 40 users.", over)).toBe(true)
    expect(flagged("Cut latency by 40%.", over)).toBe(true)
    expect(flagged("Scaled to 40 countries.", over)).toBe(true)
  })

  it("keeps decimals, currency and magnitude together: 1.5M, 1.5 and €2m are different", () => {
    const over = { bullets: [{ text: "Reached 1.5M users and saved €2m" }] }
    expect(flagged("Reached 1.5M users and saved €2m.", over)).toBe(false)
    expect(flagged("Reached 1.5 users.", over)).toBe(true)
    expect(flagged("Reached 2m users.", over)).toBe(true)
    expect(flagged("Saved $2m.", over)).toBe(true)
  })

  it("does not take digits inside a word as numbers: p95, S3, Web3", () => {
    const over = { bullets: [{ text: "Cut p95 latency on S3 for Web3 apps" }] }
    expect(flagged("Led a team of 5.", over)).toBe(true)
    expect(flagged("Led a team of 3.", over)).toBe(true)
    expect(flagged("Cut p95 latency on S3.", over)).toBe(false)
  })

  it("does not accept a number the profile has only with other units, or only with a unit when none is given", () => {
    const over = {
      bullets: [
        { text: "Implemented access control across 12 REST endpoints" },
      ],
    }
    expect(flagged("Across 12 REST endpoints.", over)).toBe(false)
    expect(flagged("Ran 12 microservices.", over)).toBe(true)
    expect(flagged("Led a team of 12 at Aperture.", over)).toBe(true)
  })

  it("keeps ranges and plus signs: 3-5 and 20+ are not 3 or 5 or 20", () => {
    const over = { bullets: [{ text: "Led 20 engineers and cut costs by 5%" }] }
    expect(flagged("Led 20+ engineers.", over)).toBe(true)
    expect(flagged("Led 3-5 engineers.", over)).toBe(true)
    expect(flagged("Led 20 engineers.", over)).toBe(false)
  })
})

describe("I2: years of experience, spelled numbers and multipliers", () => {
  // Aperture from 2025-01-07 makes 1.94 years on NOW. A plain "N years" may be
  // half a year above the real figure (rounding in speech); "N+ years" may not.
  it("allows a plain claim up to the real years plus half a year, and no more", () => {
    expect(flagged("Two years of backend experience.")).toBe(false)
    expect(flagged("2 years of backend experience.")).toBe(false)
    expect(flagged("3 years of backend experience.")).toBe(true)
  })

  it("lets 'N+ years' claim no more than the real years", () => {
    expect(flagged("1+ years of backend experience.")).toBe(false)
    expect(flagged("2+ years of backend experience.")).toBe(true)
    expect(flagged("3+ years of backend experience.")).toBe(true)
  })

  describe("with 2.3 and 2.6 real years", () => {
    const at = (start: string) => ({ start, end: null })
    // 2024-09-05 to 2026-12-16 is 2.28 years; 2024-05-15 is 2.59 years.
    const real23 = at("2024-09-05")
    const real26 = at("2024-05-15")

    it("flags both '3+ years' and a plain '3 years' at 2.3 real years", () => {
      expect(flagged("3+ years of experience.", real23)).toBe(true)
      expect(flagged("3 years of experience.", real23)).toBe(true)
      expect(flagged("2 years of experience.", real23)).toBe(false)
      expect(flagged("2+ years of experience.", real23)).toBe(false)
    })

    it("allows the plain '3 years' at 2.6 real years, but not '3+ years'", () => {
      expect(flagged("3 years of experience.", real26)).toBe(false)
      expect(flagged("3+ years of experience.", real26)).toBe(true)
      expect(flagged("4 years of experience.", real26)).toBe(true)
    })

    it("treats a range by its upper end, as a plain claim", () => {
      expect(flagged("2-3 years of experience.", real26)).toBe(false)
      expect(flagged("2-3 years of experience.", real23)).toBe(true)
    })
  })

  it("flags every form of a claim above that", () => {
    for (const text of [
      "Brings 10 years of backend experience.",
      "Brings 10+ years of backend experience.",
      "Brings ten years of backend experience.",
      "Brings twelve years of backend experience.",
      "Brings 3-5 years of backend experience.",
      "Brings 10 yrs of backend experience.",
      "Brings a decade of backend work.",
      "Brings two decades of backend work.",
      "Brings over 30 years of experience.",
    ]) {
      expect(flagged(text), text).toBe(true)
    }
  })

  it("counts working time from the experience dates: two jobs add up, overlaps do not", () => {
    const two = {
      ...profile(),
      experiences: [
        {
          ...profile().experiences[0],
          startDate: "2022-01-01",
          endDate: "2023-12-31",
        },
        {
          ...profile().experiences[0],
          id: "e2",
          startDate: "2024-01-01",
          endDate: "2025-12-31",
        },
      ],
    }
    expect(
      checkGrounding("Four years of experience.", two, JD, [], { now: NOW }),
    ).toEqual([])
    expect(
      checkGrounding("Six years of experience.", two, JD, [], { now: NOW })
        .length,
    ).toBeGreaterThan(0)
    const overlap = {
      ...two,
      experiences: [
        {
          ...two.experiences[0],
          startDate: "2024-01-01",
          endDate: "2025-12-31",
        },
        {
          ...two.experiences[1],
          startDate: "2024-01-01",
          endDate: "2025-12-31",
        },
      ],
    }
    expect(
      checkGrounding("Four years of experience.", overlap, JD, [], { now: NOW })
        .length,
    ).toBeGreaterThan(0)
  })

  it("accepts a years claim that the profile's own text makes", () => {
    expect(
      flagged("3 years of experience.", {
        summary: "Backend engineer with 3 years of experience.",
      }),
    ).toBe(false)
    expect(
      flagged("5 years of experience.", {
        summary: "Backend engineer with 3 years of experience.",
      }),
    ).toBe(true)
  })

  it("flags multipliers unless the profile has the same one or a percentage that implies it", () => {
    for (const text of [
      "Made the API twice as fast.",
      "Doubled throughput.",
      "Tripled throughput.",
      "Improved throughput x10.",
      "Improved throughput 10x.",
      "Made it three times faster.",
    ]) {
      expect(flagged(text), text).toBe(true)
    }
    expect(
      flagged("Improved throughput 10x.", {
        bullets: [{ text: "Improved throughput 10x" }],
      }),
    ).toBe(false)
    expect(
      flagged("Made the API twice as fast.", {
        bullets: [{ text: "Cut response time", metric: "100% faster" }],
      }),
    ).toBe(false)
    expect(
      flagged("Halved the error rate with twice the care.", {
        bullets: [{ text: "Cut errors", metric: "35% fewer" }],
      }),
    ).toBe(true)
    expect(flagged("Double-check the deploys.")).toBe(false)
  })

  it("reads spelled-out numbers like digits, so 'forty percent' is 40%", () => {
    expect(
      flagged("Made queries forty percent faster.", {
        bullets: [{ text: "Cut latency by 35%" }],
      }),
    ).toBe(true)
    expect(
      flagged("Made queries thirty-five percent faster.", {
        bullets: [{ text: "Cut latency by 35%" }],
      }),
    ).toBe(false)
    expect(
      flagged("Led three squads.", { bullets: [{ text: "Led 3 squads" }] }),
    ).toBe(false)
    expect(flagged("Led three squads.")).toBe(true)
  })

  it("flags 'since <year>' earlier than the first job", () => {
    expect(flagged("Building backend services since 2019.")).toBe(true)
    expect(flagged("Building backend services since 2025.")).toBe(false)
  })
})

describe("I3: an unknown capitalised word in a sentence is an issue, with or without the posting", () => {
  it.each(["German", "Bocconi", "Meta", "Economics", "Oxford", "Politecnico"])(
    "flags %s although the posting never mentions it",
    (word) => {
      expect(flagged(`Fluent in ${word} and a graduate there.`), word).toBe(
        true,
      )
    },
  )

  it("knows words of the profile, their plural and singular, and common role nouns", () => {
    expect(flagged("Built APIs for the Manager and the Engineer.")).toBe(false)
    expect(flagged("Worked with Agile and Scrum and REST.")).toBe(false)
    expect(
      flagged("Wrote about Microservices and Engineers.", {
        bullets: [{ text: "Built a microservice" }],
      }),
    ).toBe(false)
  })

  it("knows the languages the profile lists, and no others", () => {
    const languages = [
      { name: "English", proficiency: "C1" },
      { name: "Italian", proficiency: "B2" },
    ]
    expect(
      flagged("I write English and speak Italian.", { languages }, "A job."),
    ).toBe(false)
    expect(flagged("I speak German.", { languages }, "A job.")).toBe(true)
  })

  it("allows a place, a language or a demonym that only the posting names", () => {
    expect(
      flagged("I would welcome a role in Milan with European banks."),
    ).toBe(false)
    expect(flagged("I write clear English.")).toBe(false)
    expect(flagged("I would welcome a role in Berlin.")).toBe(true)
    expect(
      flagged("I would welcome a role in Milan.", {}, "A job in Rome."),
    ).toBe(true)
  })

  it("does not let the posting excuse a name that is not a place or a language", () => {
    expect(
      flagged("I worked with Globex before.", {}, "Globex builds things."),
    ).toBe(true)
  })

  it("does not judge a single unknown word that starts a sentence (accepted limit)", () => {
    expect(flagged("Stanford taught me a lot.")).toBe(false)
  })
})

describe("m6: the text is normalised before it is checked", () => {
  it("sees a technology through zero-width, soft-hyphen and bidi characters, by its whole name", () => {
    for (const text of [
      "Ran Kuber\u200bnetes daily.",
      "Ran Kuber\u00adnetes daily.",
      "Ran \u202eKubernetes\u202c daily.",
      "Ran Kuber\u2060netes daily.",
    ]) {
      const issues = run(text)
      expect(issues.join(" "), JSON.stringify(text)).toContain("Kubernetes")
    }
    expect(run("Holds a Ph\u200bD from Oxford.").join(" ")).toContain("PhD")
  })

  it("does not let a hidden character make a known skill look unknown", () => {
    expect(flagged("Wrote Type\u200bScript and Aper\u00adture services.")).toBe(
      false,
    )
  })

  it("flags a word that mixes alphabets", () => {
    const issues = run("Ran Kubernеtes at Aperture.")
    expect(issues.join(" ")).toMatch(/mixes alphabets/)
    expect(run("Worked at Gоogle.").join(" ")).toMatch(/mixes alphabets/)
  })

  it("reads full-width and compatibility forms as the plain word", () => {
    expect(flagged("Ran Ｋｕｂｅｒｎｅｔｅｓ.")).toBe(true)
    expect(flagged("Wrote Ｔｙｐｅｓｃｒｉｐｔ daily.")).toBe(false)
  })

  it("collapses runs of spaces", () => {
    expect(flagged("Worked at   Aperture  and  wrote   TypeScript.")).toBe(
      false,
    )
    expect(flagged("Worked with Google    Cloud.")).toBe(true)
  })
})

describe("seniority, certificates, awards and degree fields", () => {
  const title = ["Moneta Labs", "Senior Backend Engineer"]
  const g = (text: string, over: Over = {}) =>
    checkGrounding(text, profile(over), JD, title, { now: NOW })

  it("does not let the job title validate a seniority the profile lacks", () => {
    expect(
      g("Currently Senior Backend Engineer at Aperture.").join(" "),
    ).toMatch(/Senior/)
    expect(g("I built it as a principal engineer.").join(" ")).toMatch(
      /principal/i,
    )
    expect(
      g("I am applying for the Senior Backend Engineer role at Moneta Labs."),
    ).toEqual([])
    expect(
      g("I am applying for the Senior Backend Engineer position."),
    ).toEqual([])
  })

  it("accepts a seniority that the profile itself shows", () => {
    const over = {
      bullets: [{ text: "Worked as a senior engineer on quoting" }],
    }
    expect(g("Senior engineer on quoting.", over)).toEqual([])
  })

  it("flags certificates, awards and promotions the profile does not have", () => {
    for (const text of [
      "AWS certified engineer.",
      "Holds a certification in Kubernetes.",
      "Won the company hackathon.",
      "Promoted twice at Aperture.",
      "Graduated summa cum laude.",
      "Open source maintainer of NestJS libraries.",
      "Speaker at a conference.",
    ]) {
      expect(g(text).length, text).toBeGreaterThan(0)
    }
  })

  it("accepts them when the profile says so, and graduation when a degree has an end date", () => {
    expect(
      g("AWS certified engineer.", {
        bullets: [{ text: "Earned the AWS certified developer certificate" }],
      }),
    ).toEqual([])
    expect(
      g("Graduated with a Master of Science.", { eduEnd: "2023-06-30" }),
    ).toEqual([])
    expect(g("Graduated with a Master of Science.").length).toBeGreaterThan(0)
  })

  it("compares the field of a degree with the profile's Education", () => {
    expect(g("Holds a Master of Science in Computer Science.")).toEqual([])
    expect(g("Holds an MSc in computer science.")).toEqual([])
    expect(g("Holds an MSc in economics.").join(" ")).toMatch(/economics/)
    expect(g("Holds a master's degree in data science.").join(" ")).toMatch(
      /data science/,
    )
    expect(g("Holds a doctorate in computer science.").join(" ")).toMatch(
      /doctorate/i,
    )
    expect(g("Holds a Bachelor of Arts.").length).toBeGreaterThan(0)
  })
})
