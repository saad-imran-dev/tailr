import { beforeEach, describe, expect, it, vi } from "vitest"

type App = {
  id: string
  status: string
  appliedAt: Date | null
  firstReplyAt: Date | null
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
    n: 0,
  }
  const match = (
    row: Record<string, unknown>,
    where: Record<string, unknown>,
  ): boolean =>
    Object.entries(where).every(([k, v]) => {
      const have = row[k]
      if (v !== null && typeof v === "object" && !(v instanceof Date)) {
        const o = v as { lt?: Date }
        if (o.lt !== undefined)
          return have instanceof Date && have.getTime() < o.lt.getTime()
      }
      if (v instanceof Date)
        return have instanceof Date && have.getTime() === v.getTime()
      return have === v
    })
  const prismaMock = {
    emailEvent: {
      findUnique: vi.fn(
        async ({ where }: { where: { messageId: string } }) =>
          db.events.get(where.messageId) ?? null,
      ),
      create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
        if (db.events.has(data.messageId as string)) {
          throw Object.assign(new Error("unique"), { code: "P2002" })
        }
        const row = { id: `ev${++db.n}`, ...data } as Event
        db.events.set(row.messageId, row)
        db.eventCreates.push(data)
        return row
      }),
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
  markStale,
  recordMail,
  snippetOf,
  sourceFromConfidence,
} from "../effects"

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
  db.n = 0
  db.apps.set(ID, app(ID))
})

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

  it("a screen and an assessment are replies and change the status; an information request changes nothing", async () => {
    for (const [cls, status, reply] of [
      ["recruiter_screen", "screen", true],
      ["assessment", "assessment", true],
      ["info_request", "applied", false],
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
  it("a rejection by alias and rule is stored, not applied, and does not count as the first reply", async () => {
    const out = await run(mail(), classifier("rejection"))
    expect(out).toMatchObject({
      kind: "stored",
      applied: null,
      suggested: "rejected",
      firstReply: false,
    })
    const a = db.apps.get(ID) as App
    expect(a.status).toBe("applied")
    expect(a.firstReplyAt).toBeNull()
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
    expect(out).toMatchObject({
      applied: null,
      suggested: "interview",
      firstReply: false,
    })
    expect((db.apps.get(ID) as App).status).toBe("applied")
  })

  it("a mail whose rule found a rejection phrase next to the class is a suggestion, and not a first reply", async () => {
    // "Your interview with Globex: unfortunately we will not be offering you the position"
    const out = await run(mail(), conflicted("interview_invite"))
    expect(out).toMatchObject({
      kind: "stored",
      applied: null,
      suggested: "interview",
      firstReply: false,
    })
    const a = db.apps.get(ID) as App
    expect(a.status).toBe("applied")
    expect(a.firstReplyAt).toBeNull()
    expect(db.events.get("<m1@mail.example>")).toMatchObject({
      applicationId: ID,
      class: "interview_invite",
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
      mail({ to: [], subject: "Acme: next steps" }),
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
      mail({ to: [], subject: "Acme: next steps" }),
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
      mail({ to: [], subject: "Acme is hiring" }),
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
      mail({ to: ["saad+zzzz9999zzzz9999@x.com"], subject: "Nothing" }),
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

  it("a late reply after no_response is recorded with the first reply, flagged, and the status stays", async () => {
    db.apps.set(ID, app(ID, { status: "no_response", appliedAt: day(60) }))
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

  it("a late acknowledgement after no_response is not a reply and not flagged", async () => {
    db.apps.set(ID, app(ID, { status: "no_response", appliedAt: day(60) }))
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
    const out = await run(mail(), classifier("interview_invite"))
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
      "folder",
      "fromAddr",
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
        subject: "../../etc/passwd; rm -rf /",
        to: ["saad+../../x@x.com"],
      }),
    )
    expect(out.kind).toBe("stored")
    expect(db.eventCreates[0].subject).toBe("../../etc/passwd; rm -rf /")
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

describe("snippetOf and sourceFromConfidence", () => {
  it("cuts after collapsing, so 300 real characters are kept", () => {
    expect(snippetOf(`${" ".repeat(1000)}${"ab ".repeat(300)}`).length).toBe(
      300,
    )
    expect(snippetOf("a\n\n b\t c")).toBe("a b c")
    expect(snippetOf(undefined as unknown as string)).toBe("")
  })

  it("tells where a stored confidence came from (rules 0.9, the model below, nothing 0)", () => {
    expect(sourceFromConfidence(0.9)).toBe("rules")
    expect(sourceFromConfidence(0.85)).toBe("llm")
    expect(sourceFromConfidence(0.5)).toBe("llm")
    expect(sourceFromConfidence(0)).toBe("none")
    expect(sourceFromConfidence(Number.NaN)).toBe("none")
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

  it("only touches packets that are still 'applied': a replied, withdrawn, final or never-applied one stays", async () => {
    for (const status of [
      "acknowledged",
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
describe("Hawk's crafted mails: no wrong automatic change", () => {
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
})
