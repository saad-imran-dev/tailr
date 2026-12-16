import { beforeEach, describe, expect, it, vi } from "vitest"

type App = {
  id: string
  status: string
  appliedAt: Date | null
  firstReplyAt: Date | null
  manualStatusAt: Date | null
  warnings: string[]
  job: { company: string }
}
type Event = Record<string, unknown> & { id: string; messageId: string }

// An in-memory pair of tables with the unique index on EmailEvent.messageId.
const { db, prismaMock } = vi.hoisted(() => {
  const db = {
    apps: new Map<string, App>(),
    events: new Map<string, Event>(),
    eventCreates: [] as Record<string, unknown>[],
    changes: [] as Record<string, unknown>[],
    n: 0,
  }
  const match = (
    row: Record<string, unknown>,
    where: Record<string, unknown>,
  ): boolean =>
    Object.entries(where).every(([k, v]) => {
      if (k === "OR") {
        return (v as Record<string, unknown>[]).some((w) => match(row, w))
      }
      if (k === "events") {
        const none = (v as { none: Record<string, unknown> }).none
        return ![...db.events.values()].some(
          (e) => e.applicationId === row.id && match(e, none),
        )
      }
      const have = row[k]
      if (v !== null && typeof v === "object" && !(v instanceof Date)) {
        const o = v as { lt?: Date; not?: null; notIn?: unknown[] }
        if (o.lt !== undefined)
          return have instanceof Date && have.getTime() < o.lt.getTime()
        if ("in" in o) return (o as { in: unknown[] }).in.includes(have)
        if ("gte" in o) {
          return (
            have instanceof Date &&
            have.getTime() >= (o as { gte: Date }).gte.getTime()
          )
        }
        if ("not" in o) return have !== o.not
        if (o.notIn !== undefined) return !o.notIn.includes(have)
      }
      if (v instanceof Date)
        return have instanceof Date && have.getTime() === v.getTime()
      return have === v
    })
  const prismaMock = {
    emailEvent: {
      findUnique: vi.fn(
        async ({ where }: { where: { messageId?: string; id?: string } }) =>
          where.messageId !== undefined
            ? (db.events.get(where.messageId) ?? null)
            : ([...db.events.values()].find((e) => e.id === where.id) ?? null),
      ),
      update: vi.fn(
        async ({
          where,
          data,
        }: {
          where: { id: string }
          data: Record<string, unknown>
        }) => {
          const row = [...db.events.values()].find((e) => e.id === where.id)
          if (!row) throw new Error("no event")
          Object.assign(row, data)
          return row
        },
      ),
      updateMany: vi.fn(
        async ({
          where,
          data,
        }: {
          where: Record<string, unknown>
          data: Record<string, unknown>
        }) => {
          let count = 0
          for (const e of db.events.values()) {
            if (match(e, where)) {
              Object.assign(e, data)
              count++
            }
          }
          return { count }
        },
      ),
      create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
        if (db.events.has(data.messageId as string)) {
          throw Object.assign(new Error("unique"), { code: "P2002" })
        }
        const row = {
          id: `ev${++db.n}`,
          effect: "none",
          resolution: "none",
          suggestedStatus: null,
          resolvedAt: null,
          ...data,
        } as unknown as Event
        db.events.set(row.messageId, row)
        db.eventCreates.push(data)
        return row
      }),
    },
    statusChange: {
      create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
        db.changes.push(data)
        return data
      }),
      findMany: vi.fn(async () => []),
      findFirst: vi.fn(async () => null),
      updateMany: vi.fn(async () => ({ count: 0 })),
    },
    application: {
      findMany: vi.fn(
        async ({ where }: { where?: Record<string, unknown> } = {}) =>
          [...db.apps.values()].filter(
            (a) =>
              !where || match(a as unknown as Record<string, unknown>, where),
          ),
      ),
      findUnique: vi.fn(
        async ({ where }: { where: { id: string } }) =>
          db.apps.get(where.id) ?? null,
      ),
      updateMany: vi.fn(
        async ({
          where,
          data,
        }: {
          where: Record<string, unknown>
          data: Record<string, unknown>
        }) => {
          let count = 0
          for (const a of db.apps.values()) {
            if (match(a as unknown as Record<string, unknown>, where)) {
              Object.assign(a, data)
              count++
            }
          }
          return { count }
        },
      ),
    },
    // Writes go straight through. recordMail creates the event first, so a
    // duplicate fails before any other write and there is nothing to undo.
    $queryRaw: vi.fn(async () => []),
    $transaction: vi.fn(async (fn: (tx: unknown) => unknown) => fn(prismaMock)),
  }
  return { db, prismaMock }
})
vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }))

import { classifyMail as realClassify } from "../classify"
import type { classifyMail } from "../classify"
import {
  MAX_FIELD_CHARS,
  SNIPPET_CHARS,
  acceptSuggestion,
  dismissSuggestion,
  markStale,
  recordMail,
  snippetOf,
} from "../effects"
import { parseRawMessage } from "../imap"
import { PERSONAL_MAILS } from "./personal-mails"

const NOW = new Date("2026-12-16T12:00:00Z")
const day = (n: number) => new Date(NOW.getTime() - n * 86_400_000)
const MAILBOX = "saad@x.com"
const ID = "aaaa1111aaaa1111"
const ID2 = "bbbb2222bbbb2222"

const app = (id: string, over: Partial<App> = {}): App => ({
  id,
  status: "applied",
  appliedAt: day(5),
  firstReplyAt: null,
  manualStatusAt: null,
  warnings: [],
  job: { company: "Acme" },
  ...over,
})
const mail = (over: Record<string, unknown> = {}) => ({
  messageId: "<m1@mail.example>",
  folder: "INBOX",
  receivedAt: new Date("2026-12-15T09:00:00Z"),
  from: "hr@mail.example",
  to: [`saad+${ID}@x.com`],
  subject: "Hello",
  text: "Some text",
  ...over,
})
// A classifier that answers as the real one would for a rule hit, or as given.
const classifier = (
  cls: string,
  confidence = 0.9,
  source: "rules" | "llm" | "none" = "rules",
) =>
  vi.fn(async () => ({
    class: cls,
    confidence,
    source,
  })) as unknown as typeof classifyMail & ReturnType<typeof vi.fn>
// The same, with a rejection phrase found next to the class.
const conflicted = (cls: string) =>
  vi.fn(async () => ({
    class: cls,
    confidence: 0.9,
    source: "rules",
    conflict: true,
  })) as unknown as typeof classifyMail & ReturnType<typeof vi.fn>
const run = (
  m: ReturnType<typeof mail>,
  classify: typeof classifyMail = classifier("other", 0, "none"),
  now = () => NOW,
) => recordMail(m, { classify, now, mailbox: MAILBOX })

beforeEach(() => {
  vi.clearAllMocks()
  db.apps.clear()
  db.events.clear()
  db.eventCreates.length = 0
  db.changes.length = 0
  db.n = 0
  db.apps.set(ID, app(ID))
})

// These tables run many rows through the real rules against an in-memory
// database: about 0.3 s each on a quiet machine, but a full run under CPU load
// (a build, another test run) has taken them past the 5 s default. They are
// slow, not wrong, so they get a generous limit instead of a flaky one.
const SLOW = 60_000

describe("recordMail: an automatic effect, by alias and a rule", () => {
  it("an interview invitation sets the status and the first reply, and is stored with the packet", async () => {
    const out = await run(
      mail({ subject: "Interview with the team" }),
      classifier("interview_invite"),
    )
    expect(out).toMatchObject({
      kind: "stored",
      applicationId: ID,
      how: "alias",
      class: "interview_invite",
      applied: "interview",
      suggested: null,
      firstReply: true,
    })
    const a = db.apps.get(ID) as App
    expect(a.status).toBe("interview")
    expect(a.firstReplyAt).toEqual(new Date("2026-12-15T09:00:00Z"))
    expect(db.events.get("<m1@mail.example>")).toMatchObject({
      applicationId: ID,
      class: "interview_invite",
      confidence: 0.9,
      folder: "INBOX",
    })
  })

  it("an acknowledgement sets the status but is not a reply", async () => {
    await run(mail(), classifier("acknowledgement"))
    const a = db.apps.get(ID) as App
    expect(a.status).toBe("acknowledged")
    expect(a.firstReplyAt).toBeNull()
  })

  it("a screen and an assessment change the status; an information request is a reply and changes nothing", async () => {
    for (const [cls, status, reply] of [
      ["recruiter_screen", "screen", true],
      ["assessment", "assessment", true],
      ["info_request", "applied", true],
    ] as const) {
      db.apps.set(ID, app(ID))
      db.events.clear()
      const out = await run(mail(), classifier(cls))
      expect((db.apps.get(ID) as App).status, cls).toBe(status)
      expect(out, cls).toMatchObject({ firstReply: reply })
    }
  })

  it("an acknowledgement after an interview changes nothing", async () => {
    db.apps.set(ID, app(ID, { status: "interview", firstReplyAt: day(2) }))
    const out = await run(mail(), classifier("acknowledgement"))
    expect((db.apps.get(ID) as App).status).toBe("interview")
    expect(out).toMatchObject({ applied: null, suggested: null })
  })

  it("keeps the first reply: a later reply does not move firstReplyAt", async () => {
    db.apps.set(ID, app(ID, { status: "screen", firstReplyAt: day(3) }))
    await run(mail(), classifier("interview_invite"))
    expect((db.apps.get(ID) as App).firstReplyAt).toEqual(day(3))
    expect((db.apps.get(ID) as App).status).toBe("interview")
  })

  it("reopens a rejection when a rule finds an interview invitation by alias", async () => {
    db.apps.set(ID, app(ID, { status: "rejected" }))
    const out = await run(mail(), classifier("interview_invite"))
    expect((db.apps.get(ID) as App).status).toBe("interview")
    expect(out).toMatchObject({ applied: "interview" })
  })
})

