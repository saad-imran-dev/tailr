import { afterEach, describe, expect, it, vi } from "vitest"

import {
  IMAP_LIMITS,
  MailError,
  htmlToText,
  imapSource,
  parseRawMessage,
} from "../imap"

// No network anywhere: the client is a fake that records every call.
const PASSWORD = "p4ss-SECRET-w0rd-xyz"
const USER = "saad.private@example.com"
const ENV = {
  IMAP_HOST: "imap.example.com",
  IMAP_PORT: "993",
  IMAP_USER: USER,
  IMAP_PASSWORD: PASSWORD,
  IMAP_FOLDERS: "INBOX,[Gmail]/Spam",
  APPLICATION_MAILBOX: "saad@example.com",
} as unknown as NodeJS.ProcessEnv

// Everything that writes to a mailbox, or reads in a way that marks it seen.
const MUTATORS = [
  "append",
  "copy",
  "messageCopy",
  "messageDelete",
  "messageFlagsAdd",
  "messageFlagsRemove",
  "messageFlagsSet",
  "messageMove",
  "mailboxCreate",
  "mailboxDelete",
  "mailboxRename",
  "mailboxSubscribe",
  "mailboxUnsubscribe",
  "setFlagColor",
  "store",
  "expunge",
  "idle",
  "subscribe",
]

type Raw = {
  uid: number
  size?: number
  source?: Buffer | undefined
  internalDate?: Date
}

function fakeClient(opts: {
  uidValidity?: bigint
  messages?: Raw[]
  connectError?: unknown
  lockError?: unknown
  hang?: "connect" | "search"
}) {
  const calls: { name: string; args: unknown[] }[] = []
  const rec = (name: string, args: unknown[]) => calls.push({ name, args })
  const messages = opts.messages ?? []
  const client: Record<string, unknown> = {
    mailbox: false,
    on: (...a: unknown[]) => rec("on", a),
    connect: async (...a: unknown[]) => {
      rec("connect", a)
      if (opts.hang === "connect") await new Promise(() => {})
      if (opts.connectError) throw opts.connectError
    },
    logout: async (...a: unknown[]) => rec("logout", a),
    close: (...a: unknown[]) => rec("close", a),
    getMailboxLock: async (...a: unknown[]) => {
      rec("getMailboxLock", a)
      if (opts.lockError) throw opts.lockError
      client.mailbox = { uidValidity: opts.uidValidity ?? 7n, exists: 1 }
      return { release: () => rec("release", []) }
    },
    search: async (...a: unknown[]) => {
      rec("search", a)
      if (opts.hang === "search") await new Promise(() => {})
      const q = a[0] as { uid?: string }
      const from = Number.parseInt(String(q.uid), 10)
      // "n:*" always returns at least the newest message, as a real server does.
      const hits = messages.filter((m) => m.uid >= from).map((m) => m.uid)
      return hits.length > 0 ? hits : messages.slice(-1).map((m) => m.uid)
    },
    fetchOne: async (...a: unknown[]) => {
      rec("fetchOne", a)
      const uid = Number.parseInt(String(a[0]), 10)
      return messages.find((m) => m.uid === uid) ?? false
    },
  }
  for (const m of MUTATORS) {
    client[m] = (...a: unknown[]) => {
      rec(m, a)
      throw new Error(`mutating call ${m}`)
    }
  }
  return { client, calls }
}

const mime = (over: { [k: string]: string } = {}, body = "Hello there") =>
  Buffer.from(
    [
      `From: ${over.from ?? "Recruiter <hr@acme.example>"}`,
      `To: ${over.to ?? "Saad <saad+abc123@example.com>"}`,
      ...(over.cc ? [`Cc: ${over.cc}`] : []),
      ...(over.deliveredTo ? [`Delivered-To: ${over.deliveredTo}`] : []),
      ...(over.xOriginalTo ? [`X-Original-To: ${over.xOriginalTo}`] : []),
      `Message-ID: ${over.messageId ?? "<m1@acme.example>"}`,
      `Subject: ${over.subject ?? "Interview"}`,
      "Date: Tue, 15 Dec 2026 09:00:00 +0000",
      "Content-Type: text/plain; charset=utf-8",
      "",
      body,
    ].join("\r\n"),
  )

