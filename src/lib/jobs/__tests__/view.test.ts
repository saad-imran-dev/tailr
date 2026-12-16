import { describe, expect, it } from "vitest"
import {
  dismissMessage,
  formatRunSummary,
  readinessChecklist,
  requirementViews,
  runStatus,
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
        partialLabel: null,
        note: null,
      },
    ])
  })

  it.each([
    [0.5, "partly covered, 1 of 2"],
    [0.75, "partly covered, 3 of 4"],
    [2 / 3, "partly covered, 2 of 3"],
    [0.25, "partly covered, 1 of 4"],
    [0.6, "partly covered, 3 of 5"],
    [1 / 3, "partly covered, 1 of 3"],
    [3 / 7, "partly covered, 3 of 7"],
    [0.123, "partly covered, 12%"],
  ])("shows a credit of %s as '%s', as its own state", (credit, label) => {
    const [v] = requirementViews([
      req({ credit, partial: true, covered: credit >= 0.5 }),
    ])
    expect(v.state).toBe("partial")
    expect(v.partialLabel).toBe(label)
  })

  it("shows a partly covered requirement with its evidence, and counts under half as partial too", () => {
    const [covered] = requirementViews([req({ credit: 0.5, partial: true })])
    expect(covered).toMatchObject({
      state: "partial",
      evidence: "Built a thing",
    })
    const [under] = requirementViews([
      req({ credit: 0.25, partial: true, covered: false, evidence: null }),
    ])
    expect(under).toMatchObject({
      state: "partial",
      partialLabel: "partly covered, 1 of 4",
    })
  })

  it("does not call a credit of 0 or 1, or a missing one, partial", () => {
    expect(requirementViews([req({ credit: 1 })])[0].state).toBe("covered")
    expect(
      requirementViews([req({ credit: 0, covered: false })])[0].state,
    ).toBe("missing")
    expect(requirementViews([req()])[0].partialLabel).toBeNull()
  })

  it("shows the note the matcher set, as plain text", () => {
    const [v] = requirementViews([
      req({
        kind: "language",
        covered: false,
        judged: false,
        evidence: null,
        note: "Add your languages to judge language requirements",
      }),
    ])
    expect(v.state).toBe("not_judged")
    expect(v.note).toBe("Add your languages to judge language requirements")
    // a note that is not text is ignored
    expect(requirementViews([req({ note: 42 })])[0].note).toBeNull()
  })

  it("not judged wins over a credit", () => {
    expect(
      requirementViews([
        req({ judged: false, covered: false, credit: 0.5, partial: true }),
      ])[0].state,
    ).toBe("not_judged")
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

  it("prints the calibration counts when present", () => {
    expect(
      formatRunSummary("score", {
        scored: 10,
        shortlisted: 4,
        closed: 1,
        shortDescriptions: 0,
        noCoreItems: 2,
        languagesMissing: 1,
        partialRequirements: 7,
        unjudgedRequirements: 3,
        shortlistedAbove4: 2,
        errors: [],
      }),
    ).toEqual([
      "Scored 10 (shortlisted 4)",
      "Closed 1",
      "Short descriptions 0",
      "Scored with no core item 2",
      "Partly covered requirements 7",
      "Requirements not judged 3",
      "Shortlisted at 4.0 or more 2",
      "Errors 0",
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

describe("runStatus", () => {
  const base = {
    running: false,
    lastSummary: null,
    lastFinishedAt: "2026-12-16T12:00:00.000Z",
    lastFailed: false,
  }
  const done = { scored: 4, shortlisted: 1, closed: 0, errors: [] }

  it("is running while the run is going, whatever else the state holds", () => {
    expect(
      runStatus("score", {
        ...base,
        running: true,
        lastSummary: done,
        lastFailed: true,
      }),
    ).toEqual({ kind: "running" })
  })

  it("shows a failed run as failed, and never old counts under it", () => {
    expect(runStatus("score", { ...base, lastFailed: true })).toEqual({
      kind: "failed",
      finishedAt: base.lastFinishedAt,
    })
    // even if a summary were still there
    expect(
      runStatus("score", { ...base, lastFailed: true, lastSummary: done }).kind,
    ).toBe("failed")
  })

  it("shows the counts of a finished run", () => {
    expect(runStatus("score", { ...base, lastSummary: done })).toEqual({
      kind: "summary",
      finishedAt: base.lastFinishedAt,
      lines: ["Scored 4 (shortlisted 1)", "Closed 0", "Errors 0"],
    })
  })

  it("shows nothing before any run, and for a summary with nothing to print", () => {
    expect(runStatus("score", base)).toEqual({ kind: "none" })
    expect(
      runStatus("discover", { ...base, lastSummary: { profiles: [] } }),
    ).toEqual({
      kind: "none",
    })
  })

  it("treats a missing lastFailed (an older server) as not failed", () => {
    const { lastFailed: _omit, ...old } = base
    expect(runStatus("score", { ...old, lastSummary: done }).kind).toBe(
      "summary",
    )
  })
})

describe("dismissMessage", () => {
  it("is null on success", () => {
    expect(dismissMessage(200, { id: "j", status: "dismissed" })).toBeNull()
  })

  it("keeps the card with a plain message when the network failed", () => {
    expect(dismissMessage(null, null)).toBe(
      "Could not dismiss: no answer from the server. The job was kept.",
    )
  })

  it("uses the server's plain message when there is one", () => {
    expect(
      dismissMessage(409, {
        error: "A job that was applied to cannot be dismissed",
      }),
    ).toBe("A job that was applied to cannot be dismissed")
  })

  it.each([404, 500, 502])(
    "falls back to a fixed message for a %s without one",
    (status) => {
      expect(dismissMessage(status, {})).toBe(
        "Could not dismiss the job. It was kept.",
      )
      expect(dismissMessage(status, null)).toBe(
        "Could not dismiss the job. It was kept.",
      )
    },
  )

  it("ignores a message that is not plain short text", () => {
    expect(dismissMessage(500, { error: 42 })).toBe(
      "Could not dismiss the job. It was kept.",
    )
    expect(dismissMessage(500, { error: "x".repeat(500) })).toBe(
      "Could not dismiss the job. It was kept.",
    )
  })
})