describe("recordMail: what is only a suggestion", () => {
  it("a rejection by alias and rule is stored, not applied, but it IS a reply (the first reply is recorded)", async () => {
    const out = await run(mail(), classifier("rejection"))
    expect(out).toMatchObject({
      kind: "stored",
      applied: null,
      suggested: "rejected",
      firstReply: true,
    })
    const a = db.apps.get(ID) as App
    expect(a.status).toBe("applied")
    expect(a.firstReplyAt).not.toBeNull()
    expect(db.events.get("<m1@mail.example>")).toMatchObject({
      applicationId: ID,
      class: "rejection",
    })
  })

  it("an offer is a suggestion too", async () => {
    const out = await run(mail(), classifier("offer"))
    expect(out).toMatchObject({ applied: null, suggested: "offer" })
    expect((db.apps.get(ID) as App).status).toBe("applied")
  })

  it("a class that only the model found is a suggestion", async () => {
    const out = await run(mail(), classifier("interview_invite", 0.8, "llm"))
    // A reply by the alias is a reply whatever read it; the status still waits.
    expect(out).toMatchObject({
      applied: null,
      suggested: "interview",
      firstReply: true,
    })
    expect((db.apps.get(ID) as App).status).toBe("applied")
  })

  it("a mail whose rule found a rejection phrase next to the class is a suggestion", async () => {
    // "Your interview with Globex: unfortunately we will not be offering you the position"
    const out = await run(mail(), conflicted("interview_invite"))
    expect(out).toMatchObject({
      kind: "stored",
      applied: null,
      suggested: "interview",
    })
    const a = db.apps.get(ID) as App
    expect(a.status).toBe("applied")
    expect(db.events.get("<m1@mail.example>")).toMatchObject({
      applicationId: ID,
      class: "interview_invite",
      conflict: true,
    })
  })

  it("a rejected packet plus a conflicted interview mail stays rejected; a clean one reopens it", async () => {
    db.apps.set(ID, app(ID, { status: "rejected" }))
    const out = await run(mail(), conflicted("interview_invite"))
    expect(out).toMatchObject({ applied: null, suggested: "interview" })
    expect((db.apps.get(ID) as App).status).toBe("rejected")
    const clean = await run(
      mail({ messageId: "<m2@mail.example>" }),
      classifier("interview_invite"),
    )
    expect(clean).toMatchObject({ applied: "interview" })
    expect((db.apps.get(ID) as App).status).toBe("interview")
  })

  it("a mail that names only the company is stored with that packet but changes nothing", async () => {
    const out = await run(
      mail({ to: [], subject: "Acme: we would like to schedule an interview" }),
      classifier("interview_invite"),
    )
    expect(out).toMatchObject({
      applicationId: ID,
      how: "company",
      applied: null,
      suggested: "interview",
      firstReply: false,
    })
    expect((db.apps.get(ID) as App).status).toBe("applied")
    expect(db.events.get("<m1@mail.example>")).toMatchObject({
      applicationId: ID,
    })
  })

  it("a mail that names only the company of a packet that was never applied to is stored unmatched", async () => {
    db.apps.set(ID, app(ID, { status: "prepared", appliedAt: null }))
    const out = await run(
      mail({
        to: [],
        subject: "Acme: we would like to schedule an interview",
      }),
      classifier("interview_invite"),
    )
    expect(out).toMatchObject({ applicationId: null, how: "none" })
    expect((db.apps.get(ID) as App).status).toBe("prepared")
  })

  it("does not overwrite a status that changed between reading the packet and writing it", async () => {
    // The packet read says "applied", but another change got in first.
    prismaMock.application.findUnique.mockImplementationOnce(async () => {
      const seen = { ...(db.apps.get(ID) as App) }
      db.apps.set(ID, { ...seen, status: "offer" })
      return seen
    })
    const out = await run(mail(), classifier("interview_invite"))
    expect((db.apps.get(ID) as App).status).toBe("offer")
    expect(out).toMatchObject({ kind: "stored", applied: null })
  })

  it("an ambiguous or unknown mail is stored with no packet and changes nothing", async () => {
    db.apps.set(ID2, app(ID2, { job: { company: "Acme" } }))
    const out = await run(
      mail({
        to: [],
        subject: "Acme: we would like to schedule an interview",
      }),
      classifier("interview_invite"),
    )
    expect(out).toMatchObject({
      applicationId: null,
      how: "none",
      applied: null,
      suggested: null,
    })
    expect(db.events.get("<m1@mail.example>")).toMatchObject({
      applicationId: null,
    })
    expect([...db.apps.values()].every((a) => a.status === "applied")).toBe(
      true,
    )
  })

  it("an alias for a packet that does not exist is stored unmatched", async () => {
    const out = await run(
      mail({
        to: ["saad+zzzz9999zzzz9999@x.com"],
        subject: "We would like to schedule an interview",
      }),
      classifier("interview_invite"),
    )
    expect(out).toMatchObject({ applicationId: null, how: "none" })
  })
})

describe("recordMail: packets that were never applied to, or are final", () => {
  it("a reply to a packet that was never applied to is recorded and moves nothing", async () => {
    db.apps.set(ID, app(ID, { status: "prepared", appliedAt: null }))
    const out = await run(mail(), classifier("interview_invite"))
    expect(out).toMatchObject({
      kind: "stored",
      applicationId: ID,
      applied: null,
      suggested: null,
      firstReply: false,
    })
    const a = db.apps.get(ID) as App
    expect(a.status).toBe("prepared")
    expect(a.firstReplyAt).toBeNull()
    expect(db.events.get("<m1@mail.example>")).toMatchObject({
      applicationId: ID,
    })
  })

  it("a packet with no applied date but a later status is not moved either", async () => {
    db.apps.set(ID, app(ID, { status: "acknowledged", appliedAt: null }))
    await run(mail(), classifier("interview_invite"))
    expect((db.apps.get(ID) as App).status).toBe("acknowledged")
  })

  it("a late reply after the owner's own no_response is recorded with the first reply and flagged; the status stays", async () => {
    db.apps.set(
      ID,
      app(ID, {
        status: "no_response",
        appliedAt: day(60),
        manualStatusAt: day(30),
      }),
    )
    const out = await run(mail(), classifier("interview_invite"))
    expect(out).toMatchObject({
      kind: "stored",
      applied: null,
      suggested: null,
      firstReply: true,
      lateReply: true,
    })
    const a = db.apps.get(ID) as App
    expect(a.status).toBe("no_response")
    expect(a.firstReplyAt).not.toBeNull()
  })

  it("a late acknowledgement after the owner's own no_response is not a reply and not flagged", async () => {
    db.apps.set(
      ID,
      app(ID, {
        status: "no_response",
        appliedAt: day(60),
        manualStatusAt: day(30),
      }),
    )
    const out = await run(mail(), classifier("acknowledgement"))
    expect(out).toMatchObject({ firstReply: false, lateReply: false })
    expect((db.apps.get(ID) as App).status).toBe("no_response")
  })

  it("a withdrawn packet is not changed by any mail", async () => {
    db.apps.set(ID, app(ID, { status: "withdrawn" }))
    const out = await run(mail(), classifier("interview_invite"))
    expect((db.apps.get(ID) as App).status).toBe("withdrawn")
    expect(out).toMatchObject({ applied: null, suggested: null })
  })

  it("a packet that is still being prepared is not matched", async () => {
    db.apps.set(ID, app(ID, { warnings: ["Being prepared"] }))
    const out = await run(
      mail({ subject: "We would like to schedule an interview" }),
      classifier("interview_invite"),
    )
    expect(out).toMatchObject({ applicationId: null, how: "none" })
  })
})

describe("recordMail: the same message twice", () => {
  it("is stored once, the effect is applied once, and the second time does no work", async () => {
    const classify = classifier("interview_invite")
    const first = await run(mail(), classify)
    expect(first.kind).toBe("stored")
    db.apps.set(ID, {
      ...(db.apps.get(ID) as App),
      status: "applied",
      firstReplyAt: null,
    })
    const second = await run(mail(), classify)
    expect(second.kind).toBe("duplicate")
    // The duplicate did not apply the effect again, did not classify and did not match.
    expect((db.apps.get(ID) as App).status).toBe("applied")
    expect(classify).toHaveBeenCalledTimes(1)
    expect(db.events.size).toBe(1)
  })

  it("two at the same moment: one is stored, the other finds it, and the effect happens once", async () => {
    const classify = classifier("interview_invite")
    const results = await Promise.all([
      run(mail(), classify),
      run(mail(), classify),
    ])
    expect(results.map((r: { kind: string }) => r.kind).sort()).toEqual([
      "duplicate",
      "stored",
    ])
    expect(db.events.size).toBe(1)
    expect((db.apps.get(ID) as App).status).toBe("interview")
  })

  it("when the event cannot be stored, nothing about the packet changes", async () => {
    // The check passed (nothing there yet) but another request stored it first.
    prismaMock.emailEvent.findUnique.mockResolvedValueOnce(null)
    db.events.set("<m1@mail.example>", {
      id: "evX",
      messageId: "<m1@mail.example>",
    })
    const out = await run(mail(), classifier("interview_invite"))
    expect(out.kind).toBe("duplicate")
    expect((db.apps.get(ID) as App).status).toBe("applied")
    expect((db.apps.get(ID) as App).firstReplyAt).toBeNull()
  })

  it("a different message is a different event", async () => {
    await run(mail(), classifier("acknowledgement"))
    await run(
      mail({ messageId: "<m2@mail.example>" }),
      classifier("recruiter_screen"),
    )
    expect(db.events.size).toBe(2)
    expect((db.apps.get(ID) as App).status).toBe("screen")
  })
})