const source = (
  f: ReturnType<typeof fakeClient>,
  env: NodeJS.ProcessEnv = ENV,
  limits: Partial<typeof IMAP_LIMITS> = {},
) =>
  imapSource(env, {
    createClient: ((o: unknown) => {
      created.push(o)
      return f.client
    }) as never,
    limits,
  })
let created: unknown[] = []
afterEach(() => {
  created = []
  vi.restoreAllMocks()
})

const names = (f: ReturnType<typeof fakeClient>) => f.calls.map((c) => c.name)

describe("the source: what it is", () => {
  it("exposes the three read methods and nothing else", () => {
    const s = source(fakeClient({}))
    expect(Object.keys(s).sort()).toEqual([
      "fetchSince",
      "folders",
      "uidValidity",
    ])
  })
})

describe("read-only", () => {
  it("opens the mailbox read-only, releases it, logs out, and calls no mutating command", async () => {
    const f = fakeClient({
      messages: [
        { uid: 5, size: 300, source: mime(), internalDate: new Date() },
      ],
    })
    const s = source(f)
    await s.uidValidity("INBOX")
    await s.fetchSince("INBOX", 0)
    const locks = f.calls.filter((c) => c.name === "getMailboxLock")
    expect(locks.length).toBe(2)
    for (const l of locks) {
      expect(l.args[1]).toMatchObject({ readOnly: true })
    }
    expect(names(f)).toContain("release")
    expect(names(f)).toContain("logout")
    for (const m of MUTATORS) expect(names(f), m).not.toContain(m)
    // Only these calls are ever made.
    expect(
      new Set(names(f)).size === 0 ||
        [...new Set(names(f))].every((n) =>
          [
            "on",
            "connect",
            "getMailboxLock",
            "release",
            "search",
            "fetchOne",
            "logout",
            "close",
          ].includes(n),
        ),
    ).toBe(true)
  })

  it("asks for flags nowhere and for the message source only as a bounded part", async () => {
    const f = fakeClient({
      messages: [
        { uid: 5, size: 300, source: mime(), internalDate: new Date() },
      ],
    })
    await source(f).fetchSince("INBOX", 0)
    const fetchCalls = f.calls.filter((c) => c.name === "fetchOne")
    expect(fetchCalls.length).toBe(1)
    const query = fetchCalls[0].args[1] as Record<string, unknown>
    expect(query.flags).toBeUndefined()
    expect(query.source).toEqual({ maxLength: IMAP_LIMITS.maxMessageBytes })
    expect(fetchCalls[0].args[2]).toEqual({ uid: true })
  })

  it("the search names a UID range after the cursor, never a flag", async () => {
    const f = fakeClient({ messages: [] })
    await source(f).fetchSince("INBOX", 41)
    const search = f.calls.find((c) => c.name === "search")
    expect(search?.args[0]).toEqual({ uid: "42:*" })
    expect(search?.args[1]).toEqual({ uid: true })
  })
})

describe("only the folders the plan names", () => {
  it("reads IMAP_FOLDERS, INBOX and a spam folder", () => {
    expect(source(fakeClient({})).folders()).toEqual(["INBOX", "[Gmail]/Spam"])
    expect(
      source(fakeClient({}), { ...ENV, IMAP_FOLDERS: "INBOX,Junk" }).folders(),
    ).toEqual(["INBOX", "Junk"])
  })

  it("refuses any other folder, more than two, or a folder name that is not text", () => {
    for (const bad of [
      "INBOX,Sent",
      "Archive",
      "INBOX,Junk,Spam",
      "INBOX,../Spam",
      "INBOX\r\nA1 DELETE x",
    ]) {
      expect(() =>
        source(fakeClient({}), { ...ENV, IMAP_FOLDERS: bad }).folders(),
      ).toThrowError(
        expect.objectContaining({ code: "imap_folder_not_allowed" }),
      )
    }
  })

  it("never opens a folder that was not in the list, even if asked", async () => {
    const f = fakeClient({})
    await expect(source(f).fetchSince("Sent", 0)).rejects.toMatchObject({
      code: "imap_folder_not_allowed",
    })
    expect(f.calls).toEqual([])
  })
})

