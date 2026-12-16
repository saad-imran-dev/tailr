import { describe, expect, it } from "vitest"
import { initialPoll, nextPollState } from "../../jobs/poll"
import { PDF_FAILED_WARNING, PREPARING_MARKER, STALE_AFTER_MS } from "../status"
import {
  ALIAS_NOTE,
  GONE_TEXT,
  answerRows,
  apiErrorText,
  formatDay,
  groupWarnings,
  listRow,
  loadOutcome,
  packetActions,
  pollEventFor,
  pollRunning,
  preparedTarget,
  preparingInfo,
  scoreText,
} from "../view"

const NOW = Date.parse("2026-12-16T12:00:00Z")
const ago = (ms: number) => new Date(NOW - ms).toISOString()
const minutes = (n: number) => n * 60_000

const packet = (over: Record<string, unknown> = {}) => ({
  id: "a1",
  status: "prepared",
  warnings: [] as string[],
  hasPdf: true,
  appliedAt: null as string | null,
  createdAt: ago(minutes(60)),
  ...over,
})

describe("preparingInfo", () => {
  it("is not preparing without the marker, whatever the age", () => {
    expect(
      preparingInfo(packet({ createdAt: ago(minutes(999)) }), NOW),
    ).toEqual({ preparing: false })
  })

  it("counts the minutes since the row was made, and is stale after five", () => {
    const info = (age: number) =>
      preparingInfo(
        packet({ warnings: [PREPARING_MARKER], createdAt: ago(age) }),
        NOW,
      )
    expect(info(minutes(1))).toEqual({
      preparing: true,
      minutes: 1,
      stale: false,
    })
    expect(info(0)).toEqual({ preparing: true, minutes: 0, stale: false })
    expect(info(STALE_AFTER_MS)).toMatchObject({
      preparing: true,
      stale: false,
    })
    expect(info(STALE_AFTER_MS + 1000)).toMatchObject({
      preparing: true,
      stale: true,
      minutes: 5,
    })
  })

  it("treats a date it cannot read as fresh, never as a reason to redo", () => {
    expect(
      preparingInfo(
        packet({ warnings: [PREPARING_MARKER], createdAt: "not a date" }),
        NOW,
      ),
    ).toMatchObject({ preparing: true, stale: false })
  })
})

describe("pollRunning", () => {
  it("polls only while a packet is being prepared and not stale", () => {
    expect(
      pollRunning(
        packet({ warnings: [PREPARING_MARKER], createdAt: ago(minutes(1)) }),
        NOW,
      ),
    ).toBe(true)
    expect(
      pollRunning(
        packet({ warnings: [PREPARING_MARKER], createdAt: ago(minutes(6)) }),
        NOW,
      ),
    ).toBe(false)
    expect(pollRunning(packet(), NOW)).toBe(false)
  })
})

describe("packetActions: what the page may offer", () => {
  // The rule that matters most: a packet that is still being written has no PDF
  // to download, nothing to mark as applied and no status to set.
  it("offers nothing on a row with the marker, however it looks", () => {
    for (const hasPdf of [true, false]) {
      const actions = packetActions(
        packet({
          warnings: [PREPARING_MARKER],
          hasPdf,
          status: "prepared",
          createdAt: ago(minutes(1)),
        }),
        NOW,
      )
      expect(actions.showDownload).toBe(false)
      expect(actions.showMarkApplied).toBe(false)
      expect(actions.showStatusSelect).toBe(false)
      expect(actions.showRerender).toBe(false)
      expect(actions.showCopy).toBe(false)
      expect(actions.showPrepareAgain).toBe(false)
    }
  })

  it("offers 'prepare again' only on a stale marker, and still nothing else", () => {
    const actions = packetActions(
      packet({ warnings: [PREPARING_MARKER], createdAt: ago(minutes(9)) }),
      NOW,
    )
    expect(actions.showPrepareAgain).toBe(true)
    expect(
      actions.showDownload ||
        actions.showMarkApplied ||
        actions.showStatusSelect ||
        actions.showRerender,
    ).toBe(false)
  })

  it("offers the download, 'Mark applied', the status and copying on a finished packet with a PDF", () => {
    expect(packetActions(packet(), NOW)).toEqual({
      showDownload: true,
      showRerender: false,
      showMarkApplied: true,
      showStatusSelect: true,
      showCopy: true,
      showPrepareAgain: false,
      pdfFailed: false,
    })
  })

  it("offers the re-render, and no download, when the PDF is missing", () => {
    const actions = packetActions(
      packet({ hasPdf: false, warnings: [PDF_FAILED_WARNING] }),
      NOW,
    )
    expect(actions.showDownload).toBe(false)
    expect(actions.showRerender).toBe(true)
    expect(actions.pdfFailed).toBe(true)
    // The rest of the packet still works.
    expect(actions.showMarkApplied).toBe(true)
    expect(actions.showCopy).toBe(true)
  })

  it("treats a missing PDF without the warning as failed too (an older packet)", () => {
    const actions = packetActions(packet({ hasPdf: false }), NOW)
    expect(actions.pdfFailed).toBe(true)
    expect(actions.showRerender).toBe(true)
  })

  it("does not offer 'Mark applied' once the packet was applied or has moved on", () => {
    expect(
      packetActions(
        packet({ status: "applied", appliedAt: ago(minutes(5)) }),
        NOW,
      ).showMarkApplied,
    ).toBe(false)
    expect(
      packetActions(
        packet({ status: "interview", appliedAt: ago(minutes(5)) }),
        NOW,
      ).showMarkApplied,
    ).toBe(false)
    expect(
      packetActions(packet({ status: "applied", appliedAt: null }), NOW)
        .showMarkApplied,
    ).toBe(false)
  })
})

