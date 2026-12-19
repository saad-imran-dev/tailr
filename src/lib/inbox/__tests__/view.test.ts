import { describe, expect, it } from "vitest"

import { classSource } from "@/lib/mail/status"
import {
  type EventRow,
  actionErrorText,
  answerText,
  groupEvents,
  inboxPollEvent,
  limitNote,
  sections,
  syncErrorText,
  syncLines,
  toEventRow,
  visibleText,
} from "../view"

const NOW = new Date("2026-12-16T12:00:00Z")
const day = (n: number) => new Date(NOW.getTime() - n * 86_400_000)

const raw = (over: Record<string, unknown> = {}) => ({
  id: "e1",
  receivedAt: day(1),
  fromAddr: "hr@acme.example",
  subject: "Hello",
  snippet: "Some text",
  class: "other",
  confidence: 0.9,
  applicationId: "a1",
  matchedBy: "alias",
  conflict: false,
  effect: "none",
  suggestedStatus: null,
  resolution: "none",
  application: {
    status: "applied",
    appliedAt: day(5),
    manualStatusAt: null,
    job: { company: "Acme", title: "Engineer" },
  },
  ...over,
})
const row = (over: Record<string, unknown> = {}) =>
  toEventRow(raw(over), NOW.getTime())

describe("toEventRow", () => {
  it("is plain data: dates as ISO text, and the packet's company and title", () => {
    expect(row()).toMatchObject({
      id: "e1",
      receivedAt: day(1).toISOString(),
      from: "hr@acme.example",
      subject: "Hello",
      snippet: "Some text",
      class: "other",
      applicationId: "a1",
      company: "Acme",
      title: "Engineer",
      applicationStatus: "applied",
      applied: true,
    })
  })

  it("an event with no packet has no company and cannot be accepted, but can be assigned", () => {
    const r = row({ applicationId: null, application: null })
    expect(r).toMatchObject({
      company: null,
      applicationStatus: null,
      applied: false,
      canAssign: true,
      canAccept: false,
    })
  })

  it("a suggestion can be accepted only while pending and only if its target is above the packet's status NOW", () => {
    const sug = {
      class: "rejection",
      effect: "suggested",
      resolution: "pending",
      suggestedStatus: "rejected",
    }
    expect(row(sug).canAccept).toBe(true)
    expect(row({ ...sug, resolution: "dismissed" }).canAccept).toBe(false)
    expect(row({ ...sug, resolution: "accepted" }).canAccept).toBe(false)
    expect(row({ ...sug, effect: "applied" }).canAccept).toBe(false)
    // The packet moved on to an offer: a rejection is not forward.
    expect(
      row({ ...sug, application: { ...raw().application, status: "offer" } })
        .canAccept,
    ).toBe(false)
    // An interview suggestion below the packet's interview status is not forward.
    expect(
      row({
        class: "interview_invite",
        effect: "suggested",
        resolution: "pending",
        suggestedStatus: "interview",
        application: { ...raw().application, status: "interview" },
      }).canAccept,
    ).toBe(false)
    expect(
      row({
        class: "interview_invite",
        effect: "suggested",
        resolution: "pending",
        suggestedStatus: "interview",
      }).canAccept,
    ).toBe(true)
  })

  it("an automatic no_response is judged as applied; the owner's own no_response is final", () => {
    const sug = {
      class: "rejection",
      effect: "suggested",
      resolution: "pending",
      suggestedStatus: "rejected",
    }
    expect(
      row({
        ...sug,
        application: { ...raw().application, status: "no_response" },
      }).canAccept,
    ).toBe(true)
    expect(
      row({
        ...sug,
        application: {
          ...raw().application,
          status: "no_response",
          manualStatusAt: day(2),
        },
      }).canAccept,
    ).toBe(false)
  })

  it("flags a late reply: a reply the alias found for a packet that is marked no_response", () => {
    const late = {
      class: "interview_invite",
      application: { ...raw().application, status: "no_response" },
    }
    expect(row(late).lateReply).toBe(true)
    expect(row({ ...late, class: "acknowledgement" }).lateReply).toBe(false)
    expect(row({ ...late, matchedBy: "company" }).lateReply).toBe(false)
    expect(row({ class: "interview_invite" }).lateReply).toBe(false)
  })

  it("a reply stored as 'late' (after the owner's own no_response or withdrawn) is flagged too", () => {
    const late = {
      class: "interview_invite",
      effect: "late",
      application: { ...raw().application, status: "withdrawn" },
    }
    expect(row(late).lateReply).toBe(true)
    expect(row({ ...late, class: "acknowledgement" }).lateReply).toBe(true)
    expect(row({ class: "interview_invite", effect: "none" }).lateReply).toBe(
      false,
    )
  })

  it("a packet with no applied date is marked, so the page can ask 'Mark applied?'", () => {
    expect(
      row({
        application: {
          ...raw().application,
          appliedAt: null,
          status: "prepared",
        },
      }),
    ).toMatchObject({ applied: false, applicationId: "a1" })
  })

  it("never lets a non-string field through, and cuts long ones", () => {
    const r = row({
      fromAddr: 42,
      subject: null,
      snippet: { a: 1 },
      class: "bogus",
    })
    expect(r.from).toBe("")
    expect(r.subject).toBe("")
    expect(r.snippet).toBe("")
    expect(r.class).toBe("other")
    expect(
      row({ subject: "s".repeat(5000) }).subject.length,
    ).toBeLessThanOrEqual(300)
  })

  it("keeps mail text exactly as text: markup is not touched (the page renders it as text)", () => {
    const r = row({
      subject: "<img src=x onerror=alert(1)>",
      snippet: "https://evil.example/x <script>1</script>",
    })
    expect(r.subject).toBe("<img src=x onerror=alert(1)>")
    expect(r.snippet).toBe("https://evil.example/x <script>1</script>")
  })
})

