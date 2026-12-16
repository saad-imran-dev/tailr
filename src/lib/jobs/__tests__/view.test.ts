import { describe, expect, it } from "vitest"
import {
  formatRunSummary,
  readinessChecklist,
  requirementViews,
  safePostingUrl,
  scoreTone,
} from "../view"

describe("readinessChecklist", () => {
  it("links each missing item to the page that fixes it", () => {
    expect(
      readinessChecklist([
        "Profile",
        "A role with at least 3 bullets",
        "A CV variant",
        "A search profile with work-rights answers",
      ]),
    ).toEqual([
      { label: "Profile", links: [{ href: "/profile", text: "Profile" }] },
      {
        label: "A role with at least 3 bullets",
        links: [
          { href: "/candidates", text: "Candidates" },
          { href: "/profile", text: "Profile" },
        ],
      },
      {
        label: "A CV variant",
        links: [{ href: "/cv-variants", text: "CV variants" }],
      },
      {
        label: "A search profile with work-rights answers",
        links: [{ href: "/search-profiles", text: "Search profiles" }],
      },
    ])
  })

  it("keeps an item it does not know, without links", () => {
    expect(readinessChecklist(["Something new"])).toEqual([
      { label: "Something new", links: [] },
    ])
  })

  it("is empty for nothing missing", () => {
    expect(readinessChecklist([])).toEqual([])
  })
})

const req = (over: Record<string, unknown> = {}) => ({
  text: "TypeScript",
  must: true,
  kind: "skill",
  core: false,
  covered: true,
  bulletId: "b1",
  evidence: "Built a thing",
  ...over,
})

describe("requirementViews", () => {
  it("shows a covered requirement with its evidence", () => {
    expect(requirementViews([req()])).toEqual([
      {
        text: "TypeScript",
        state: "covered",
        evidence: "Built a thing",
        core: false,
        must: true,
        kind: "skill",
        gaps: [],
      },
    ])
  })

  it("shows a missing requirement without evidence", () => {
    expect(
      requirementViews([req({ covered: false, evidence: null })])[0],
    ).toMatchObject({ state: "missing", evidence: null })
  })

  it("marks core requirements", () => {
    expect(requirementViews([req({ core: true })])[0].core).toBe(true)
  })

  it("shows a years line with no number as not judged, never as covered", () => {
    expect(
      requirementViews([
        req({ kind: "years", covered: false, judged: false, evidence: null }),
      ])[0].state,
    ).toBe("not_judged")
    // even if a covered flag were set, judged: false wins
    expect(
      requirementViews([
        req({ kind: "years", covered: true, judged: false }),
      ])[0].state,
    ).toBe("not_judged")
    expect(requirementViews([req({ judged: true })])[0].state).toBe("covered")
  })

  it("lists the language gaps as plain sentences", () => {
    const [v] = requirementViews([
      req({
        kind: "language",
        covered: false,
        evidence: null,
        languageGaps: [
          { language: "Italian", asked: "C2", have: "B1" },
          { language: "German", asked: null, have: null },
        ],
      }),
    ])
    expect(v.gaps).toEqual([
      "Italian C2 (you have B1)",
      "German (you have none)",
    ])
  })

  it("keeps the order and tolerates a missing or malformed list", () => {
    expect(
      requirementViews([req({ text: "A" }), req({ text: "B" })]).map(
        (v) => v.text,
      ),
    ).toEqual(["A", "B"])
    for (const bad of [null, undefined, "x", 3, {}]) {
      expect(requirementViews(bad)).toEqual([])
    }
    expect(requirementViews([null, 3, "x", req()])).toHaveLength(1)
  })

  it("never passes markup through as anything but text", () => {
    const [v] = requirementViews([
      req({ text: "<img src=x onerror=alert(1)>" }),
    ])
    expect(v.text).toBe("<img src=x onerror=alert(1)>")
    expect(typeof v.text).toBe("string")
  })
})