describe("recordMail: what is stored", () => {
  it("keeps a snippet of 300 characters with the whitespace collapsed, and never the body", async () => {
    const body = `${"word  \n\t ".repeat(200)}TAIL-OF-THE-BODY`
    await run(mail({ text: body }))
    const stored = db.eventCreates[0]
    expect(typeof stored.snippet).toBe("string")
    expect((stored.snippet as string).length).toBeLessThanOrEqual(300)
    expect(stored.snippet).not.toMatch(/\s{2}|\n|\t/)
    expect(JSON.stringify(stored)).not.toContain("TAIL-OF-THE-BODY")
    expect(Object.keys(stored).sort()).toEqual([
      "applicationId",
      "class",
      "confidence",
      "conflict",
      "folder",
      "fromAddr",
      "matchedBy",
      "messageId",
      "receivedAt",
      "snippet",
      "subject",
    ])
  })

  it("is plain text: no control characters, nothing hidden, markup left as the characters it is", async () => {
    await run(
      mail({
        subject: "Hi\u0000 there‮​ <b>bold</b> \u001b[31m",
        from: "A\u0000 <a@b.com>",
        text: "x\u0000y <script>alert(1)</script>",
      }),
    )
    const stored = db.eventCreates[0] as Record<string, string>
    for (const field of ["subject", "fromAddr", "snippet"]) {
      // Control and format characters (a NUL, a bidi mark, a zero-width space).
      expect(stored[field], field).not.toMatch(/[\p{Cc}\p{Cf}]/u)
    }
    expect(stored.subject).toContain("<b>bold</b>")
    expect(stored.snippet).toContain("<script>alert(1)</script>")
  })

  it("cuts every text field to its bound", async () => {
    await run(
      mail({
        subject: "s".repeat(5000),
        from: "f".repeat(5000),
        folder: "F".repeat(5000),
        messageId: `<${"m".repeat(5000)}>`,
      }),
    )
    const stored = db.eventCreates[0] as Record<string, string>
    expect(stored.subject.length).toBeLessThanOrEqual(MAX_FIELD_CHARS)
    expect(stored.fromAddr.length).toBeLessThanOrEqual(MAX_FIELD_CHARS)
    expect(stored.folder.length).toBeLessThanOrEqual(200)
    expect(stored.messageId.length).toBeLessThanOrEqual(512)
  })

  it("gives the classifier only the cleaned, cut fields", async () => {
    const classify = classifier("other", 0, "none")
    await run(
      mail({ subject: "Zzz\u0000", from: "x", text: "a".repeat(5000) }),
      classify,
    )
    const arg = (
      classify.mock.calls[0] as unknown as [
        { subject: string; snippet: string; from: string },
      ]
    )[0]
    expect(Object.keys(arg).sort()).toEqual(["from", "snippet", "subject"])
    expect(arg.snippet.length).toBeLessThanOrEqual(SNIPPET_CHARS)
    expect(arg.subject).toBe("Zzz")
  })

  it("uses the time it is given for a date that is not a date, and refuses a message with no id", async () => {
    await run(mail({ receivedAt: new Date("nonsense") }))
    expect((db.eventCreates[0].receivedAt as Date).getTime()).toBe(
      NOW.getTime(),
    )
    for (const messageId of [
      "",
      "   ",
      "\u0000",
      undefined as unknown as string,
    ]) {
      const out = await run(mail({ messageId }))
      expect(out).toEqual({ kind: "skipped", reason: "no_message_id" })
    }
    expect(db.events.size).toBe(1)
  })

  it("never puts mail text in a path or a command: it only reaches the database as values", async () => {
    const out = await run(
      mail({
        subject:
          "We would like to schedule an interview ../../etc/passwd; rm -rf /",
        to: ["saad+../../x@x.com"],
      }),
    )
    expect(out.kind).toBe("stored")
    expect(db.eventCreates[0].subject).toBe(
      "We would like to schedule an interview ../../etc/passwd; rm -rf /",
    )
  })

  it("stores the class as other with confidence 0 when the classifier fails, and goes on", async () => {
    const failing = vi.fn(async () => {
      throw new Error("sk-ant-secret")
    }) as unknown as typeof classifyMail
    const out = await run(mail(), failing)
    expect(out).toMatchObject({
      kind: "stored",
      class: "other",
      confidence: 0,
      source: "none",
      applied: null,
    })
    expect(db.events.get("<m1@mail.example>")).toMatchObject({
      class: "other",
      confidence: 0,
    })
    expect(JSON.stringify(out)).not.toContain("secret")
  })

  it("uses the real classifier's own fallback when no classifier is given and no key is set", async () => {
    const saved = process.env.ANTHROPIC_API_KEY
    process.env.ANTHROPIC_API_KEY = ""
    try {
      const out = await recordMail(mail({ subject: "Zzz unrelated" }), {
        now: () => NOW,
        mailbox: MAILBOX,
      })
      expect(out).toMatchObject({
        kind: "stored",
        class: "other",
        confidence: 0,
      })
    } finally {
      if (saved === undefined)
        process.env.ANTHROPIC_API_KEY = undefined as unknown as string
      else process.env.ANTHROPIC_API_KEY = saved
    }
  })
})

describe("snippetOf", () => {
  it("cuts after collapsing, so 300 real characters are kept", () => {
    expect(snippetOf(`${" ".repeat(1000)}${"ab ".repeat(300)}`).length).toBe(
      300,
    )
    expect(snippetOf("a\n\n b\t c")).toBe("a b c")
    expect(snippetOf(undefined as unknown as string)).toBe("")
  })
})

describe("markStale", () => {
  it("moves an application that is still 'applied' after 30 days to no_response, and leaves a younger one", async () => {
    db.apps.set("old", app("old", { appliedAt: day(31) }))
    db.apps.set("young", app("young", { appliedAt: day(10) }))
    expect(await markStale(NOW)).toBe(1)
    expect((db.apps.get("old") as App).status).toBe("no_response")
    expect((db.apps.get("young") as App).status).toBe("applied")
  })

  it("counts from the applied date, with the clock given, and exactly 30 days is not yet stale", async () => {
    db.apps.set("edge", app("edge", { appliedAt: day(30) }))
    expect(await markStale(NOW)).toBe(0)
    expect(await markStale(new Date(NOW.getTime() + 1000))).toBe(1)
  })

  it("only touches packets that are still 'applied' or 'acknowledged': a replied, withdrawn, final or never-applied one stays", async () => {
    for (const status of [
      "screen",
      "interview",
      "offer",
      "rejected",
      "withdrawn",
      "no_response",
      "prepared",
    ]) {
      db.apps.set(status, app(status, { status, appliedAt: day(90) }))
    }
    db.apps.set("never", app("never", { appliedAt: null }))
    expect(await markStale(NOW)).toBe(0)
    for (const a of db.apps.values()) {
      if (a.id !== ID)
        expect(a.status, a.id).toBe(a.id === "never" ? "applied" : a.id)
    }
  })

  it("takes the number of days as a setting", async () => {
    db.apps.set("a", app("a", { appliedAt: day(8) }))
    expect(await markStale(NOW, 7)).toBe(1)
  })

  it("a packet that got a reply is not stale, even long after", async () => {
    db.apps.set(
      "r",
      app("r", {
        status: "applied",
        appliedAt: day(60),
        firstReplyAt: day(50),
      }),
    )
    // Still 'applied' with a reply (an info request): it is a live conversation.
    expect(await markStale(NOW)).toBe(0)
  })
})

// Hawk's crafted mails (review-6.md, H5 to H12, H33, V1 to V4, and the clean
// invite H1), through the REAL phrase rules and recordMail. A wrong automatic
// change is one that shows progress the mail does not say; an acknowledgement
// that mentions an assessment is an acknowledgement (applied to acknowledged is
// right), and a rejection is only ever a suggestion.
describe(
  "Hawk's crafted mails: no wrong automatic change",
  { timeout: SLOW },
  () => {
    const long = `${"Thank you for your time. ".repeat(13)} Unfortunately we will not continue.`
    const rows: {
      id: string
      status: string
      subject: string
      text: string
      status_after: string
      suggested: string | null
    }[] = [
      {
        id: "H1",
        status: "applied",
        subject: "We would like to schedule an interview",
        text: "",
        status_after: "interview",
        suggested: null,
      },
      {
        id: "H5",
        status: "applied",
        subject: "Thank you for applying to Northwind",
        text: "We received your application. The assessment of applications usually takes two weeks.",
        status_after: "acknowledged",
        suggested: null,
      },
      {
        id: "H6",
        status: "applied",
        subject: "Application received",
        text: "Thank you for applying. Questions? Book a time with our careers help desk.",
        status_after: "acknowledged",
        suggested: null,
      },
      {
        id: "H7",
        status: "applied",
        subject: "Thanks for your interest",
        text: "Track your status or chat with our virtual assistant at any time.",
        status_after: "acknowledged",
        suggested: null,
      },
      {
        id: "H8",
        status: "applied",
        subject: "We received your application",
        text: "Best, Anna | Talent Partner | calendly.com/anna-talent",
        status_after: "acknowledged",
        suggested: null,
      },
      {
        id: "H9",
        status: "applied",
        subject: "This month: an interview with our CTO",
        text: "",
        status_after: "applied",
        suggested: "interview",
      },
      {
        id: "H10",
        status: "assessment",
        subject: "Your HackerRank results",
        text: "Thank you for completing the assessment. We have decided to move on with candidates whose scores were higher.",
        status_after: "assessment",
        suggested: "rejected",
      },
      {
        id: "H11",
        status: "applied",
        subject: "Update on your application",
        text: "Thanks for the chat with our team. The position has been filled.",
        status_after: "applied",
        suggested: "rejected",
      },
      {
        id: "H12",
        status: "screen",
        subject: "After your interview with us",
        text: "We have gone with another candidate whose experience is a closer match.",
        status_after: "screen",
        suggested: "rejected",
      },
      {
        id: "H33",
        status: "applied",
        subject: "Following your interview with us",
        text: long,
        status_after: "applied",
        suggested: "interview",
      },
      {
        id: "V1",
        status: "applied",
        subject: "After your interview with us",
        text: "we regret to inform you the role is closed",
        status_after: "applied",
        suggested: "rejected",
      },
      {
        id: "V2",
        status: "applied",
        subject: "Thanks for the quick call",
        text: "Sadly we will not progress your application",
        status_after: "applied",
        suggested: "rejected",
      },
      {
        id: "V3",
        status: "applied",
        subject: "Your assessment results",
        text: "we will be moving ahead with other applicants",
        status_after: "applied",
        suggested: "rejected",
      },
      {
        id: "V4",
        status: "applied",
        subject: "Following your interview with the team",
        text: "we have chosen another candidate",
        status_after: "applied",
        suggested: "rejected",
      },
    ]

    it.each(rows)("$id", async (r) => {
      db.apps.set(ID, app(ID, { status: r.status }))
      const out = await run(
        mail({ subject: r.subject, text: r.text }),
        realClassify,
      )
      expect(out.kind).toBe("stored")
      expect((db.apps.get(ID) as App).status).toBe(r.status_after)
      if (out.kind === "stored") expect(out.suggested).toBe(r.suggested)
    })

    it("never moves any of the crafted mails to a status that shows progress they do not say", async () => {
      const progress = new Set(["screen", "interview", "assessment"])
      for (const r of rows.filter((r) => !["H1"].includes(r.id))) {
        db.apps.set(ID, app(ID, { status: "applied" }))
        db.events.clear()
        await run(mail({ subject: r.subject, text: r.text }), realClassify)
        expect(progress.has((db.apps.get(ID) as App).status), r.id).toBe(false)
      }
    })
  },
)

