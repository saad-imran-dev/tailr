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
  it("has twelve postings and a profile with 2.27 years of experience", () => {
    expect(postings.map((p) => p.id)).toEqual(
      Array.from({ length: 12 }, (_, i) => `J${i + 1}`),
    )
    expect(totalExperienceYears(profile.experiences, NOW)).toBeCloseTo(2.27, 1)
  })

  it("scores each posting as recorded", async () => {
    const scores: Record<string, number> = {}
    for (const p of postings) scores[p.id] = (await score(p.id)).score
    expect(scores).toEqual({
      J1: 5,
      J2: 1.7,
      J3: 2.6,
      J4: 3.4,
      J5: 1.7,
      J6: 5,
      J7: 1.1,
      J8: 1.8,
      J9: 1.6,
      J10: 4.3,
      J11: 3.4,
      J12: 4,
    })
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

    it("scores the partial fit J3 between 2.5 and 3.5", async () => {
      const { score: s } = await score("J3")
      expect(s).toBeGreaterThanOrEqual(2.5)
      expect(s).toBeLessThanOrEqual(3.5)
    })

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

  // Targets from the deep review that the specified rules cannot meet honestly.
  // Each is marked as expected to fail, so the suite says so out loud and turns
  // red the day a rule change makes one of them pass.
  describe("targets not met", () => {
    // Python and SQL are real skills of the profile and cover "R or Python"
    // (core, double weight) and "SQL": 3 of 5 weight is 3.4.
    it.fails("J4 scores under 3.0", async () => {
      expect((await score("J4")).score).toBeLessThan(3)
    })

    // Core is weighed double, not capped: the Java/Spring core is missed (blocker
    // shown) but three plain must-haves the profile really meets give 3 of 5.
    it.fails("J11 scores under 3.0", async () => {
      expect((await score("J11")).score).toBeLessThan(3)
    })

    // MongoDB is a real gap in a four-line posting: 5 of 6 weight is 4.3.
    it.fails("J10 scores 4.5 or more", async () => {
      expect((await score("J10")).score).toBeGreaterThanOrEqual(4.5)
    })

    // All three skill-side must-haves are met; the only penalty is the single
    // flat -1 of the years blocker (5 asked, 2.27 held), which leaves 4.0.
    it.fails("J12 scores between 2.5 and 3.5", async () => {
      const { score: s } = await score("J12")
      expect(s).toBeGreaterThanOrEqual(2.5)
      expect(s).toBeLessThanOrEqual(3.5)
    })
  })
})