describe("safePostingUrl", () => {
  it("prefers the apply url, then the posting url", () => {
    expect(
      safePostingUrl("https://a.example/apply", "https://a.example/job"),
    ).toBe("https://a.example/apply")
    expect(safePostingUrl(null, "https://a.example/job")).toBe(
      "https://a.example/job",
    )
    expect(safePostingUrl("", "https://a.example/job")).toBe(
      "https://a.example/job",
    )
  })

  it("accepts http and https only", () => {
    expect(safePostingUrl("http://a.example/x", "")).toBe("http://a.example/x")
    for (const bad of [
      "javascript:alert(1)",
      "JAVASCRIPT:alert(1)",
      " javascript:alert(1)",
      "data:text/html,<script>1</script>",
      "file:///etc/passwd",
      "ftp://a.example/x",
      "vbscript:x",
      "//a.example/x",
      "/relative",
      "not a url",
      "",
    ]) {
      expect(safePostingUrl(bad, "")).toBeNull()
    }
  })

  it("falls back to the posting url when the apply url is not safe", () => {
    expect(safePostingUrl("javascript:alert(1)", "https://a.example/job")).toBe(
      "https://a.example/job",
    )
  })

  it("returns null when neither is safe, and refuses credentials in the url", () => {
    expect(safePostingUrl("javascript:1", "data:x")).toBeNull()
    expect(safePostingUrl("https://user:pw@a.example/x", "")).toBeNull()
    expect(safePostingUrl(undefined, undefined)).toBeNull()
  })

  it("returns the normalised url, not the raw text", () => {
    expect(safePostingUrl("https://A.example/x y", "")).toBe(
      "https://a.example/x%20y",
    )
  })
})

describe("scoreTone", () => {
  it.each([
    [5, "high"],
    [4, "high"],
    [3.9, "mid"],
    [3, "mid"],
    [2.9, "low"],
    [1, "low"],
  ])("%s is %s", (score, tone) => {
    expect(scoreTone(score)).toBe(tone)
  })

  it("is low for a missing or invalid score", () => {
    expect(scoreTone(null)).toBe("low")
    expect(scoreTone(Number.NaN)).toBe("low")
  })
})

describe("formatRunSummary", () => {
  it("prints the scoring counts, including the two newer counts when present", () => {
    expect(
      formatRunSummary("score", {
        scored: 12,
        shortlisted: 4,
        closed: 2,
        shortDescriptions: 3,
        noCoreItems: 1,
        errors: ["Scoring failed for job j1: boom"],
      }),
    ).toEqual([
      "Scored 12 (shortlisted 4)",
      "Closed 2",
      "Short descriptions 3",
      "Scored with no core item 1",
      "Errors 1",
    ])
  })

  it("leaves out the counts an older summary does not have", () => {
    expect(
      formatRunSummary("score", {
        scored: 1,
        shortlisted: 0,
        closed: 0,
        errors: [],
      }),
    ).toEqual(["Scored 1 (shortlisted 0)", "Closed 0", "Errors 0"])
  })

  it("prints one line of counts for each discovery profile", () => {
    expect(
      formatRunSummary("discover", {
        profiles: [
          {
            name: "italy",
            fetched: 30,
            created: 12,
            duplicates: 15,
            requalified: 1,
            filteredOut: { location: 2, language: 1 },
            errors: ["x"],
          },
        ],
      }),
    ).toEqual([
      "italy: fetched 30, new 12, duplicates 15, re-qualified 1, filtered out 3, errors 1",
    ])
  })

  it("never prints error text, job text or anything but counts and profile names", () => {
    const lines = formatRunSummary("score", {
      scored: 1,
      shortlisted: 1,
      closed: 0,
      errors: ["Scoring failed for job j1: SECRET description text"],
    })
    expect(lines.join("\n")).not.toContain("SECRET")
  })

  it("returns nothing for a missing or malformed summary", () => {
    for (const bad of [null, undefined, "x", 3, [], {}]) {
      expect(formatRunSummary("score", bad)).toEqual([])
      expect(formatRunSummary("discover", bad)).toEqual([])
    }
  })
})