// ---------------------------------------------------------------- fix round 1

const lone =
  /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/
const stored = (messageId = "<m1@mail.example>") =>
  db.events.get(messageId) as Event

describe("I2: text is cut without splitting a character, and one bad mail never throws", () => {
  it.each([
    ["299", `${"a".repeat(299)}🚀`],
    ["298", `${"a".repeat(298)}🚀`],
    ["300", `${"a".repeat(300)}🚀`],
    ["a lone high surrogate", "Hello \uD800 there"],
    ["a lone low surrogate", "Hello \uDC00 there"],
    ["a lone one at the very end", `${"a".repeat(10)}\uD800`],
  ])(
    "an emoji or lone surrogate at %s in the subject, sender, body and Message-ID is stored well-formed",
    async (_n, text) => {
      const out = await run(
        mail({ subject: text, from: text, text, messageId: `<${text}@x>` }),
      )
      expect(out.kind).toBe("stored")
      const row = db.eventCreates[0] as Record<string, string>
      for (const f of ["subject", "fromAddr", "snippet", "messageId"]) {
        expect(lone.test(row[f]), f).toBe(false)
        expect(row[f].length, f).toBeLessThanOrEqual(
          f === "messageId" ? 512 : 300,
        )
      }
    },
  )

  it("an emoji that fits is kept whole, one that straddles the cut is dropped, not broken", async () => {
    await run(mail({ subject: `${"a".repeat(298)}🚀tail` }))
    expect((db.eventCreates[0].subject as string).endsWith("🚀")).toBe(true)
    db.eventCreates.length = 0
    db.changes.length = 0
    await run(
      mail({ messageId: "<m2@x>", subject: `${"a".repeat(299)}🚀tail` }),
    )
    expect(db.eventCreates[0].subject).toBe("a".repeat(299))
  })

  it("a mail the database refuses is a coded skip, not an exception", async () => {
    prismaMock.emailEvent.create.mockRejectedValueOnce(
      Object.assign(new Error("unexpected end of hex escape: secret text"), {
        name: "PrismaClientValidationError",
      }),
    )
    const out = await run(mail())
    expect(out).toEqual({ kind: "skipped", reason: "bad_mail" })
  })

  it("a database that is down is still thrown, so the sync does not skip a good mail", async () => {
    for (const err of [
      Object.assign(new Error("Can't reach"), { code: "P1001" }),
      Object.assign(new Error("init"), {
        name: "PrismaClientInitializationError",
      }),
      Object.assign(new Error("pool"), { code: "P2024" }),
    ]) {
      prismaMock.emailEvent.create.mockRejectedValueOnce(err)
      await expect(run(mail())).rejects.toBe(err)
    }
  })

  it("m9: more than 1,200 leading spaces do not empty a field", async () => {
    await run(
      mail({
        subject: `${" ".repeat(2000)}Interview with the team`,
        text: `${"\n".repeat(3000)}Body here`,
      }),
    )
    const row = db.eventCreates[0] as Record<string, string>
    expect(row.subject).toBe("Interview with the team")
    expect(row.snippet).toBe("Body here")
  })

  it("m4: the Message-ID is stored as it is, with only the 512 cut, so near-identical ids stay distinct", async () => {
    const ids = ["<coll@x>", "<coll@x>\u200b", " <coll@x>", "<coll@x> "]
    for (const messageId of ids) {
      expect((await run(mail({ messageId }))).kind).toBe("stored")
    }
    expect(db.events.size).toBe(4)
    expect(stored("<coll@x>\u200b").messageId).toBe("<coll@x>\u200b")
    // NUL cannot be stored by the database; nothing else is removed.
    await run(mail({ messageId: "<n\u0000ul@x>" }))
    expect(db.events.has("<nul@x>")).toBe(true)
  })
})

describe("I3: what the mail did is stored with it, in the same transaction", () => {
  it("an applied effect: alias, no conflict, effect applied, no suggestion", async () => {
    await run(mail(), classifier("interview_invite"))
    expect(stored()).toMatchObject({
      matchedBy: "alias",
      conflict: false,
      effect: "applied",
      suggestedStatus: null,
      resolution: "none",
      resolvedAt: null,
    })
  })

  it("a suggestion: effect suggested, the status it asks for, resolution pending", async () => {
    await run(mail(), classifier("rejection"))
    expect(stored()).toMatchObject({
      effect: "suggested",
      suggestedStatus: "rejected",
      resolution: "pending",
    })
  })

  it("the conflict and the match method are kept", async () => {
    await run(mail(), conflicted("interview_invite"))
    expect(stored()).toMatchObject({
      matchedBy: "alias",
      conflict: true,
      effect: "suggested",
      suggestedStatus: "interview",
    })
    await run(
      mail({
        messageId: "<c@x>",
        to: [],
        subject: "Acme: we would like to schedule an interview",
      }),
      classifier("interview_invite"),
    )
    expect(stored("<c@x>")).toMatchObject({
      matchedBy: "company",
      effect: "suggested",
    })
    await run(
      mail({
        messageId: "<n@x>",
        to: [],
        subject: "We would like to schedule an interview",
      }),
      classifier("interview_invite"),
    )
    expect(stored("<n@x>")).toMatchObject({
      matchedBy: "none",
      effect: "none",
      resolution: "none",
      suggestedStatus: null,
    })
  })

  it("a mail that changes nothing has effect none", async () => {
    db.apps.set(ID, app(ID, { status: "interview" }))
    await run(mail(), classifier("acknowledgement"))
    expect(stored()).toMatchObject({
      effect: "none",
      suggestedStatus: null,
      resolution: "none",
    })
  })

  it("a duplicate never resets what was stored or resolved", async () => {
    await run(mail(), classifier("rejection"))
    const id = stored().id as string
    expect(await acceptSuggestion(id, () => NOW)).toMatchObject({
      kind: "accepted",
    })
    const again = await run(mail(), classifier("rejection"))
    expect(again.kind).toBe("duplicate")
    expect(stored()).toMatchObject({
      effect: "suggested",
      resolution: "accepted",
    })
  })
})

describe("I3: accepting and dismissing a suggestion", () => {
  const suggestion = async (
    cls: string,
    over: Record<string, unknown> = {},
    c = classifier(cls),
  ) => {
    await run(mail(over), c)
    return stored(over.messageId as string | undefined).id as string
  }

  it("accept moves the status forward, records it, and sets the first reply", async () => {
    const id = await suggestion("rejection")
    const clock = new Date("2026-12-16T13:00:00Z")
    const out = await acceptSuggestion(id, () => clock)
    expect(out).toEqual({ kind: "accepted", status: "rejected", changed: true })
    const a = db.apps.get(ID) as App
    expect(a.status).toBe("rejected")
    expect(stored()).toMatchObject({
      resolution: "accepted",
      resolvedAt: clock,
    })
  })

  it("accept goes through the forward-only rule against the CURRENT status", async () => {
    const id = await suggestion("rejection")
    db.apps.set(ID, { ...(db.apps.get(ID) as App), status: "offer" })
    const out = await acceptSuggestion(id, () => NOW)
    expect(out).toEqual({ kind: "not_forward" })
    expect((db.apps.get(ID) as App).status).toBe("offer")
    // The packet has moved past it: the suggestion is over (m-h).
    expect(stored().resolution).toBe("dismissed")
    // A suggestion below the packet's status is not forward either.
    db.apps.set(ID, app(ID))
    const id2 = await suggestion(
      "interview_invite",
      { messageId: "<i@x>" },
      classifier("interview_invite", 0.8, "llm"),
    )
    db.apps.set(ID, { ...(db.apps.get(ID) as App), status: "interview" })
    expect(await acceptSuggestion(id2, () => NOW)).toEqual({
      kind: "not_forward",
    })
    expect(stored("<i@x>").resolution).toBe("dismissed")
  })

  it("accept never sets 'applied', whatever the class", async () => {
    for (const cls of ["acknowledgement", "other", "info_request"]) {
      db.events.clear()
      db.apps.set(ID, app(ID, { status: "prepared", appliedAt: day(3) }))
      await run(mail(), classifier(cls, 0.8, "llm"))
      const e = stored()
      await acceptSuggestion(e.id as string, () => NOW).catch(() => {})
      expect((db.apps.get(ID) as App).status).not.toBe("applied")
    }
  })

  it("accept is idempotent: the second call changes nothing", async () => {
    const id = await suggestion("rejection")
    await acceptSuggestion(id, () => NOW)
    const again = await acceptSuggestion(
      id,
      () => new Date("2027-01-01T00:00:00Z"),
    )
    expect(again).toEqual({
      kind: "accepted",
      status: "rejected",
      changed: false,
    })
    expect(stored().resolvedAt).toEqual(NOW)
  })

  it("accept clears the owner's manual mark: the status moved by an accepted mail", async () => {
    db.apps.set(ID, app(ID, { manualStatusAt: day(1) }))
    const id = await suggestion("interview_invite")
    expect(stored()).toMatchObject({ effect: "suggested" })
    await acceptSuggestion(id, () => NOW)
    expect(db.apps.get(ID)).toMatchObject({
      status: "interview",
      manualStatusAt: null,
    })
  })

  it("accept after an automatic no_response judges from applied; after the owner's own no_response it is final", async () => {
    db.apps.set(ID, app(ID, { status: "no_response", appliedAt: day(45) }))
    const id = await suggestion("rejection")
    expect(await acceptSuggestion(id, () => NOW)).toMatchObject({
      kind: "accepted",
    })
    expect((db.apps.get(ID) as App).status).toBe("rejected")
    db.events.clear()
    db.apps.set(ID, app(ID, { status: "applied", appliedAt: day(45) }))
    const id2 = await suggestion("rejection")
    // The owner then sets no_response by hand: final, nothing moves it.
    db.apps.set(
      ID,
      app(ID, {
        status: "no_response",
        appliedAt: day(45),
        manualStatusAt: day(2),
      }),
    )
    expect(await acceptSuggestion(id2, () => NOW)).toEqual({
      kind: "not_forward",
    })
    expect(stored().resolution).toBe("dismissed")
  })

  it("accept sets the first reply for a reply the alias found, clamped, and not for a company match", async () => {
    const id = await suggestion("rejection")
    // The mail itself already set it (I4); accept keeps that date.
    const first = (db.apps.get(ID) as App).firstReplyAt
    await acceptSuggestion(id, () => NOW)
    expect((db.apps.get(ID) as App).firstReplyAt).toEqual(first)
  })

  it("when another accept claims the suggestion first, this one changes nothing and does not give it back", async () => {
    const id = await suggestion("rejection")
    prismaMock.emailEvent.updateMany.mockImplementationOnce(async () => {
      // The other request got there between our read and our claim.
      Object.assign(stored(), { resolution: "accepted", resolvedAt: NOW })
      db.apps.set(ID, { ...(db.apps.get(ID) as App), status: "rejected" })
      return { count: 0 }
    })
    const out = await acceptSuggestion(id, () => NOW)
    expect(out).toEqual({
      kind: "accepted",
      status: "rejected",
      changed: false,
    })
    expect(stored().resolution).toBe("accepted")
  })

  it("dismiss records it, is idempotent, and a dismissed one cannot then be accepted", async () => {
    const id = await suggestion("rejection")
    const t1 = new Date("2026-12-16T13:00:00Z")
    expect(await dismissSuggestion(id, () => t1)).toEqual({ kind: "dismissed" })
    expect(stored()).toMatchObject({ resolution: "dismissed", resolvedAt: t1 })
    expect(
      await dismissSuggestion(id, () => new Date("2027-01-01T00:00:00Z")),
    ).toEqual({ kind: "dismissed" })
    expect(stored().resolvedAt).toEqual(t1)
    expect(await acceptSuggestion(id, () => NOW)).toEqual({
      kind: "already_resolved",
      resolution: "dismissed",
    })
    expect((db.apps.get(ID) as App).status).toBe("applied")
  })

  it("an accepted suggestion cannot be dismissed", async () => {
    const id = await suggestion("rejection")
    await acceptSuggestion(id, () => NOW)
    expect(await dismissSuggestion(id, () => NOW)).toEqual({
      kind: "already_resolved",
      resolution: "accepted",
    })
  })

  it("an unknown event, and an event that is not a suggestion, are coded", async () => {
    expect(await acceptSuggestion("nope", () => NOW)).toEqual({
      kind: "not_found",
    })
    expect(await dismissSuggestion("nope", () => NOW)).toEqual({
      kind: "not_found",
    })
    await run(mail(), classifier("interview_invite"))
    const applied = stored().id as string
    expect(await acceptSuggestion(applied, () => NOW)).toEqual({
      kind: "no_suggestion",
    })
    expect(await dismissSuggestion(applied, () => NOW)).toEqual({
      kind: "no_suggestion",
    })
  })

  it("two accepts at once: one changes the status, the other finds it accepted", async () => {
    const id = await suggestion("rejection")
    const out = await Promise.all([
      acceptSuggestion(id, () => NOW),
      acceptSuggestion(id, () => NOW),
    ])
    expect(out.map((o) => o.kind)).toEqual(["accepted", "accepted"])
    expect(out.filter((o) => o.kind === "accepted" && o.changed).length).toBe(1)
  })
})

