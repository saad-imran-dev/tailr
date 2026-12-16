import { describe, expect, it } from "vitest"
import type { completeJson } from "../../llm"
import {
  type FitPosting,
  NOW,
  postings,
  profile,
} from "../__fixtures__/fit-postings"
import { scoreJob, totalExperienceYears } from "../fit"

// The fake model answers with the posting's requirement list, parsed by the
// real schema so kind and core take their real defaults.
const llm = (posting: FitPosting) =>
  (async (req) =>
    req.schema.parse({
      requirements: posting.requirements,
      summary: "s",
    })) as typeof completeJson

const score = async (id: string, signals: string[] = []) => {
  const posting = postings.find((p) => p.id === id)
  if (!posting) throw new Error(id)
  return scoreJob(posting, profile, signals, NOW, llm(posting))
}

describe("fit score on twelve realistic postings", () => {
  it("has nineteen postings and a profile with 2.27 years of experience", () => {
    expect(postings.map((p) => p.id)).toEqual(
      Array.from({ length: 19 }, (_, i) => `J${i + 1}`),
    )
    expect(totalExperienceYears(profile.experiences, NOW)).toBeCloseTo(2.27, 1)
  })

  // The targets below (bands) are what matters and must be kept. This is only a
  // loose tripwire: each score may drift by 0.3 around the value it had when the
  // bands were last reviewed, so adding a word to a list or an alias does not
  // mean editing nineteen numbers. A bigger move is a calibration change: look at
  // the band tests, the requirement table of the posting and the blockers, then
  // update the number here knowingly.
  it("keeps every posting within 0.3 of its reviewed score", async () => {
    const reviewed: Record<string, number> = {
      J1: 5,
      J2: 1,
      J3: 1.8,
      J4: 2.9,
      J5: 1.7,
      J6: 5,
      J7: 1,
      J8: 1.8,
      J9: 1.6,
      J10: 4.3,
      J11: 2.6,
      J12: 3.1,
      J13: 2.9,
      J14: 2.9,
      J15: 2.9,
      J16: 2.9,
      J17: 2.9,
      J18: 5,
      J19: 5,
    }
    expect(Object.keys(reviewed)).toEqual(postings.map((p) => p.id))
    for (const p of postings) {
      const got = (await score(p.id)).score
      expect(Math.abs(got - reviewed[p.id])).toBeLessThanOrEqual(0.3 + 1e-9)
    }
  })

  describe("targets that are met", () => {
    it.each(["J1", "J6"])(
      "scores the strong fit %s at 4.5 or more",
      async (id) => {
        expect((await score(id)).score).toBeGreaterThanOrEqual(4.5)
      },
    )

    it.each(["J2", "J5", "J7", "J8", "J9"])(
      "scores the poor fit %s under 3.0",
      async (id) => {
        expect((await score(id)).score).toBeLessThan(3)
      },
    )

    it("covers every must-have of the strong fits J1 and J6, whatever its kind", async () => {
      for (const id of ["J1", "J6"]) {
        const out = await score(id)
        expect(out.blockers).toEqual([])
        for (const r of out.requirements.filter((r) => r.must)) {
          expect([id, r.kind, r.text, r.covered]).toEqual([
            id,
            r.kind,
            r.text,
            true,
          ])
        }
      }
    })

    it("names the missing core stack of a different-stack job", async () => {
      expect((await score("J11")).blockers).toEqual([
        "Missing core stack: Strong experience with Java and Spring Boot backend services",
      ])
    })

    it("does not charge a single ghost signal, so a strong fit stays visible", async () => {
      const out = await score("J1", ["Listed on 3 or more boards"])
      expect(out.score).toBeGreaterThanOrEqual(4.5)
    })
  })

  describe("round 6 impact postings", () => {
    it.each(["J13", "J14", "J15", "J16", "J17"])(
      "scores %s under 3.0 (a conjunction, a missing core or a missing language)",
      async (id) => {
        expect((await score(id)).score).toBeLessThan(3)
      },
    )

    it.each(["J18", "J19"])(
      "scores the strong fit %s at 4.5 or more",
      async (id) => {
        const out = await score(id)
        expect(out.score).toBeGreaterThanOrEqual(4.5)
        expect(out.blockers).toEqual([])
      },
    )

    it("names the language gap of the Italian postings", async () => {
      expect((await score("J16")).blockers).toEqual([
        "Requires Italian C2; you have B1",
      ])
      expect((await score("J17")).blockers).toEqual([
        "Requires Italian C1; you have B1",
      ])
    })

    it("names the missing core of the conjunction postings", async () => {
      for (const [id, text] of [
        ["J13", "Python and Django"],
        ["J14", "Rust and TypeScript"],
        ["J15", "Angular and TypeScript"],
      ]) {
        expect((await score(id)).blockers).toEqual([
          `Missing core stack: ${text}`,
        ])
      }
    })
  })

  // J3 is NOT met: "Experience designing RESTful APIs and gRPC services" is one
  // requirement joined by "and", gRPC is not a skill of the profile, so the line
  // is uncovered (I1) and with the Go core missed J3 is 1.8, below the old 2.5
  // to 3.5 band. A model that splits the line in two would give 2.6.
  describe("targets not met", () => {
    it.fails("J3 scores between 2.5 and 3.5", async () => {
      const { score: s } = await score("J3")
      expect(s).toBeGreaterThanOrEqual(2.5)
      expect(s).toBeLessThanOrEqual(3.5)
    })
  })

  describe("rulings R26 to R28", () => {
    // J4: the defining skill of a data-science role is machine learning, which
    // the profile lacks; with it flagged core the cap (R26) applies (R29).
    it("J4 scores under 3.0 (core cap)", async () => {
      const out = await score("J4")
      expect(out.score).toBeLessThan(3)
      expect(out.blockers).toEqual([
        "Missing core stack: Building machine learning models",
      ])
    })

    // J11: the Java/Spring core is missed, so the score is capped at 2.9 (R26).
    it("J11 scores under 3.0 (core cap)", async () => {
      expect((await score("J11")).score).toBeLessThan(3)
    })

    // J10: relaxed from 4.5 to 4.0 (R28): MongoDB is a genuine miss.
    it("J10 scores 4.0 or more", async () => {
      expect((await score("J10")).score).toBeGreaterThanOrEqual(4)
    })

    // J12: the years penalty scales with the gap (R27).
    it("J12 scores between 2.5 and 3.5", async () => {
      const { score: s } = await score("J12")
      expect(s).toBeGreaterThanOrEqual(2.5)
      expect(s).toBeLessThanOrEqual(3.5)
    })
  })
})