describe("credentials", () => {
  it.each(["IMAP_HOST", "IMAP_USER", "IMAP_PASSWORD"])(
    "a missing %s is a coded error that names it, before any client exists",
    async (name) => {
      const f = fakeClient({})
      const env = { ...ENV, [name]: "" } as NodeJS.ProcessEnv
      const s = source(f, env)
      await expect(s.uidValidity("INBOX")).rejects.toMatchObject({
        code: "imap_env_missing",
        message: expect.stringContaining(name),
      })
      expect(created).toEqual([])
      expect(f.calls).toEqual([])
    },
  )

  it("a bad port is a coded error before any connection", async () => {
    for (const port of ["0", "99999", "abc", "993.5", "-1"]) {
      await expect(
        source(fakeClient({}), { ...ENV, IMAP_PORT: port }).uidValidity(
          "INBOX",
        ),
      ).rejects.toMatchObject({ code: "imap_env_invalid" })
    }
    expect(created).toEqual([])
  })

  it("passes the credentials to the client and nowhere else, and keeps TLS verification on", async () => {
    const f = fakeClient({})
    await source(f).uidValidity("INBOX")
    const o = created[0] as Record<string, unknown> & {
      auth: { user: string; pass: string }
      tls?: Record<string, unknown>
    }
    expect(o.host).toBe("imap.example.com")
    expect(o.port).toBe(993)
    expect(o.secure).toBe(true)
    expect(o.auth).toEqual({ user: USER, pass: PASSWORD })
    // Verification is never switched off, and there is no setting that does.
    expect(o.tls?.rejectUnauthorized).not.toBe(false)
    expect(JSON.stringify(o)).not.toMatch(/rejectUnauthorized/)
    expect(o.logger).toBe(false)
    expect(o.emitLogs).not.toBe(true)
    expect(o.disableAutoIdle).toBe(true)
    for (const k of ["connectionTimeout", "greetingTimeout", "socketTimeout"]) {
      expect(typeof o[k]).toBe("number")
    }
  })

  it("has no environment setting that could turn verification off", async () => {
    const env = {
      ...ENV,
      IMAP_TLS_REJECT_UNAUTHORIZED: "0",
      IMAP_INSECURE: "1",
      NODE_TLS_REJECT_UNAUTHORIZED: "0",
    } as NodeJS.ProcessEnv
    const f = fakeClient({})
    await source(f, env).uidValidity("INBOX")
    const o = created[0] as { secure: boolean; tls?: Record<string, unknown> }
    expect(o.secure).toBe(true)
    expect(o.tls?.rejectUnauthorized).not.toBe(false)
  })

  it("a failing connection is a coded error with no text from the server, and nothing is logged", async () => {
    const logs = (["log", "info", "warn", "error", "debug"] as const).map((m) =>
      vi.spyOn(console, m).mockImplementation(() => {}),
    )
    const echoing = Object.assign(
      new Error(`Invalid credentials for ${USER} password ${PASSWORD}`),
      {
        responseText: `no login for ${USER}`,
        authenticationFailed: true,
        code: "AUTHENTICATIONFAILED",
      },
    )
    const f = fakeClient({ connectError: echoing })
    let caught: unknown
    try {
      await source(f).uidValidity("INBOX")
    } catch (err) {
      caught = err
    }
    expect(caught).toBeInstanceOf(MailError)
    expect((caught as MailError).code).toBe("imap_auth_failed")
    const shown = [
      String(caught),
      (caught as Error).message,
      (caught as Error).stack ?? "",
      JSON.stringify(caught),
      JSON.stringify(Object.getOwnPropertyNames(caught)),
      String((caught as { cause?: unknown }).cause ?? ""),
    ].join("\n")
    for (const secret of [PASSWORD, USER, "saad.private"]) {
      expect(shown).not.toContain(secret)
    }
    for (const l of logs) {
      expect(JSON.stringify(l.mock.calls)).not.toContain(PASSWORD)
      expect(JSON.stringify(l.mock.calls)).not.toContain(USER)
    }
    // The client was closed, not left open.
    expect(names(f)).toContain("close")
  })

  it("any other connection failure is imap_connect_failed, and a timeout is imap_timeout", async () => {
    const f = fakeClient({
      connectError: new Error(`ECONNREFUSED ${PASSWORD}`),
    })
    await expect(source(f).uidValidity("INBOX")).rejects.toMatchObject({
      code: "imap_connect_failed",
    })
    const h = fakeClient({ hang: "connect" })
    await expect(
      source(h, ENV, { operationTimeoutMs: 30 }).uidValidity("INBOX"),
    ).rejects.toMatchObject({ code: "imap_timeout" })
    expect(names(h)).toContain("close")
  })

  it("a folder the server does not have is imap_folder_unavailable, with no server text", async () => {
    const f = fakeClient({
      lockError: Object.assign(new Error(`Mailbox ${USER} missing`), {
        mailboxMissing: true,
      }),
    })
    let caught: unknown
    try {
      await source(f).fetchSince("INBOX", 0)
    } catch (err) {
      caught = err
    }
    expect(caught).toMatchObject({ code: "imap_folder_unavailable" })
    expect(String((caught as Error).message)).not.toContain(USER)
    expect(names(f)).toContain("logout")
  })
})