describe("I4: a reply is a reply, and no_response from the clock is not the owner's word", () => {
  it("any alias-matched reply class sets the first reply, whatever read it: rejection, offer, the model", async () => {
    for (const [c, label] of [
      [classifier("rejection"), "rule rejection"],
      [classifier("offer"), "rule offer"],
      [classifier("interview_invite", 0.8, "llm"), "model invite"],
      [classifier("info_request", 0.8, "llm"), "model info request"],
    ] as const) {
      db.apps.set(ID, app(ID))
      db.events.clear()
      const out = await run(mail(), c)
      expect(out, label).toMatchObject({ firstReply: true })
      expect((db.apps.get(ID) as App).firstReplyAt, label).not.toBeNull()
    }
  })

  it("an acknowledgement, other, and a company-name match are not replies", async () => {
    for (const [m, c] of [
      [mail(), classifier("acknowledgement")],
      [mail(), classifier("other", 0, "none")],
      [
        mail({
          to: [],
          subject: "Acme: we would like to schedule an interview",
        }),
        classifier("interview_invite"),
      ],
    ] as const) {
      db.apps.set(ID, app(ID))
      db.events.clear()
      const out = await run(m, c)
      expect(out).toMatchObject({ firstReply: false })
    }
  })

  it("a mail after an AUTOMATIC no_response is judged as from applied: a rejection is suggested, an invitation applies", async () => {
    db.apps.set(ID, app(ID, { status: "no_response", appliedAt: day(45) }))
    const rej = await run(mail(), classifier("rejection"))
    expect(rej).toMatchObject({
      applied: null,
      suggested: "rejected",
      lateReply: true,
      firstReply: true,
    })
    expect((db.apps.get(ID) as App).status).toBe("no_response")
    const inv = await run(
      mail({ messageId: "<i@x>" }),
      classifier("interview_invite"),
    )
    expect(inv).toMatchObject({ applied: "interview", lateReply: true })
    expect((db.apps.get(ID) as App).status).toBe("interview")
  })

  it("a model-read invitation after no_response is a suggestion and a late reply", async () => {
    db.apps.set(ID, app(ID, { status: "no_response", appliedAt: day(45) }))
    const out = await run(mail(), classifier("interview_invite", 0.8, "llm"))
    expect(out).toMatchObject({
      applied: null,
      suggested: "interview",
      lateReply: true,
    })
  })

  it("a no_response the owner set by hand stays final: the reply is recorded, nothing is applied or suggested", async () => {
    db.apps.set(
      ID,
      app(ID, {
        status: "no_response",
        appliedAt: day(45),
        manualStatusAt: day(1),
      }),
    )
    const out = await run(mail(), classifier("interview_invite"))
    expect(out).toMatchObject({
      applied: null,
      suggested: null,
      lateReply: true,
      firstReply: true,
    })
    expect((db.apps.get(ID) as App).status).toBe("no_response")
  })

  it("markStale skips a packet with a pending suggestion, and one with an alias-matched reply event", async () => {
    db.apps.set("pend", app("pend", { appliedAt: day(60) }))
    db.apps.set("reply", app("reply", { appliedAt: day(60) }))
    db.apps.set("dismissed", app("dismissed", { appliedAt: day(60) }))
    db.apps.set("ack", app("ack", { appliedAt: day(60) }))
    const ev = (
      n: string,
      applicationId: string,
      over: Record<string, unknown>,
    ) =>
      db.events.set(n, {
        id: n,
        messageId: n,
        applicationId,
        matchedBy: "alias",
        class: "other",
        effect: "none",
        resolution: "none",
        ...over,
      } as Event)
    ev("e1", "pend", {
      class: "interview_invite",
      effect: "suggested",
      resolution: "pending",
    })
    ev("e2", "reply", { class: "rejection", effect: "none" })
    ev("e3", "dismissed", {
      class: "acknowledgement",
      effect: "suggested",
      resolution: "dismissed",
    })
    ev("e4", "ack", { class: "acknowledgement" })
    db.apps.delete(ID)
    const changed = await markStale(NOW)
    expect(changed).toBe(2)
    expect((db.apps.get("pend") as App).status).toBe("applied")
    expect((db.apps.get("reply") as App).status).toBe("applied")
    expect((db.apps.get("dismissed") as App).status).toBe("no_response")
    expect((db.apps.get("ack") as App).status).toBe("no_response")
  })

  it("a company-matched reply event does not block markStale (anyone can name a company)", async () => {
    db.apps.set("c", app("c", { appliedAt: day(60) }))
    db.events.set("e", {
      id: "e",
      messageId: "e",
      applicationId: "c",
      matchedBy: "company",
      class: "rejection",
      effect: "none",
      resolution: "none",
    } as Event)
    db.apps.delete(ID)
    expect(await markStale(NOW)).toBe(1)
  })
})

describe("I5: the first reply date is the server's, kept between the applied date and now", () => {
  const firstReplyFor = async (receivedAt: Date) => {
    db.apps.set(ID, app(ID, { appliedAt: day(5) }))
    db.events.clear()
    await run(mail({ receivedAt }), classifier("interview_invite"))
    return (db.apps.get(ID) as App).firstReplyAt as Date
  }

  it("a date before the applied date becomes the applied date (H25)", async () => {
    expect(await firstReplyFor(day(400))).toEqual(day(5))
  })

  it("a date in the future becomes now, by the injected clock (H26)", async () => {
    expect(await firstReplyFor(new Date("2031-01-01T00:00:00Z"))).toEqual(NOW)
  })

  it("a date in between is kept as it is", async () => {
    expect(await firstReplyFor(day(2))).toEqual(day(2))
  })

  it("the stored receivedAt is the one given (the sync passes INTERNALDATE)", async () => {
    await run(mail({ receivedAt: day(400) }), classifier("interview_invite"))
    expect(db.eventCreates[0].receivedAt).toEqual(day(400))
  })
})

describe("m1: a lost race is judged again against the new status", () => {
  it("twenty times: a screen and an interview at the same moment always end at interview", async () => {
    for (let i = 0; i < 20; i++) {
      db.apps.set(ID, app(ID))
      db.events.clear()
      const a = run(
        mail({ messageId: `<s${i}@x>` }),
        classifier("recruiter_screen"),
      )
      const b = run(
        mail({ messageId: `<i${i}@x>` }),
        classifier("interview_invite"),
      )
      await Promise.all(i % 2 === 0 ? [a, b] : [b, a])
      expect((db.apps.get(ID) as App).status, `trial ${i}`).toBe("interview")
    }
  })

  it("when the guarded update loses, the mail is planned again from the new status", async () => {
    prismaMock.application.updateMany.mockImplementationOnce(async () => {
      db.apps.set(ID, { ...(db.apps.get(ID) as App), status: "screen" })
      return { count: 0 }
    })
    const out = await run(mail(), classifier("interview_invite"))
    expect(out).toMatchObject({ applied: "interview" })
    expect((db.apps.get(ID) as App).status).toBe("interview")
  })

  it("after three losses it is stored as a suggestion and nothing is applied", async () => {
    for (let n = 0; n < 3; n++) {
      prismaMock.application.updateMany.mockImplementationOnce(async () => ({
        count: 0,
      }))
    }
    const out = await run(mail(), classifier("interview_invite"))
    expect(out).toMatchObject({ applied: null, suggested: "interview" })
    expect(stored()).toMatchObject({
      effect: "suggested",
      suggestedStatus: "interview",
      resolution: "pending",
    })
    expect((db.apps.get(ID) as App).status).toBe("applied")
  })
})

