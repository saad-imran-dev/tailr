import { describe, expect, it } from "vitest"
import {
  dedupeKey,
  detectAts,
  detectHours,
  detectLanguage,
  detectSponsorship,
} from "../detect"

describe("detectSponsorship", () => {
  it("detects offered sponsorship", () => {
    expect(detectSponsorship("We offer visa sponsorship")).toBe("offered")
    expect(detectSponsorship("Relocation package included")).toBe("offered")
    expect(detectSponsorship("Work permit support for EU hires")).toBe(
      "offered",
    )
  })

  it("detects refused sponsorship", () => {
    expect(detectSponsorship("No sponsorship available")).toBe("not_offered")
    expect(detectSponsorship("We cannot sponsor candidates")).toBe(
      "not_offered",
    )
    expect(
      detectSponsorship(
        "You must already have the legal right to work in Italy",
      ),
    ).toBe("not_offered")
    expect(detectSponsorship("Must be legally authorized to work")).toBe(
      "not_offered",
    )
  })

  it.each([
    "Visa sponsorship is not available",
    "Visa sponsorship: not available",
    "Visa sponsorship isn't offered for this role",
    "Sponsorship are not provided",
    "Sponsorship is unavailable",
    "We do not sponsor visas",
    "The company does not sponsor",
    "Acme will not sponsor work permits",
    "We don't sponsor",
    "Employer doesn't sponsor candidates",
    "We don\u2019t sponsor",
    "We do not offer visa or work permit sponsorship",
    "We don't provide relocation or sponsorship",
  ])("treats %j as not_offered", (text) => {
    expect(detectSponsorship(text)).toBe("not_offered")
  })

  it("does not match phrases inside other words", () => {
    expect(detectSponsorship("casino sponsorship")).toBe("unknown")
    expect(detectSponsorship("piano sponsorship of the arts")).toBe("unknown")
    expect(detectSponsorship("somewe sponsor")).toBe("unknown")
  })

  it("keeps the other brief phrases working", () => {
    expect(detectSponsorship("No visa sponsorship")).toBe("not_offered")
    expect(detectSponsorship("We do not offer sponsorship")).toBe("not_offered")
    expect(detectSponsorship("Hire without sponsorship needs")).toBe(
      "not_offered",
    )
    expect(detectSponsorship("We sponsor visas")).toBe("offered")
    expect(detectSponsorship("Sponsorship available")).toBe("offered")
    expect(detectSponsorship("VISA SPONSORSHIP")).toBe("offered")
  })

  it("lets not_offered win when both match", () => {
    expect(
      detectSponsorship(
        "We discuss visa sponsorship but are unable to sponsor",
      ),
    ).toBe("not_offered")
  })

  it("returns unknown without a signal", () => {
    expect(detectSponsorship("Build great software with us")).toBe("unknown")
  })
})

describe("detectHours", () => {
  it("takes the upper bound of a range", () => {
    expect(detectHours("10-20 hours per week")).toEqual({
      hoursPerWeek: 20,
      partTime: false,
    })
  })

  it("reads a single value", () => {
    expect(detectHours("Around 15 hours a week").hoursPerWeek).toBe(15)
  })

  it.each([
    ["20h/week", 20],
    ["20 h/wk", 20],
    ["20 hrs per week", 20],
    ["10 to 20 hours a week", 20],
    ["10\u201320 hours per week", 20],
    ["20 hours/week", 20],
  ])("reads %j as %i hours", (text, hours) => {
    expect(detectHours(text).hoursPerWeek).toBe(hours)
  })

  it("flags part-time without hours", () => {
    expect(detectHours("Part-time role")).toEqual({
      hoursPerWeek: null,
      partTime: true,
    })
  })

  it("returns nothing for unrelated text", () => {
    expect(detectHours("Full-time engineer")).toEqual({
      hoursPerWeek: null,
      partTime: false,
    })
  })
})