describe("groupEvents", () => {
  const rows: EventRow[] = [
    row({ id: "offer", class: "offer", receivedAt: day(2) }),
    row({ id: "rej", class: "rejection", receivedAt: day(3) }),
    row({ id: "oldrej", class: "rejection", receivedAt: day(60) }),
    row({
      id: "dismissedrej",
      class: "rejection",
      receivedAt: day(1),
      effect: "suggested",
      resolution: "dismissed",
    }),
    row({ id: "inv", class: "interview_invite", receivedAt: day(4) }),
    row({ id: "invold", class: "interview_invite", receivedAt: day(40) }),
    row({ id: "asm", class: "assessment", receivedAt: day(5) }),
    row({ id: "scr", class: "recruiter_screen", receivedAt: day(6) }),
    row({
      id: "sug",
      class: "interview_invite",
      effect: "suggested",
      resolution: "pending",
      suggestedStatus: "interview",
      receivedAt: day(7),
    }),
    row({
      id: "unm",
      class: "other",
      applicationId: null,
      application: null,
      receivedAt: day(8),
    }),
    row({
      id: "unminv",
      class: "interview_invite",
      applicationId: null,
      application: null,
      receivedAt: day(9),
    }),
    row({
      id: "never",
      class: "interview_invite",
      receivedAt: day(10),
      application: {
        ...raw().application,
        appliedAt: null,
        status: "prepared",
      },
    }),
    row({
      id: "nevack",
      class: "acknowledgement",
      receivedAt: day(11),
      application: {
        ...raw().application,
        appliedAt: null,
        status: "prepared",
      },
    }),
  ]
  const g = groupEvents(rows, NOW.getTime())

  it("offers and rejections from the last 30 days come first, newest first, never a dismissed one", () => {
    expect(g.top.map((r) => r.id)).toEqual(["offer", "rej"])
  })

  it("pending suggestions that can still be accepted", () => {
    expect(g.suggestions.map((r) => r.id)).toEqual(["sug"])
  })

  it("priority: interviews, assessments and screens of the last 30 days", () => {
    expect(g.priority.map((r) => r.id)).toEqual([
      "inv",
      "asm",
      "scr",
      "sug",
      "unminv",
      "never",
    ])
  })

  it("not applied yet: replies to a packet the owner has not marked applied", () => {
    expect(g.notApplied.map((r) => r.id)).toEqual(["never"])
  })

  it("unmatched: events with no packet", () => {
    expect(g.unmatched.map((r) => r.id)).toEqual(["unm", "unminv"])
  })

  it("recent: the latest 50, newest first", () => {
    const many = Array.from({ length: 80 }, (_, i) =>
      row({ id: `r${i}`, receivedAt: new Date(NOW.getTime() - i * 60_000) }),
    )
    const out = groupEvents(many, NOW.getTime()).recent
    expect(out).toHaveLength(50)
    expect(out[0].id).toBe("r0")
    expect(out[49].id).toBe("r49")
  })

  it("an offer or a rejection with a pending suggestion is in the top group, not hidden", () => {
    const out = groupEvents(
      [
        row({
          id: "r",
          class: "rejection",
          effect: "suggested",
          resolution: "pending",
          suggestedStatus: "rejected",
        }),
      ],
      NOW.getTime(),
    )
    expect(out.top.map((r) => r.id)).toEqual(["r"])
    expect(out.top[0].canAccept).toBe(true)
  })
})