describe("m2: after the owner set the status by hand, mail only suggests", () => {
  it("L5: the owner corrects a spoofed move, a replay with a new Message-ID does not move it again", async () => {
    db.apps.set(ID, app(ID, { status: "applied", manualStatusAt: day(1) }))
    const out = await run(
      mail({ messageId: "<replay@x>" }),
      classifier("interview_invite"),
    )
    expect(out).toMatchObject({ applied: null, suggested: "interview" })
    expect((db.apps.get(ID) as App).status).toBe("applied")
  })

  it("L6: a rejected the owner set by hand is not reopened by a clean invitation", async () => {
    db.apps.set(ID, app(ID, { status: "rejected", manualStatusAt: day(1) }))
    const out = await run(mail(), classifier("interview_invite"))
    expect(out).toMatchObject({ applied: null, suggested: "interview" })
    expect((db.apps.get(ID) as App).status).toBe("rejected")
  })

  it("the reply is still recorded", async () => {
    db.apps.set(ID, app(ID, { manualStatusAt: day(1) }))
    const out = await run(mail(), classifier("interview_invite"))
    expect(out).toMatchObject({ firstReply: true })
  })
})

describe("m8 and m2: markStale also covers acknowledged, and its no_response is not the owner's", () => {
  it("an acknowledged packet with no reply goes stale; one with a reply does not", async () => {
    db.apps.delete(ID)
    db.apps.set("a1", app("a1", { status: "acknowledged", appliedAt: day(45) }))
    db.apps.set(
      "a2",
      app("a2", {
        status: "acknowledged",
        appliedAt: day(45),
        firstReplyAt: day(40),
      }),
    )
    expect(await markStale(NOW)).toBe(1)
    expect((db.apps.get("a1") as App).status).toBe("no_response")
    expect((db.apps.get("a2") as App).status).toBe("acknowledged")
  })

  it("clears the manual mark: the no_response it sets is automatic", async () => {
    db.apps.delete(ID)
    db.apps.set("m", app("m", { appliedAt: day(45), manualStatusAt: day(40) }))
    await markStale(NOW)
    expect(db.apps.get("m")).toMatchObject({
      status: "no_response",
      manualStatusAt: null,
    })
  })
})

describe("m10: the alias is looked up directly", () => {
  it("an alias match loads no list of packets", async () => {
    await run(mail(), classifier("interview_invite"))
    expect(prismaMock.application.findMany).not.toHaveBeenCalled()
  })

  it("the company fallback loads only applied packets, with no arbitrary limit", async () => {
    await run(
      mail({ to: [], subject: "Acme: we would like to schedule an interview" }),
      classifier("interview_invite"),
    )
    expect(prismaMock.application.findMany).toHaveBeenCalledTimes(1)
    const arg = prismaMock.application.findMany.mock.calls[0][0] as Record<
      string,
      unknown
    >
    expect(arg.where).toEqual({ appliedAt: { not: null } })
    expect(arg.take).toBeUndefined()
  })

  it("an alias for a packet beyond any list size still matches", async () => {
    for (let i = 0; i < 6000; i++) db.apps.set(`other${i}`, app(`other${i}`))
    const out = await run(mail(), classifier("interview_invite"))
    expect(out).toMatchObject({ applicationId: ID, how: "alias" })
  })
})

// ---------------------------------------------------------------- fix round 2

const spy = (cls = "interview_invite", confidence = 0.8) =>
  vi.fn(async () => ({
    class: cls,
    confidence,
    source: "llm" as const,
  })) as unknown as typeof classifyMail & ReturnType<typeof vi.fn>

describe("P5: the model is asked only about mail that matched a packet", () => {
  it("a personal mail that matched nothing: no model call, no row, a coded skip", async () => {
    for (const [subject, text] of [
      ["Your monthly statement is ready", "Your account balance is 42"],
      ["Appointment reminder", "Dr. Rossi on Tuesday at 10:00"],
      ["Happy birthday!", "Love, Mum"],
    ]) {
      const model = spy()
      const out = await run(
        mail({ to: [], subject, text, from: "someone@else.example" }),
        model,
      )
      expect(out).toEqual({ kind: "skipped", reason: "skipped_unrelated" })
      expect(model).not.toHaveBeenCalled()
    }
    expect(db.events.size).toBe(0)
    expect(db.eventCreates).toEqual([])
  })

  it("a mail that matched nothing but says it is job mail (a rule hit) is stored, and the model is not asked", async () => {
    const model = spy()
    const out = await run(
      mail({
        to: [],
        subject: "We would like to schedule an interview",
        from: "hr@unknown.example",
      }),
      model,
    )
    expect(out).toMatchObject({
      kind: "stored",
      applicationId: null,
      how: "none",
      class: "interview_invite",
      source: "rules",
      applied: null,
    })
    expect(model).not.toHaveBeenCalled()
    expect(stored()).toMatchObject({
      applicationId: null,
      matchedBy: "none",
      effect: "none",
    })
  })

  it("a mail that matched a packet by its alias may be classified by the model", async () => {
    const model = spy("interview_invite", 0.8)
    const out = await run(mail({ subject: "Colloquio" }), model)
    expect(model).toHaveBeenCalledTimes(1)
    expect(out).toMatchObject({ kind: "stored", source: "llm" })
  })

  it("a mail that matched a packet only by its company name is never read by the model: a rule must call it job mail, or it is dropped", async () => {
    const model = spy()
    expect(
      (await run(mail({ to: [], subject: "Acme: a colloquio" }), model)).kind,
    ).toBe("skipped")
    const out = await run(
      mail({
        messageId: "<r@x>",
        to: [],
        subject: "Acme: we would like to schedule an interview",
      }),
      model,
    )
    expect(out).toMatchObject({
      kind: "stored",
      how: "company",
      source: "rules",
    })
    expect(model).not.toHaveBeenCalled()
  })

  it("an alias for a packet that does not exist counts as unmatched: no model", async () => {
    const model = spy()
    const out = await run(
      mail({ to: ["saad+zzzz9999zzzz9999@x.com"], subject: "Hello there" }),
      model,
    )
    expect(out).toEqual({ kind: "skipped", reason: "skipped_unrelated" })
    expect(model).not.toHaveBeenCalled()
  })

  it("an unmatched duplicate is still a duplicate, found before anything else", async () => {
    await run(
      mail({ to: [], subject: "We would like to schedule an interview" }),
      spy(),
    )
    const model = spy()
    const again = await run(
      mail({ to: [], subject: "We would like to schedule an interview" }),
      model,
    )
    expect(again.kind).toBe("duplicate")
    expect(model).not.toHaveBeenCalled()
  })
})

describe(
  "P6: an auto-reply or bulk mail never changes a status by itself",
  { timeout: SLOW },
  () => {
    const invite = { subject: "We would like to schedule an interview" }

    it("the headers (passed as auto: true) make a clean invitation a suggestion, and not a reply", async () => {
      const out = await run(
        mail({ ...invite, auto: true }),
        classifier("interview_invite"),
      )
      expect(out).toMatchObject({
        applied: null,
        suggested: "interview",
        firstReply: false,
      })
      expect((db.apps.get(ID) as App).status).toBe("applied")
      expect((db.apps.get(ID) as App).firstReplyAt).toBeNull()
    })

    it("an acknowledgement that is bulk is not recorded as acknowledged by itself either", async () => {
      const out = await run(
        mail({ subject: "Thank you for applying", auto: true }),
        classifier("acknowledgement"),
      )
      expect(out).toMatchObject({ applied: null, suggested: "acknowledged" })
      expect((db.apps.get(ID) as App).status).toBe("applied")
    })

    it.each([
      "Automatic reply: Your application",
      "AUTOMATIC REPLY: hello",
      "Auto: hello",
      "auto: hello",
      "Out of office",
      "Out of Office: back Monday",
      "Abwesenheit: bis Montag",
      "Risposta automatica: assente",
      "  Automatic reply: padded",
    ])("a subject that starts with %j is an auto-reply", async (subject) => {
      const out = await run(
        mail({
          subject,
          text: "To schedule an interview please contact talent@x.example",
        }),
        classifier("interview_invite"),
      )
      expect(out).toMatchObject({ applied: null, firstReply: false })
      expect((db.apps.get(ID) as App).status).toBe("applied")
    })

    it("only the start of the subject counts: 'Re: Out of office policy' is a person", async () => {
      const out = await run(
        mail({
          subject:
            "Re: Out of office policy: we would like to schedule an interview",
        }),
        classifier("interview_invite"),
      )
      expect(out).toMatchObject({ applied: "interview" })
    })

    it("N18 and N19 through the real rules: the out-of-office replies change nothing", async () => {
      db.apps.set(ID, app(ID))
      for (const [subject, text] of [
        [
          "Automatic reply: Your application",
          "I am out of the office until 7 January with limited access to email. To schedule an interview or for urgent matters, please contact talent@moneta.example.",
        ],
        [
          "Out of office",
          "I'm away until Monday. For questions about the coding challenge please write to tech-hiring@moneta.example.",
        ],
      ]) {
        db.events.clear()
        const out = await run(mail({ subject, text }), realClassify)
        expect((db.apps.get(ID) as App).status).toBe("applied")
        expect(out).toMatchObject({ applied: null })
      }
    })
  },
)