describe("bounded", () => {
  const many = (n: number, size = 200): Raw[] =>
    Array.from({ length: n }, (_, i) => ({
      uid: i + 1,
      size,
      source: mime({ messageId: `<m${i + 1}@x>` }),
      internalDate: new Date("2026-12-15T09:00:00Z"),
    }))

  it("takes at most the limit per run, oldest first, and says there is more", async () => {
    const f = fakeClient({ messages: many(12) })
    const out = await source(f, ENV, { maxMessages: 5 }).fetchSince("INBOX", 2)
    expect(out.mails.map((m) => m.uid)).toEqual([3, 4, 5, 6, 7])
    expect(out.lastUid).toBe(7)
    expect(out.more).toBe(true)
    expect(f.calls.filter((c) => c.name === "fetchOne").length).toBe(5)
  })

  it("on a first sync (or after UIDVALIDITY changed) takes the NEWEST messages, so recent mail is not behind an old backlog", async () => {
    const f = fakeClient({ messages: many(12) })
    const out = await source(f, ENV, { maxMessages: 5 }).fetchSince("INBOX", 0)
    expect(out.mails.map((m) => m.uid)).toEqual([8, 9, 10, 11, 12])
    expect(out.lastUid).toBe(12)
    expect(out.more).toBe(false)
  })

  it("ignores the message the server returns for n:* when it is not above the cursor", async () => {
    const f = fakeClient({ messages: many(3) })
    const out = await source(f).fetchSince("INBOX", 3)
    expect(out.mails).toEqual([])
    expect(out.skipped).toEqual([])
    expect(out.lastUid).toBe(3)
    expect(f.calls.some((c) => c.name === "fetchOne")).toBe(false)
  })

  it("skips a message over the size limit with a coded warning, and never parses it", async () => {
    const f = fakeClient({
      messages: [
        ...many(2),
        { uid: 3, size: IMAP_LIMITS.maxMessageBytes + 1, source: mime() },
        { uid: 4, size: 300, source: mime({ messageId: "<m4@x>" }) },
      ],
    })
    const out = await source(f).fetchSince("INBOX", 0)
    expect(out.mails.map((m) => m.uid)).toEqual([1, 2, 4])
    expect(out.skipped).toEqual([{ uid: 3, code: "message_too_large" }])
    expect(out.lastUid).toBe(4)
  })

  it("an unreadable or unparsable message is skipped with a coded warning and the rest go on", async () => {
    const f = fakeClient({
      messages: [
        { uid: 1, size: 10, source: undefined },
        { uid: 2, size: 300, source: mime({ messageId: "<m2@x>" }) },
      ],
    })
    const out = await source(f).fetchSince("INBOX", 0)
    expect(out.skipped).toEqual([{ uid: 1, code: "message_unreadable" }])
    expect(out.mails.map((m) => m.uid)).toEqual([2])
  })

  it("a parser that throws skips only that message", async () => {
    const f = fakeClient({
      messages: [
        { uid: 1, size: 100, source: mime() },
        { uid: 2, size: 100, source: mime({ messageId: "<m2@x>" }) },
      ],
    })
    let n = 0
    const s = imapSource(ENV, {
      createClient: (() => f.client) as never,
      parse: async (buf: Buffer) => {
        n++
        if (n === 1) throw new Error(`boom ${PASSWORD}`)
        return parseRawMessage(buf)
      },
    })
    const out = await s.fetchSince("INBOX", 0)
    expect(out.skipped).toEqual([{ uid: 1, code: "message_unparsable" }])
    expect(out.mails.map((m) => m.uid)).toEqual([2])
  })

  it("a search that never answers is a timeout, and the connection is closed", async () => {
    const f = fakeClient({ hang: "search" })
    await expect(
      source(f, ENV, { operationTimeoutMs: 30 }).fetchSince("INBOX", 0),
    ).rejects.toMatchObject({ code: "imap_timeout" })
    expect(names(f)).toContain("close")
    expect(names(f)).toContain("release")
  })

  it("has real limits set: a size, a count and the timeouts", () => {
    expect(IMAP_LIMITS.maxMessages).toBeGreaterThan(0)
    expect(IMAP_LIMITS.maxMessages).toBeLessThanOrEqual(200)
    expect(IMAP_LIMITS.maxMessageBytes).toBeLessThanOrEqual(2_000_000)
    expect(IMAP_LIMITS.operationTimeoutMs).toBeLessThanOrEqual(120_000)
  })
})