describe("groupWarnings", () => {
  it("puts what the text claims about the profile first, then what needs attention, then style", () => {
    const groups = groupWarnings([
      "Style: The letter has 80 words; it must have 120 to 250 words",
      "Summary used the variant fallback",
      "Summary fallback reason: model_error",
      'Check against your profile: The number "73%" is not in the profile',
      PDF_FAILED_WARNING,
      "Something else",
    ])
    expect(groups.profile).toEqual(['The number "73%" is not in the profile'])
    expect(groups.attention).toEqual([
      "Summary used the variant fallback",
      "Summary fallback reason: model_error",
      PDF_FAILED_WARNING,
    ])
    expect(groups.style).toEqual([
      "The letter has 80 words; it must have 120 to 250 words",
    ])
    expect(groups.other).toEqual(["Something else"])
  })

  it("never lists the marker as a warning", () => {
    const groups = groupWarnings([PREPARING_MARKER])
    expect(Object.values(groups).flat()).toEqual([])
  })

  it("has nothing for no warnings", () => {
    expect(Object.values(groupWarnings([])).every((g) => g.length === 0)).toBe(
      true,
    )
  })
})

describe("answerRows", () => {
  it("keeps well-formed items in order and badges a draft", () => {
    const rows = answerRows([
      { key: "name", label: "Full name", value: "Sara", kind: "factual" },
      {
        key: "motivation",
        label: "Why this company? (DRAFT: review before using)",
        value: "Because.",
        kind: "draft",
      },
    ])
    expect(rows.map((r) => r.key)).toEqual(["name", "motivation"])
    expect(rows[0].draft).toBe(false)
    expect(rows[1].draft).toBe(true)
  })

  it("drops anything that is not an answer, and never throws", () => {
    expect(answerRows(null)).toEqual([])
    expect(answerRows("x")).toEqual([])
    expect(
      answerRows([
        null,
        3,
        { key: 1 },
        { key: "a", label: "A", value: "v" },
        { key: "b", label: "B", value: "", kind: "factual" },
      ]),
    ).toEqual([])
  })

  it("drops an answer of a kind it does not know", () => {
    expect(
      answerRows([{ key: "k", label: "L", value: "v", kind: "weird" }]),
    ).toEqual([])
  })

  it("keeps text as plain text: markup is not interpreted or removed", () => {
    const rows = answerRows([
      {
        key: "k",
        label: "L",
        value: "<script>alert(1)</script> & more",
        kind: "factual",
      },
    ])
    expect(rows[0].value).toBe("<script>alert(1)</script> & more")
  })
})

describe("listRow", () => {
  it("shows the company, title, score, variant, status and the applied day", () => {
    const row = listRow(
      {
        ...packet({ status: "applied", appliedAt: "2026-12-10T08:30:00Z" }),
        score: 4.25,
        variantName: "Backend",
        job: { company: "Acme", title: "Engineer" },
      },
      NOW,
    )
    expect(row).toMatchObject({
      id: "a1",
      company: "Acme",
      title: "Engineer",
      scoreText: "4.3",
      variantName: "Backend",
      status: "applied",
      appliedDay: "2026-12-10",
      preparing: false,
      attention: false,
    })
  })

  it("marks a packet being prepared and a packet with warnings", () => {
    const preparing = listRow(
      {
        ...packet({ warnings: [PREPARING_MARKER] }),
        score: null,
        variantName: null,
        job: { company: "A", title: "T" },
      },
      NOW,
    )
    expect(preparing.preparing).toBe(true)
    expect(preparing.attention).toBe(false)
    expect(preparing.scoreText).toBe("")
    expect(preparing.appliedDay).toBe("")
    const warned = listRow(
      {
        ...packet({ warnings: ["Style: x"] }),
        score: 3,
        variantName: null,
        job: { company: "A", title: "T" },
      },
      NOW,
    )
    expect(warned.attention).toBe(true)
    expect(warned.warningCount).toBe(1)
  })
})