describe("sections: what the page shows, each mail once, in this order", () => {
  const rows: EventRow[] = [
    row({ id: "offer", class: "offer", receivedAt: day(2) }),
    row({
      id: "sug",
      class: "interview_invite",
      effect: "suggested",
      resolution: "pending",
      suggestedStatus: "interview",
      receivedAt: day(7),
    }),
    row({ id: "inv", class: "interview_invite", receivedAt: day(4) }),
    row({
      id: "unm",
      class: "other",
      applicationId: null,
      application: null,
      receivedAt: day(8),
    }),
    row({
      id: "never",
      class: "interview_invite",
      receivedAt: day(10),
      application: {
        ...raw().application,
        appliedAt: null,
        status: "prepared",
      },
    }),
    row({ id: "old", class: "other", receivedAt: day(50) }),
  ]
  const out = sections(groupEvents(rows, NOW.getTime()))

  it("offers and rejections, then suggestions, then priority, then the rest, with titles", () => {
    expect(out.map((s) => [s.key, s.rows.map((r) => r.id)])).toEqual([
      ["top", ["offer"]],
      ["suggestions", ["sug"]],
      ["notApplied", ["never"]],
      ["priority", ["inv"]],
      ["unmatched", ["unm"]],
      ["recent", ["old"]],
    ])
    expect(out.every((s) => s.title.length > 0)).toBe(true)
  })

  it("an empty section is left out", () => {
    expect(sections(groupEvents([], NOW.getTime()))).toEqual([])
  })
})

describe("what is shown for an event", () => {
  it("a status word, and a class label, never a raw code", () => {
    expect(visibleText.className("interview_invite")).toBe(
      "Interview invitation",
    )
    expect(visibleText.className("recruiter_screen")).toBe("Recruiter screen")
    expect(visibleText.className("info_request")).toBe("Information request")
    expect(visibleText.className("whatever")).toBe("Other")
    expect(visibleText.statusWord("no_response")).toBe("no response")
    expect(visibleText.statusWord(null)).toBe("")
  })

  it("the day of a mail, and a safe text for a bad date", () => {
    expect(visibleText.day("2026-12-15T09:00:00.000Z")).toBe("2026-12-15")
    expect(visibleText.day("not a date")).toBe("")
    expect(visibleText.day(null)).toBe("")
  })
})

