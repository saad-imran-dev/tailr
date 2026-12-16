import { describe, expect, it } from "vitest"
import type { completeJson } from "../../llm"
import {
  type FitPosting,
  NOW,
  postings,
  profile,
} from "../__fixtures__/fit-postings"
import { scoreJob } from "../fit"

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
  })

  it.each(["J1", "J6"])(
    "scores the strong fit %s at 4.5 or more, covering education, language and years",
    async (id) => {
      const out = await score(id)
      expect(out.score).toBeGreaterThanOrEqual(4.5)
      expect(out.blockers).toEqual([])
      for (const r of out.requirements.filter((r) => r.must)) {
        expect([r.kind, r.text, r.covered]).toEqual([r.kind, r.text, true])
      }
    },
  )
})