describe("detectLanguage", () => {
  it("detects English", () => {
    expect(
      detectLanguage(
        "We are looking for a backend engineer to join our growing team and help us build reliable services for thousands of customers every day.",
      ),
    ).toBe("en")
  })

  it("detects a non-English posting", () => {
    expect(
      detectLanguage(
        "Cerchiamo uno sviluppatore backend che si unisca al nostro team in crescita per costruire servizi affidabili per migliaia di clienti ogni giorno.",
      ),
    ).toBe("other")
  })

  it("returns unknown for short text", () => {
    expect(detectLanguage("Hi")).toBe("unknown")
  })
})

describe("detectAts", () => {
  it("maps known hosts", () => {
    expect(detectAts("https://boards.greenhouse.io/x/jobs/1")).toBe(
      "greenhouse",
    )
    expect(detectAts("https://jobs.lever.co/x/1")).toBe("lever")
    expect(detectAts("https://jobs.ashbyhq.com/x")).toBe("ashby")
    expect(detectAts("https://acme.wd3.myworkdayjobs.com/en/x")).toBe("workday")
    expect(detectAts("https://acme.jobs.personio.de/job/1")).toBe("personio")
    expect(detectAts("https://www.linkedin.com/jobs/view/1")).toBe("linkedin")
  })

  it.each([
    ["https://boards.greenhouse.io/x", "greenhouse"],
    ["https://jobs.lever.co/x", "lever"],
    ["https://jobs.ashbyhq.com/x", "ashby"],
    ["https://acme.myworkdayjobs.com/x", "workday"],
    ["https://jobs.smartrecruiters.com/x", "smartrecruiters"],
    ["https://acme.jobs.personio.de/x", "personio"],
    ["https://acme.jobs.personio.com/x", "personio"],
    ["https://acme.teamtailor.com/jobs/1", "teamtailor"],
    ["https://apply.workable.com/acme/j/1", "workable"],
    ["https://acme.recruitee.com/o/x", "recruitee"],
    ["https://join.com/companies/acme/1", "join"],
    ["https://acme.bamboohr.com/careers/1", "bamboohr"],
    ["https://www.linkedin.com/jobs/view/1", "linkedin"],
    ["https://it.indeed.com/viewjob?jk=1", "indeed"],
    ["https://www.glassdoor.com/job-listing/x", "glassdoor"],
  ])("maps %s to %s", (url, name) => {
    expect(detectAts(url)).toBe(name)
  })

  it("accepts a scheme-less URL", () => {
    expect(detectAts("boards.greenhouse.io/x")).toBe("greenhouse")
    expect(detectAts("careers.acme.com/x")).toBe("other")
  })

  it("returns unknown for an empty or unparseable value", () => {
    expect(detectAts("")).toBe("unknown")
    expect(detectAts("http://")).toBe("unknown")
  })

  it("does not match lookalike hosts", () => {
    expect(detectAts("https://notgreenhouse.io/x")).toBe("other")
  })

  it("handles null and unknown hosts", () => {
    expect(detectAts(null)).toBe("unknown")
    expect(detectAts("https://careers.acme.com/x")).toBe("other")
  })
})

describe("dedupeKey", () => {
  it("normalises company and title", () => {
    expect(dedupeKey("ACME, Inc.", "Backend Engineer (m/f/d)")).toBe(
      dedupeKey("Acme Inc", "backend engineer"),
    )
    expect(dedupeKey("Acme", "Backend Engineer (f/m/x)")).toBe(
      "acme|backend engineer",
    )
    expect(dedupeKey("Acme", "Backend Engineer (Remote)")).toBe(
      "acme|backend engineer",
    )
  })

  it("keeps + and # so C++, C# and C stay distinct", () => {
    const keys = [
      dedupeKey("Acme", "C++ Developer"),
      dedupeKey("Acme", "C# Developer"),
      dedupeKey("Acme", "C Developer"),
    ]
    expect(new Set(keys).size).toBe(3)
    expect(keys[0]).toBe("acme|c++ developer")
  })

  it("keeps accented letters and strips the marker case-insensitively", () => {
    expect(dedupeKey("Société", "Ingénieur (M/F/D)")).toBe("société|ingénieur")
  })
})