describe("syncLines and syncErrorText: counts and coded text only", () => {
  const summary = {
    folders: [
      {
        folder: "INBOX",
        fetched: 4,
        stored: 3,
        duplicates: 1,
        matched: 2,
        unmatched: 1,
        applied: 1,
        suggested: 1,
        lateReplies: 1,
        skipped: 1,
        warnings: ["message_too_large", "bad_mail"],
        complete: true,
      },
      {
        folder: "[Gmail]/Spam",
        fetched: 0,
        stored: 0,
        duplicates: 0,
        matched: 0,
        unmatched: 0,
        applied: 0,
        suggested: 0,
        lateReplies: 0,
        skipped: 0,
        warnings: ["imap_folder_unavailable"],
        complete: false,
      },
    ],
    staleMarked: 2,
  }

  it("one line per folder and one for no response, with counts", () => {
    const lines = syncLines(summary)
    expect(lines[0]).toContain("INBOX")
    expect(lines[0]).toContain("3 stored")
    expect(lines[0]).toContain("1 suggested")
    expect(lines[1]).toContain("not finished")
    expect(lines[lines.length - 1]).toContain("2")
  })

  it("warnings are shown as plain words, an unknown code as a generic one", () => {
    const text = syncLines(summary).join("\n")
    expect(text).toContain("a message was too large")
    expect(text).toContain("a folder is not on the server")
    expect(
      syncLines({
        folders: [{ ...summary.folders[0], warnings: ["x<script>"] }],
        staleMarked: 0,
      }).join("\n"),
    ).not.toContain("<script>")
  })

  it("the new codes have plain words too, and the new count is shown", () => {
    const f = {
      ...summary.folders[0],
      unrelated: 3,
      warnings: [
        "message_fetch_failed",
        "message_timeout",
        "imap_read_failed",
        "imap_connection_lost",
        "imap_timeout",
        "lock_lost",
      ],
    }
    const text = syncLines({ folders: [f], staleMarked: 0 }).join("\n")
    expect(text).toContain("a message could not be fetched")
    expect(text).toContain("the connection dropped")
    expect(text).toContain("the server was slow")
    expect(text).toContain("another sync took over")
    expect(text).toContain("took too long and was skipped")
    expect(text).toContain("refused several messages in a row")
    expect(syncErrorText("imap_tls_failed", "x")).toMatch(
      /certificate was not accepted/,
    )
    expect(syncErrorText("imap_tls_failed", "LOGIN saad@x pw")).not.toContain(
      "saad@",
    )
  })

  it("an answer that is not a summary shows nothing and does not throw", () => {
    expect(syncLines(null)).toEqual([])
    expect(syncLines({ folders: "x" })).toEqual([])
    expect(syncLines({ folders: [{ folder: 1 }] })).toEqual([])
  })

  it("every code the server can answer with has a fixed text, never the server's own", () => {
    for (const code of [
      "local_only",
      "sync_busy",
      "imap_env_missing",
      "imap_env_invalid",
      "mailbox_env_missing",
      "imap_auth_failed",
      "imap_connect_failed",
      "imap_timeout",
      "imap_folder_not_allowed",
      "sync_failed",
    ]) {
      const t = syncErrorText(
        code,
        "LOGIN failed for saad@example.com pw=hunter2",
      )
      expect(t.length).toBeGreaterThan(5)
      expect(t).not.toContain("hunter2")
      expect(t).not.toContain("saad@")
    }
    expect(syncErrorText("something_new", "secret text")).toBe(
      "The sync failed (something_new).",
    )
    expect(syncErrorText("bad code <b>", "x")).toBe("The sync failed.")
    expect(syncErrorText(undefined, undefined)).toBe("The sync failed.")
  })

  it("the codes the page is likely to meet have their own sentences", () => {
    expect(syncErrorText("sync_busy", "")).toBe("A sync is already running.")
    expect(syncErrorText("local_only", "")).toMatch(/machine Tailr runs on/)
    expect(syncErrorText("imap_auth_failed", "")).toMatch(/refused the login/)
    expect(syncErrorText("imap_connect_failed", "")).toMatch(
      /Could not connect/,
    )
    expect(syncErrorText("imap_timeout", "")).toMatch(/too long/)
    expect(syncErrorText("imap_env_invalid", "")).toMatch(/IMAP_PORT/)
    expect(syncErrorText("mailbox_env_missing", "")).toMatch(
      /APPLICATION_MAILBOX/,
    )
    expect(syncErrorText("imap_folder_not_allowed", "")).toMatch(/INBOX/)
  })

  it("a missing setting names the variable, as the server's fixed message does", () => {
    expect(
      syncErrorText(
        "imap_env_missing",
        'Set IMAP_PASSWORD in .env (see the README, "Mail tracking")',
      ),
    ).toContain("IMAP_PASSWORD")
    expect(
      syncErrorText("imap_env_missing", "Set IMAP_HOST in .env"),
    ).toContain("IMAP_HOST")
    // Only a variable name from the known list is ever repeated.
    expect(
      syncErrorText("imap_env_missing", "Set EVIL_NAME in .env"),
    ).not.toContain("EVIL_NAME")
  })
})

describe("actionErrorText", () => {
  it("a coded answer becomes a fixed sentence", () => {
    expect(actionErrorText(409, { error: "not_forward" })).toMatch(
      /already further/,
    )
    expect(actionErrorText(409, { error: "already_resolved" })).toMatch(
      /already/,
    )
    expect(actionErrorText(404, { error: "not_found" })).toMatch(/no longer/)
    expect(actionErrorText(409, { error: "preparing" })).toMatch(
      /being prepared/,
    )
    expect(actionErrorText(409, { error: "already_assigned" })).toMatch(
      /already/,
    )
  })

  it("anything else is a generic text: no raw string from the server", () => {
    expect(
      actionErrorText(500, { error: "PrismaClientKnownRequestError: secret" }),
    ).toBe("That did not work.")
    expect(actionErrorText(500, null)).toBe("That did not work.")
    expect(actionErrorText(0, undefined)).toBe("That did not work.")
  })
})

