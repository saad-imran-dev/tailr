import { describe, expect, it } from "vitest"
import type { completeJson } from "../../llm"
import {
  type FitPosting,
  NOW,
  postings,
  profile,
  unsplitPostings,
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
  it("has twenty-two postings and a profile with 2.27 years of experience", () => {
    expect(postings.map((p) => p.id)).toEqual(
      Array.from({ length: 22 }, (_, i) => `J${i + 1}`),
    )
    expect(totalExperienceYears(profile.experiences, NOW)).toBeCloseTo(2.27, 1)
  })

  // The targets below (bands) are what matters and must be kept. This is only a
  // loose tripwire: each score may drift by 0.3 around the value it had when the
  // bands were last reviewed, so adding a word to a list or an alias does not
  // mean editing twenty-two numbers. A bigger move is a calibration change: look at
  // the band tests, the requirement table of the posting and the blockers, then
  // update the number here knowingly.
  it("keeps every posting within 0.3 of its reviewed score", async () => {
    const reviewed: Record<string, number> = {
      J1: 5,
      J2: 1,
      J3: 2.3,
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
      J20: 4.6,
      J21: 5,
      J22: 4.6,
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
        "Missing core stack: Strong experience with Java backend services; Spring Boot",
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
        ["J13", "Django"],
        ["J14", "Rust"],
        ["J15", "Angular"],
      ]) {
        expect((await score(id)).blockers).toEqual([
          `Missing core stack: ${text}`,
        ])
      }
    })
  })

  // J3 (R30): "Experience designing RESTful APIs and gRPC services" is one line
  // joined by "and" and gRPC is not a skill of the profile, so the line is
  // uncovered under the all-parts rule and, with the Go core missed, J3 is 1.8.
  // Any score under the 3.0 apply threshold means the same for the shortlist, so
  // the band is "under 3.0" and no partial credit is added for 2.6.
  it("J3 scores under 3.0", async () => {
    expect((await score("J3")).score).toBeLessThan(3)
  })

  describe("round 7: strong fits are not hidden", () => {
    it.each(["J20", "J21", "J22"])(
      "scores the strong fit %s at 4.0 or more, with no blocker",
      async (id) => {
        const out = await score(id)
        expect(out.score).toBeGreaterThanOrEqual(4)
        expect(out.blockers).toEqual([])
      },
    )

    // The same three postings with the lines as the posting writes them, for a
    // model that does not split a list: the ordinary lines still cover.
    const scoreUnsplit = (id: string) => {
      const posting = unsplitPostings.find((p) => p.id === id)
      if (!posting) throw new Error(id)
      return scoreJob(posting, profile, [], NOW, llm(posting))
    }

    it.each(["U1", "U2"])(
      "scores the unsplit strong fit %s at 4.0 or more",
      async (id) => {
        const out = await scoreUnsplit(id)
        expect(out.score).toBeGreaterThanOrEqual(4)
        expect(out.blockers).toEqual([])
      },
    )

    it("U3: a whole four-technology list flagged core is gated by the one library the profile lacks, which is why the prompt asks for one requirement per technology", async () => {
      const out = await scoreUnsplit("U3")
      expect(out.score).toBe(2.9)
      expect(out.blockers).toEqual([
        "Missing core stack: Node.js, TypeScript, PostgreSQL and Kafka",
      ])
    })

    it("J3 returns to the band it had before the line was one requirement (under 3.0, now with its gRPC line split)", async () => {
      expect((await score("J3")).score).toBeLessThan(3)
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