describe("small formatters", () => {
  it("scoreText and formatDay", () => {
    expect(scoreText(4)).toBe("4.0")
    expect(scoreText(null)).toBe("")
    expect(scoreText(Number.NaN)).toBe("")
    expect(formatDay("2026-12-16T23:59:00Z")).toBe("2026-12-16")
    expect(formatDay(null)).toBe("")
    expect(formatDay("garbage")).toBe("")
  })

  it("apiErrorText shows our own plain message and nothing else", () => {
    expect(apiErrorText({ error: "Unknown status" }, "Failed")).toBe(
      "Unknown status",
    )
    expect(apiErrorText({ error: 5 }, "Failed")).toBe("Failed")
    expect(apiErrorText(null, "Failed")).toBe("Failed")
    expect(
      apiErrorText({ error: "x".repeat(500) }, "Failed").length,
    ).toBeLessThanOrEqual(200)
    expect(apiErrorText({ error: "bad\u0000\u001b[31m thing" }, "Failed")).toBe(
      "bad[31m thing",
    )
    expect(apiErrorText({ error: "   " }, "Failed")).toBe("Failed")
  })

  it("says where to use the alias", () => {
    expect(ALIAS_NOTE).toMatch(/email/i)
    expect(ALIAS_NOTE).toMatch(/form/i)
  })
})

describe("preparedTarget: where the page goes after 'Prepare again'", () => {
  it("is the id the route answers with: a 202 names the new packet, a 200 is the packet", () => {
    expect(
      preparedTarget(202, {
        preparing: true,
        applicationId: "abcd1234abcd1234",
      }),
    ).toBe("abcd1234abcd1234")
    expect(preparedTarget(200, { id: "abcd1234abcd1234", warnings: [] })).toBe(
      "abcd1234abcd1234",
    )
  })

  it("is nothing for an answer that has no usable id", () => {
    for (const [status, body] of [
      [202, { preparing: true }],
      [202, { applicationId: 5 }],
      [202, { applicationId: "../x" }],
      [202, { applicationId: "a b" }],
      [200, {}],
      [200, null],
      [409, { missing: ["A CV variant"], applicationId: "abcd1234abcd1234" }],
      [500, { applicationId: "abcd1234abcd1234" }],
    ] as [number, unknown][]) {
      expect(
        preparedTarget(status, body),
        `${status} ${JSON.stringify(body)}`,
      ).toBeNull()
    }
  })
})

describe("pollEventFor", () => {
  it("is a good poll for a 2xx answer and a failed one for anything else", () => {
    expect(pollEventFor(200, true)).toEqual({ type: "pollOk", running: true })
    expect(pollEventFor(200, false)).toEqual({ type: "pollOk", running: false })
    for (const status of [400, 404, 500, 502]) {
      expect(pollEventFor(status, true)).toEqual({ type: "pollFailed" })
    }
  })
})

describe("loadOutcome: what one look at the packet means", () => {
  const finished = packet({ warnings: [] })
  const preparing = packet({
    warnings: [PREPARING_MARKER],
    createdAt: ago(minutes(1)),
  })

  it("an answer with a packet is ok, and keeps polling only while it is being prepared", () => {
    expect(loadOutcome(200, preparing, NOW)).toEqual({
      kind: "ok",
      event: { type: "pollOk", running: true },
    })
    expect(loadOutcome(200, finished, NOW)).toEqual({
      kind: "ok",
      event: { type: "pollOk", running: false },
    })
  })

  it("a 404 means the packet is gone: say so, and stop", () => {
    const out = loadOutcome(404, { error: "Application not found" }, NOW)
    expect(out).toEqual({ kind: "gone", message: GONE_TEXT })
    expect(GONE_TEXT).toMatch(/no longer exists/)
  })

  it("any other answer that is not ok fails the poll, with the server's plain message", () => {
    expect(loadOutcome(500, { error: "Something broke" }, NOW)).toEqual({
      kind: "failed",
      message: "Something broke",
      event: { type: "pollFailed" },
    })
    expect(loadOutcome(502, null, NOW)).toMatchObject({
      kind: "failed",
      message: "Could not load this packet",
    })
  })

  it("a 200 that is not a packet fails the poll too", () => {
    for (const body of [null, "x", [], {}, { warnings: "no" }]) {
      expect(loadOutcome(200, body, NOW), JSON.stringify(body)).toMatchObject({
        kind: "failed",
        event: { type: "pollFailed" },
      })
    }
  })

  it("three failed polls in a row stop the polling; a 404 stops it at once", () => {
    let state = nextPollState(initialPoll, { type: "pollOk", running: true })
    expect(state.active).toBe(true)
    for (let i = 0; i < 2; i++) {
      const out = loadOutcome(500, null, NOW)
      state = nextPollState(
        state,
        (out as { event: Parameters<typeof nextPollState>[1] }).event,
      )
    }
    expect(state).toMatchObject({ active: true, lost: false })
    state = nextPollState(state, { type: "pollFailed" })
    expect(state).toMatchObject({ active: false, lost: true })
  })
})