describe("inboxPollEvent: the same stop rules as the other pages", () => {
  it("a good answer keeps polling, anything else is a failed poll", () => {
    expect(inboxPollEvent(200)).toEqual({ type: "pollOk", running: true })
    expect(inboxPollEvent(204)).toEqual({ type: "pollOk", running: true })
    for (const s of [0, 301, 400, 403, 404, 409, 500, 503]) {
      expect(inboxPollEvent(s)).toEqual({ type: "pollFailed" })
    }
  })
})

describe("classSource: where a class came from, from the confidence (there is no column)", () => {
  it("0.9 is a phrase rule, anything lower and above 0 is a model, 0 is nothing", () => {
    expect(classSource(0.9)).toBe("rules")
    expect(classSource(0.85)).toBe("llm")
    expect(classSource(0.5)).toBe("llm")
    expect(classSource(0.01)).toBe("llm")
    expect(classSource(0)).toBe("none")
    expect(classSource(Number.NaN)).toBe("none")
    expect(classSource(-1)).toBe("none")
    expect(classSource("0.9" as unknown as number)).toBe("none")
  })

  it("a row carries it, and a model's class is worded as a guess, never as a fact", () => {
    expect(row({ confidence: 0.9 }).source).toBe("rules")
    const guess = row({ confidence: 0.8, class: "interview_invite" })
    expect(guess.source).toBe("llm")
    expect(visibleText.classLabel(guess)).toBe(
      "Possibly: interview invitation (read by a model)",
    )
    expect(
      visibleText.classLabel(
        row({ confidence: 0.9, class: "interview_invite" }),
      ),
    ).toBe("Interview invitation")
    expect(visibleText.classLabel(row({ confidence: 0, class: "other" }))).toBe(
      "Other",
    )
  })
})

describe("order: newest first, then by id", () => {
  it("the same moment is ordered by id, so the page does not jump between loads", () => {
    const same = day(1)
    const out = groupEvents(
      [
        row({ id: "b", receivedAt: same }),
        row({ id: "c", receivedAt: same }),
        row({ id: "a", receivedAt: same }),
      ],
      NOW.getTime(),
    ).recent
    expect(out.map((r) => r.id)).toEqual(["c", "b", "a"])
  })
})

describe("the answers of accept and dismiss, as the page words them", () => {
  it("every coded answer has a fixed sentence", () => {
    expect(
      answerText("accept", 200, { status: "rejected", changed: true }),
    ).toMatch(/rejected/)
    expect(
      answerText("accept", 200, {
        status: "rejected",
        changed: false,
        alreadyResolved: true,
      }),
    ).toMatch(/already/)
    expect(answerText("accept", 200, { alreadyResolved: true })).toMatch(
      /already/,
    )
    expect(answerText("dismiss", 200, { dismissed: true })).toMatch(/dismissed/)
    expect(answerText("dismiss", 200, { alreadyResolved: true })).toMatch(
      /already/,
    )
    expect(answerText("accept", 404, { error: "not_found" })).toMatch(
      /no longer/,
    )
    expect(answerText("accept", 409, { error: "no_suggestion" })).toMatch(
      /no suggestion/,
    )
    expect(answerText("accept", 409, { error: "not_forward" })).toMatch(
      /further along/,
    )
    expect(answerText("accept", 409, { error: "busy" })).toMatch(/same moment/)
  })

  it("an unknown answer is generic", () => {
    expect(answerText("accept", 500, { error: "boom: secret" })).toBe(
      "That did not work.",
    )
    expect(answerText("accept", 200, null)).toMatch(/done/i)
  })
})

describe("limitNote: the inbox says when it shows only part of the mail", () => {
  it("names the number when the list was cut, and says nothing otherwise", () => {
    expect(limitNote(true, 300)).toBe(
      "Showing only the newest 300 mails; older mail is not listed here.",
    )
    expect(limitNote(false, 300)).toBe("")
    expect(limitNote(undefined, 300)).toBe("")
    expect(limitNote(true, 0)).toBe(
      "Showing only the newest mails; older mail is not listed here.",
    )
  })
})