describe("untrusted parsing", () => {
  it("uses From, To, Cc, Delivered-To, X-Original-To, Message-ID, Subject and Date, with the addresses as an array, one per element", async () => {
    const p = await parseRawMessage(
      mime({
        to: "A <saad+abc123@example.com>, B <b@x.com>",
        cc: "C <c@x.com>",
        deliveredTo: "saad+abc123@example.com",
        xOriginalTo: "saad+abc123@example.com",
        messageId: "<id-1@acme.example>",
        subject: "Hello there",
      }),
    )
    expect(p.messageId).toBe("<id-1@acme.example>")
    expect(p.subject).toBe("Hello there")
    expect(p.from).toContain("hr@acme.example")
    expect(p.to).toEqual(
      expect.arrayContaining(["saad+abc123@example.com", "b@x.com", "c@x.com"]),
    )
    expect(p.to.length).toBeGreaterThanOrEqual(4)
    expect(p.date?.toISOString()).toBe("2026-12-15T09:00:00.000Z")
  })

  it("strips HTML to text, with scripts, styles and comments gone, when there is no plain part", async () => {
    const raw = Buffer.from(
      [
        "From: a@b.com",
        "To: c@d.com",
        "Message-ID: <h@x>",
        "Subject: Html",
        "Content-Type: text/html; charset=utf-8",
        "",
        "<html><head><style>p{color:red}</style></head><body><!-- hidden --><p>Hello <b>there</b> &amp; welcome</p><script>alert('x')</script></body></html>",
      ].join("\r\n"),
    )
    const p = await parseRawMessage(raw)
    expect(p.text).toBe("Hello there & welcome")
    expect(p.text).not.toMatch(/<|alert|color|hidden/)
  })

  it("never reads or keeps an attachment", async () => {
    const raw = Buffer.from(
      [
        "From: a@b.com",
        "To: c@d.com",
        "Message-ID: <att@x>",
        "Subject: With file",
        "MIME-Version: 1.0",
        'Content-Type: multipart/mixed; boundary="B"',
        "",
        "--B",
        "Content-Type: text/plain",
        "",
        "Body text only",
        "--B",
        'Content-Type: application/pdf; name="cv.pdf"',
        'Content-Disposition: attachment; filename="cv.pdf"',
        "Content-Transfer-Encoding: base64",
        "",
        Buffer.from("SECRET-ATTACHMENT-CONTENT").toString("base64"),
        "--B--",
        "",
      ].join("\r\n"),
    )
    const p = await parseRawMessage(raw)
    expect(p.text).toBe("Body text only")
    expect(JSON.stringify(p)).not.toContain("SECRET-ATTACHMENT-CONTENT")
    expect(Object.keys(p).sort()).toEqual(
      ["date", "from", "messageId", "subject", "text", "to"].sort(),
    )
  })

  it("caps the text, the address list and the long fields", async () => {
    const many = Array.from({ length: 300 }, (_, i) => `u${i}@x.com`).join(", ")
    const p = await parseRawMessage(
      mime({ to: many, subject: "S".repeat(5000) }, "w ".repeat(100_000)),
    )
    expect(p.text.length).toBeLessThanOrEqual(IMAP_LIMITS.maxTextChars)
    expect(p.to.length).toBeLessThanOrEqual(50)
    expect(p.subject.length).toBeLessThanOrEqual(500)
  })

  it("htmlToText is linear on hostile markup and caps its input", () => {
    const hostile = `${"<script ".repeat(50_000)}x`
    const t0 = Date.now()
    const out = htmlToText(hostile)
    expect(Date.now() - t0).toBeLessThan(1000)
    expect(out.length).toBeLessThanOrEqual(IMAP_LIMITS.maxTextChars)
    expect(htmlToText("a<br>b</p>c")).toBe("a b c")
    expect(htmlToText(`${"x".repeat(1_000_000)}`).length).toBeLessThanOrEqual(
      IMAP_LIMITS.maxTextChars,
    )
  })

  it("returns plain text only: markup in a plain part stays as characters, and the result has no HTML field", async () => {
    const p = await parseRawMessage(mime({}, "<b>bold</b> <script>x</script>"))
    expect(p.text).toContain("<b>bold</b>")
    expect("html" in p).toBe(false)
  })
})