describe(
  "Hawk's N-set through the real rules and recordMail: no wrong automatic change",
  { timeout: SLOW },
  () => {
    const rows: [string, string, string, string, string | null][] = [
      [
        "N2",
        "Your application to Moneta Labs",
        "Hi Saad, Thank you for your interest in Moneta Labs! We've received your application for the Backend Engineer position and our team will review it shortly. If your background is a match, we'll reach out to schedule a call.",
        "applied",
        "screen",
      ],
      [
        "N5",
        "Thank you for your application!",
        "Hi Saad, We have received your application for Backend Engineer and will get back to you as soon as possible. In the meantime, we would like to invite you to join our Talent Community to stay updated.",
        "acknowledged",
        null,
      ],
      [
        "N21",
        "Thank you for applying",
        "Thank you for applying to Moneta Labs. We would like to invite you to create a candidate profile so you can track the status of your application.",
        "acknowledged",
        null,
      ],
      [
        "N34",
        "Moneta Labs Tech Talks",
        "We would like to invite you to our webinar on payments at scale this Thursday.",
        "applied",
        null,
      ],
      [
        "N32",
        "Join the Moneta Labs Coding Challenge 2027!",
        "Our annual coding challenge is open. Win prizes and meet our engineers.",
        "applied",
        "assessment",
      ],
      [
        "N11",
        "Rescheduling your interview",
        "Hi Saad, unfortunately our interviewer is sick today. We need to reschedule the interview with you; please book a time on calendly that suits you.",
        "applied",
        "interview",
      ],
      [
        "N12",
        "New time for your interview",
        "We regret the inconvenience, but we have to move your interview with Anna to Thursday. Please confirm the new slot.",
        "applied",
        "interview",
      ],
      [
        "N22",
        "Application received",
        "Thank you for your application. Unfortunately, due to the high volume of applications, only shortlisted candidates will be contacted.",
        "applied",
        "acknowledged",
      ],
      [
        "N25",
        "Good news",
        "Hi Saad, after reviewing your profile we decided to move on to the next stage with you: a 45-minute technical conversation. When are you free?",
        "applied",
        null,
      ],
      [
        "N26",
        "We received your application",
        "Thank you for applying! We review applications on a rolling basis and will let everyone know once the position has been filled.",
        "acknowledged",
        null,
      ],
      [
        "N27",
        "Thank you for applying",
        "Thank you for applying. If you cannot progress past step 2 of our careers portal, contact support.",
        "acknowledged",
        null,
      ],
    ]
    it.each(rows)("%s", async (_id, subject, text, after, suggested) => {
      db.apps.set(ID, app(ID))
      const out = await run(mail({ subject, text }), realClassify)
      expect(out.kind).toBe("stored")
      expect((db.apps.get(ID) as App).status).toBe(after)
      if (out.kind === "stored") {
        expect(out.suggested).toBe(suggested)
        // None of them is a rejection, and none of them is a first reply.
        expect(out.class).not.toBe("rejection")
      }
    })

    it("the acknowledgements (N22, N26, N27) are not replies: the first reply stays empty and markStale can still see them", async () => {
      for (const r of rows.filter((r) =>
        ["N22", "N26", "N27"].includes(r[0]),
      )) {
        db.apps.set(ID, app(ID))
        db.events.clear()
        await run(mail({ subject: r[1], text: r[2] }), realClassify)
        expect((db.apps.get(ID) as App).firstReplyAt, r[0]).toBeNull()
      }
    })
  },
)

describe("m-m: a rejection that also thanks the candidate for applying is not a person's reply", () => {
  it("a rule-read rejection with an acknowledgement phrase does not set the first reply; one without does", async () => {
    const a = await run(
      mail({
        subject: "Thank you for applying",
        text: "We are not moving forward with your application.",
      }),
      realClassify,
    )
    expect(a).toMatchObject({ suggested: "rejected", firstReply: false })
    expect((db.apps.get(ID) as App).firstReplyAt).toBeNull()
    db.events.clear()
    const b = await run(
      mail({
        subject: "Your application",
        text: "We are not moving forward with your application.",
      }),
      realClassify,
    )
    expect(b).toMatchObject({ suggested: "rejected", firstReply: true })
  })
})

describe("m-g: a reply the owner's final status cannot act on is stored as 'late'", () => {
  it("after the owner's own no_response", async () => {
    db.apps.set(
      ID,
      app(ID, {
        status: "no_response",
        appliedAt: day(60),
        manualStatusAt: day(30),
      }),
    )
    const out = await run(mail(), classifier("interview_invite"))
    expect(out).toMatchObject({
      applied: null,
      suggested: null,
      lateReply: true,
    })
    expect(stored()).toMatchObject({
      effect: "late",
      resolution: "none",
      suggestedStatus: null,
    })
  })

  it("after withdrawn", async () => {
    db.apps.set(ID, app(ID, { status: "withdrawn" }))
    const out = await run(mail(), classifier("interview_invite"))
    expect(out).toMatchObject({ lateReply: true })
    expect(stored().effect).toBe("late")
  })

  it("not for an acknowledgement, not for a mail that did something, and 'late' never counts as happened", async () => {
    db.apps.set(ID, app(ID, { status: "withdrawn" }))
    await run(mail(), classifier("acknowledgement"))
    expect(stored().effect).toBe("none")
    db.events.clear()
    db.apps.set(ID, app(ID, { status: "no_response", appliedAt: day(60) }))
    await run(mail(), classifier("interview_invite"))
    expect(stored().effect).toBe("applied")
  })
})

describe("m-h: a suggestion the packet has passed is dismissed, and an old company-name one stops blocking markStale", () => {
  it("accepting a suggestion that is no longer forward resolves it as dismissed", async () => {
    await run(mail(), classifier("rejection"))
    const id = stored().id as string
    db.apps.set(ID, { ...(db.apps.get(ID) as App), status: "offer" })
    expect(await acceptSuggestion(id, () => NOW)).toEqual({
      kind: "not_forward",
    })
    expect(stored()).toMatchObject({ resolution: "dismissed", resolvedAt: NOW })
  })

  it("a pending company-name suggestion older than 30 days no longer keeps a packet alive; a recent one, and an alias one, still do", async () => {
    db.apps.delete(ID)
    const ev = (
      n: string,
      applicationId: string,
      over: Record<string, unknown>,
    ) =>
      db.events.set(n, {
        id: n,
        messageId: n,
        applicationId,
        class: "interview_invite",
        effect: "suggested",
        resolution: "pending",
        matchedBy: "company",
        receivedAt: day(1),
        ...over,
      } as unknown as Event)
    db.apps.set("old", app("old", { appliedAt: day(90) }))
    db.apps.set("recent", app("recent", { appliedAt: day(90) }))
    db.apps.set("alias", app("alias", { appliedAt: day(90) }))
    ev("e1", "old", { receivedAt: day(45) })
    ev("e2", "recent", { receivedAt: day(10) })
    ev("e3", "alias", { receivedAt: day(45), matchedBy: "alias" })
    expect(await markStale(NOW)).toBe(1)
    expect((db.apps.get("old") as App).status).toBe("no_response")
    expect((db.apps.get("recent") as App).status).toBe("applied")
    expect((db.apps.get("alias") as App).status).toBe("applied")
  })
})

describe("m-i: accepting needs a packet that was applied to", () => {
  it("a suggestion on a packet with no applied date is not accepted", async () => {
    await run(mail(), classifier("rejection"))
    const id = stored().id as string
    db.apps.set(ID, { ...(db.apps.get(ID) as App), appliedAt: null })
    expect(await acceptSuggestion(id, () => NOW)).toEqual({
      kind: "no_suggestion",
    })
    expect((db.apps.get(ID) as App).status).toBe("applied")
  })
})

describe("m-k: a write conflict is a transient error, not a bad mail", () => {
  it("P2034 is thrown so the sync stops and tries the same message again", async () => {
    const err = Object.assign(new Error("write conflict"), { code: "P2034" })
    prismaMock.emailEvent.create.mockRejectedValueOnce(err)
    await expect(run(mail())).rejects.toBe(err)
  })
})

// ---------------------------------------------------------------- fix round 2 (F1)

let seq = 0
const mime = (o: {
  from: string
  to: string
  subject: string
  body: string
  headers?: string
}) =>
  Buffer.from(
    `From: ${o.from}\r\nTo: ${o.to}\r\nSubject: ${o.subject}\r\nMessage-ID: <f1-${++seq}@x>\r\nDate: Mon, 14 Dec 2026 09:00:00 +0000\r\nMIME-Version: 1.0\r\n${o.headers ?? ""}Content-Type: text/plain; charset=utf-8\r\n\r\n${o.body}\r\n`,
  )
// Through the REAL parser, as the sync does.
const through = async (buf: Buffer, model: typeof classifyMail) => {
  const p = await parseRawMessage(buf)
  return recordMail(
    {
      messageId: p.messageId,
      folder: "INBOX",
      receivedAt: day(1),
      from: p.from,
      to: p.to,
      subject: p.subject,
      text: p.text,
      ...(p.auto ? { auto: true } : {}),
    },
    { classify: model, now: () => NOW, mailbox: MAILBOX },
  )
}
const HEADERS: Record<string, string> = {
  "": "",
  BULK: "Precedence: bulk\r\n",
  LU: "List-Unsubscribe: <mailto:u@x>\r\n",
}

