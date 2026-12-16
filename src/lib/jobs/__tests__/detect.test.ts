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
})