describe("a message with no Message-ID", () => {
  const noId = (uid: number): Raw => ({
    uid,
    size: 200,
    source: Buffer.from(
      [
        "From: hr@acme.example",
        "To: saad+abc123@example.com",
        "Subject: No id",
        "",
        "Hello",
      ].join("\r\n"),
    ),
  })

  it("gets a key built from the folder, the UIDVALIDITY and the UID, so it is stored once and never collides", async () => {
    const f = fakeClient({ uidValidity: 7n, messages: [noId(8), noId(9)] })
    const out = await source(f).fetchSince("INBOX", 0)
    expect(out.mails.map((m) => m.messageId)).toEqual([
      "no-id:INBOX:7:8",
      "no-id:INBOX:7:9",
    ])
    // The same message later (same folder, validity, uid) has the same key.
    const again = await source(
      fakeClient({ uidValidity: 7n, messages: [noId(9)] }),
    ).fetchSince("INBOX", 8)
    expect(again.mails[0].messageId).toBe("no-id:INBOX:7:9")
    // Another folder or another validity number is another key.
    const other = await source(
      fakeClient({ uidValidity: 8n, messages: [noId(9)] }),
    ).fetchSince("INBOX", 8)
    expect(other.mails[0].messageId).toBe("no-id:INBOX:8:9")
  })

  it("a Message-ID that is there is passed on exactly as it was written", async () => {
    const f = fakeClient({
      messages: [
        {
          uid: 1,
          size: 200,
          source: mime({ messageId: "<  spaced.id@x  >" }),
        },
      ],
    })
    const out = await source(f).fetchSince("INBOX", 0)
    expect(out.mails[0].messageId).toBe("<  spaced.id@x  >")
  })
})

describe("what comes back", () => {
  it("is the plan's RawMail: uid, messageId, receivedAt (the server's date first), from, to, subject, text", async () => {
    const f = fakeClient({
      messages: [
        {
          uid: 9,
          size: 400,
          source: mime(),
          internalDate: new Date("2026-12-16T01:02:03Z"),
        },
      ],
    })
    const out = await source(f).fetchSince("INBOX", 0)
    expect(out.uidValidity).toBe("7")
    expect(out.mails[0]).toEqual({
      uid: 9,
      messageId: "<m1@acme.example>",
      receivedAt: new Date("2026-12-16T01:02:03Z"),
      from: expect.stringContaining("hr@acme.example"),
      to: expect.arrayContaining(["saad+abc123@example.com"]),
      subject: "Interview",
      text: "Hello there",
    })
  })

  it("uidValidity returns the server's number as a string", async () => {
    expect(
      await source(fakeClient({ uidValidity: 12345678901234n })).uidValidity(
        "INBOX",
      ),
    ).toBe("12345678901234")
  })
})