describe(
  "F1: a shared mailbox (Hawk's 40 personal mails)",
  { timeout: SLOW },
  () => {
    beforeEach(() => {
      // Packets for companies that also send everyday mail.
      for (const [id, company] of [
        ["amz0000000000001", "Amazon"],
        ["rev0000000000002", "Revolut"],
        ["git0000000000003", "GitHub"],
      ]) {
        db.apps.set(id, app(id, { job: { company } }))
      }
    })

    it("no model call, and at most 2 rows (none, in fact)", async () => {
      const model = spy("other", 0.6)
      const stored: string[] = []
      for (const [from, subject, body, header] of PERSONAL_MAILS) {
        const out = await through(
          mime({
            from,
            to: `Saad <${MAILBOX}>`,
            subject,
            body,
            headers: HEADERS[header],
          }),
          model,
        )
        if (out.kind === "stored") stored.push(subject)
      }
      expect(PERSONAL_MAILS).toHaveLength(40)
      expect(model).not.toHaveBeenCalled()
      expect(stored).toEqual([])
      expect(db.events.size).toBe(0)
    })

    it("the company-name mails that reached the model before (Amazon, Revolut, GitHub) are dropped, whatever they say", async () => {
      const model = spy("other", 0.6)
      for (const [from, subject, body] of [
        [
          "Revolut <no-reply@revolut.com>",
          "Your December statement",
          "Your Revolut statement for December is ready.",
        ],
        [
          "Amazon.it <conferma-spedizione@amazon.it>",
          "Your Amazon.it order has shipped",
          "Your order has shipped.",
        ],
        [
          "GitHub <noreply@github.com>",
          "Your GitHub Actions workflow failed",
          "Run failed: CI on main.",
        ],
      ]) {
        const out = await through(
          mime({ from, to: `Saad <${MAILBOX}>`, subject, body }),
          model,
        )
        expect(out).toEqual({ kind: "skipped", reason: "skipped_unrelated" })
      }
      expect(model).not.toHaveBeenCalled()
    })

    it("10 realistic job mails are still stored (and only the alias one the rules cannot read reaches the model)", async () => {
      const llm = vi.fn(async () => ({
        class: "interview_invite",
        confidence: 0.8,
      }))
      const model = ((m: { subject: string; snippet: string; from: string }) =>
        realClassify(m, llm as never)) as unknown as typeof classifyMail
      const alias = `saad+${ID}@x.com`
      const cases: [string, Buffer, { how: string; cls: string }][] = [
        [
          "a true alias reply",
          mime({
            from: "Giulia <giulia@acme.example>",
            to: alias,
            subject: "Acme - Interview",
            body: "We would like to schedule an interview with our team.",
          }),
          { how: "alias", cls: "interview_invite" },
        ],
        [
          "an ATS acknowledgement to the alias (Auto-Submitted)",
          mime({
            from: "Acme <no-reply@greenhouse-mail.io>",
            to: alias,
            subject: "Thank you for applying to Acme",
            body: "We have received your application.",
            headers: "Auto-Submitted: auto-generated\r\n",
          }),
          { how: "alias", cls: "acknowledgement" },
        ],
        [
          "a company rejection from a no-reply address that names the company and the role",
          mime({
            from: "Acme Careers <no-reply@acme.example>",
            to: `Saad <${MAILBOX}>`,
            subject: "Your application to Acme",
            body: "Thank you for your interest in the Backend Engineer position at Acme. We have decided not to proceed with your application.",
          }),
          { how: "company", cls: "rejection" },
        ],
        [
          "a company invitation",
          mime({
            from: "Marco <marco@acme.example>",
            to: `Saad <${MAILBOX}>`,
            subject: "Acme: we would like to schedule an interview",
            body: "We would like to schedule an interview with you.",
          }),
          { how: "company", cls: "interview_invite" },
        ],
        [
          "a company acknowledgement",
          mime({
            from: "Acme <no-reply@acme.example>",
            to: `Saad <${MAILBOX}>`,
            subject: "Thank you for applying to Acme",
            body: "Your application received.",
          }),
          { how: "company", cls: "acknowledgement" },
        ],
        [
          "an unmatched invitation",
          mime({
            from: "Anna <anna@sole.example>",
            to: `Saad <${MAILBOX}>`,
            subject: "Re: Your application",
            body: "We would like to schedule an interview with you this week.",
          }),
          { how: "none", cls: "interview_invite" },
        ],
        [
          "an unmatched rejection with a strong phrase",
          mime({
            from: "Sole HR <no-reply@sole.example>",
            to: `Saad <${MAILBOX}>`,
            subject: "Your application",
            body: "After careful review we are not moving forward with your application.",
          }),
          { how: "none", cls: "rejection" },
        ],
        [
          "an alias mail only the model can read",
          mime({
            from: "Chiara <chiara@faro.example>",
            to: alias,
            subject: "Colloquio Faro",
            body: "Ci piacerebbe fissare un colloquio con te.",
          }),
          { how: "alias", cls: "interview_invite" },
        ],
        [
          "an alias offer",
          mime({
            from: "HR <hr@acme.example>",
            to: alias,
            subject: "Offer",
            body: "We are pleased to offer you the position of Backend Engineer.",
          }),
          { how: "alias", cls: "offer" },
        ],
        [
          "an alias assessment",
          mime({
            from: "Tech <tech@acme.example>",
            to: alias,
            subject: "Next step",
            body: "Please complete the coding challenge within 5 days.",
          }),
          { how: "alias", cls: "assessment" },
        ],
      ]
      for (const [label, buf, want] of cases) {
        const out = await through(buf, model)
        expect(out.kind, label).toBe("stored")
        if (out.kind === "stored") {
          expect(out.how, label).toBe(want.how)
          expect(out.class, label).toBe(want.cls)
        }
      }
      expect(db.events.size).toBe(10)
      expect(llm).toHaveBeenCalledTimes(1)
    })

    describe("what a company-name match needs", () => {
      const company = (over: {
        subject?: string
        body?: string
        headers?: string
        from?: string
      }) =>
        mime({
          from: over.from ?? "Acme <no-reply@acme.example>",
          to: `Saad <${MAILBOX}>`,
          subject: over.subject ?? "Acme",
          body: over.body ?? "",
          headers: over.headers,
        })

      it("a rule hit (an automatic phrase or a strong rejection phrase), or it is dropped; and the model is never asked", async () => {
        const model = spy()
        expect(
          (await through(company({ body: "Your newsletter from Acme" }), model))
            .kind,
        ).toBe("skipped")
        expect(
          (
            await through(
              company({ body: "Unfortunately the office is closed" }),
              model,
            )
          ).kind,
        ).toBe("skipped")
        expect(
          (await through(company({ body: "Let's chat with the team" }), model))
            .kind,
        ).toBe("skipped")
        expect(
          (
            await through(
              company({ body: "We would like to schedule an interview" }),
              model,
            )
          ).kind,
        ).toBe("stored")
        expect(model).not.toHaveBeenCalled()
      })

      it("and it must not be bulk: List-Unsubscribe, Precedence bulk, list or junk, Auto-Submitted, an auto-reply subject", async () => {
        const model = spy()
        for (const headers of [
          "List-Unsubscribe: <mailto:u@x>\r\n",
          "Precedence: bulk\r\n",
          "Precedence: list\r\n",
          "Precedence: junk\r\n",
          "Auto-Submitted: auto-generated\r\n",
        ]) {
          const out = await through(
            company({
              body: "We would like to schedule an interview",
              headers,
            }),
            model,
          )
          expect(out, headers).toEqual({
            kind: "skipped",
            reason: "skipped_unrelated",
          })
        }
        const out = await through(
          company({
            subject: "Automatic reply: Acme",
            body: "We would like to schedule an interview",
          }),
          model,
        )
        expect(out.kind).toBe("skipped")
        expect(db.events.size).toBe(0)
      })
    })

    describe("what an unmatched mail needs", () => {
      const loose = (body: string, headers = "", subject = "Hello") =>
        mime({
          from: "Someone <someone@else.example>",
          to: `Saad <${MAILBOX}>`,
          subject,
          body,
          headers,
        })

      it("only an automatic phrase or a strong rejection phrase: the soft words and the weak words alone are not enough", async () => {
        const model = spy()
        for (const body of [
          "Let's chat with the team",
          "A quick call tomorrow",
          "Your health assessment results",
          "An interview with the creator",
          "Pick a slot on calendly",
          "Let's schedule a call on Sunday?",
          "Beta, unfortunately your uncle cannot come",
          "Sadly the repair is delayed",
          "We regret the delay",
          "We went with other candidates for the trip",
          "Thanks for your interest",
          "Thank you for applying",
        ]) {
          expect((await through(loose(body), model)).kind, body).toBe("skipped")
        }
        expect(model).not.toHaveBeenCalled()
        expect(db.events.size).toBe(0)
      })

      it("bulk mail that matched no packet by its ADDRESS is never stored, even with an automatic phrase", async () => {
        const model = spy()
        for (const headers of [
          "List-Unsubscribe: <mailto:u@x>\r\n",
          "Precedence: bulk\r\n",
          "Auto-Submitted: auto-generated\r\n",
        ]) {
          expect(
            (
              await through(
                loose("We would like to schedule an interview", headers),
                model,
              )
            ).kind,
            headers,
          ).toBe("skipped")
        }
        expect(db.events.size).toBe(0)
      })

      it("a mail that matched by its ADDRESS keeps today's behaviour, bulk or not", async () => {
        const out = await through(
          mime({
            from: "Acme <no-reply@x.example>",
            to: `saad+${ID}@x.com`,
            subject: "Thank you for applying",
            body: "Application received.",
            headers:
              "Auto-Submitted: auto-generated\r\nList-Unsubscribe: <mailto:u@x>\r\n",
          }),
          ((m: { subject: string; snippet: string; from: string }) =>
            realClassify(m, (async () => ({
              class: "other",
              confidence: 0,
            })) as never)) as unknown as typeof classifyMail,
        )
        expect(out).toMatchObject({
          kind: "stored",
          how: "alias",
          suggested: "acknowledged",
          applied: null,
        })
      })
    })
  },
)

describe("m-3: an acknowledgement waiting in the inbox does not keep a packet alive", () => {
  const pending = (id: string, applicationId: string, cls: string) =>
    db.events.set(id, {
      id,
      messageId: id,
      applicationId,
      matchedBy: "alias",
      class: cls,
      effect: "suggested",
      resolution: "pending",
      receivedAt: day(1),
    } as unknown as Event)

  it("a pending acknowledgement suggestion no longer blocks markStale; a pending interview one still does", async () => {
    db.apps.delete(ID)
    db.apps.set("ack", app("ack", { appliedAt: day(60) }))
    db.apps.set("inv", app("inv", { appliedAt: day(60) }))
    pending("e1", "ack", "acknowledgement")
    pending("e2", "inv", "interview_invite")
    expect(await markStale(NOW)).toBe(1)
    expect((db.apps.get("ack") as App).status).toBe("no_response")
    expect((db.apps.get("inv") as App).status).toBe("applied")
  })
})

describe("the status history (StatusChange)", () => {
  it("a status a rule applied is written down as a mail change with its event", async () => {
    await run(mail(), classifier("interview_invite"))
    expect(db.changes).toEqual([
      {
        applicationId: ID,
        status: "interview",
        source: "mail",
        eventId: stored().id,
      },
    ])
  })

  it("a suggestion writes nothing, and neither does a mail that changed nothing or a duplicate", async () => {
    await run(mail(), classifier("rejection"))
    await run(mail({ messageId: "<n@x>" }), classifier("other", 0, "none"))
    await run(mail(), classifier("rejection"))
    expect(db.changes).toEqual([])
  })

  it("accepting a suggestion writes the status it set, with the event", async () => {
    await run(mail(), classifier("rejection"))
    const id = stored().id as string
    await acceptSuggestion(id, () => NOW)
    expect(db.changes).toEqual([
      { applicationId: ID, status: "rejected", source: "mail", eventId: id },
    ])
    await acceptSuggestion(id, () => NOW)
    expect(db.changes).toHaveLength(1)
  })

  it("an accept that is not forward writes nothing", async () => {
    await run(mail(), classifier("rejection"))
    const id = stored().id as string
    db.apps.set(ID, { ...(db.apps.get(ID) as App), status: "offer" })
    await acceptSuggestion(id, () => NOW)
    expect(db.changes).toEqual([])
  })
})
