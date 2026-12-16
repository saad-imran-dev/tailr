import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import {
  IMAP_LIMITS,
  MailError,
  checkImapSettings,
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

// The only things the code may touch on a client. A Proxy records every property
// it reads and refuses anything else, so a new call (a flag, a move, a delete)
// fails the tests even if nobody thought to list it as forbidden.
const ALLOWED_PROPERTIES = new Set([
  "on",
  "connect",
  "logout",
  "close",
  "getMailboxLock",
  "search",
  "fetchOne",
  "fetchAll",
  "mailbox",
])

function fakeClient(opts: {
  uidValidity?: bigint
  messages?: Raw[]
  connectError?: unknown
  lockError?: unknown
  hang?: "connect" | "search"
  // fetchOne throws for these UIDs (a server-side error on one message), always.
  poison?: number[]
  // The connection drops on the Nth fetchOne call (1 = the first).
  dropOnFetch?: number
  // fetchAll (the sizes) fails.
  sizesFail?: boolean
  // Milliseconds each fetchOne takes, by UID (the default is none).
  latency?: (uid: number) => number
  // fetchOne never answers for these UIDs (a message that always stalls).
  hangUids?: number[]
  // The first attempt at these UIDs takes this long (a stall that clears).
  slowFirst?: Record<number, number>
  // Errors fetchOne throws for a UID, one per attempt, then it works.
  scripted?: Record<number, unknown[]>
  // The code of the dropped connection (default NoConnection).
  dropCode?: string
  // The connection drops on exactly these fetchOne calls (1 = the first).
  dropAt?: number[]
}) {
  const calls: { name: string; args: unknown[] }[] = []
  const accessed: string[] = []
  const rec = (name: string, args: unknown[]) => calls.push({ name, args })
  const messages = opts.messages ?? []
  let fetches = 0
  const seen: Record<number, number> = {}
  const target: Record<string, unknown> = {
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
      target.mailbox = { uidValidity: opts.uidValidity ?? 7n, exists: 1 }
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
    fetchAll: async (...a: unknown[]) => {
      rec("fetchAll", a)
      if (opts.sizesFail) throw new Error("Some messages could not be FETCHed")
      const wanted = String(a[0]).split(",").map(Number)
      return messages
        .filter((m) => wanted.includes(m.uid))
        .map((m) => ({
          uid: m.uid,
          size: m.size,
          internalDate: m.internalDate,
        }))
    },
    fetchOne: async (...a: unknown[]) => {
      rec("fetchOne", a)
      fetches++
      const uid = Number.parseInt(String(a[0]), 10)
      seen[uid] = (seen[uid] ?? 0) + 1
      const attempts = seen[uid]
      const wait =
        (attempts === 1 ? opts.slowFirst?.[uid] : undefined) ??
        opts.latency?.(uid) ??
        0
      if (wait > 0) await new Promise((r) => setTimeout(r, wait))
      if (opts.hangUids?.includes(uid)) await new Promise(() => {})
      const scripted = opts.scripted?.[uid]
      if (scripted && scripted.length > 0) throw scripted.shift()
      if (opts.dropAt?.includes(fetches)) {
        throw Object.assign(new Error("Connection not available"), {
          code: opts.dropCode ?? "NoConnection",
        })
      }
      if (opts.dropOnFetch !== undefined && fetches >= opts.dropOnFetch) {
        throw Object.assign(new Error("Connection not available"), {
          code: opts.dropCode ?? "NoConnection",
        })
      }
      if (opts.poison?.includes(uid)) {
        throw Object.assign(
          new Error(`Command failed: UID ${uid} (user ${USER})`),
          { code: "ServerBug" },
        )
      }
      const m = messages.find((c) => c.uid === uid)
      if (!m) return false
      // The server cuts the part at maxLength, as BODY.PEEK[]<0.N> does.
      const max = (a[1] as { source?: { maxLength?: number } }).source
        ?.maxLength
      const source =
        m.source && max !== undefined ? m.source.subarray(0, max) : m.source
      return { uid: m.uid, source, size: m.size, internalDate: m.internalDate }
    },
  }
  for (const m of MUTATORS) {
    target[m] = (...a: unknown[]) => {
      rec(m, a)
      throw new Error(`mutating call ${m}`)
    }
  }
  const client = new Proxy(target, {
    get(t, prop) {
      if (typeof prop === "string") {
        accessed.push(prop)
        if (!ALLOWED_PROPERTIES.has(prop)) {
          throw new Error(`the code used client.${prop}, which is not allowed`)
        }
      }
      return Reflect.get(t, prop)
    },
  })
  return { client, calls, accessed }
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
// No real waiting anywhere: every limit runs on fake timers.
beforeEach(() => {
  // Only the clock and the timeouts: the parser needs the real setImmediate.
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] })
})
afterEach(() => {
  created = []
  vi.restoreAllMocks()
  vi.useRealTimers()
})

// Lets the fake clock run until the call settles (a hung call settles by its own
// timeout), then gives its answer or its error.
async function settle<T>(
  p: Promise<T>,
  stepMs = 10,
  maxMs = 600_000,
): Promise<T> {
  let state: { v?: T; e?: unknown; done: boolean } = { done: false }
  p.then(
    (v) => {
      state = { v, done: true }
    },
    (e) => {
      state = { e, done: true }
    },
  )
  for (let t = 0; !state.done && t < maxMs; t += stepMs) {
    await vi.advanceTimersByTimeAsync(stepMs)
    // Real async work (the parser) gets its turn before the clock goes on.
    await new Promise((r) => setImmediate(r))
  }
  if (!state.done) throw new Error("the call did not settle")
  if ("e" in state) throw state.e
  return state.v as T
}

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
            "fetchAll",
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
    // The sizes come first, by themselves: no flags, no body.
    const sizes = f.calls.filter((c) => c.name === "fetchAll")
    expect(sizes).toHaveLength(1)
    expect(sizes[0].args[1]).toEqual({
      uid: true,
      size: true,
      internalDate: true,
    })
    expect(sizes[0].args[2]).toEqual({ uid: true })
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
    // Verification is asked for explicitly (an explicit option wins over the
    // environment), with TLS 1.2 or later.
    expect(o.tls).toEqual({ rejectUnauthorized: true, minVersion: "TLSv1.2" })
    expect(o.logger).toBe(false)
    expect(o.emitLogs).not.toBe(true)
    expect(o.disableAutoIdle).toBe(true)
    for (const k of ["connectionTimeout", "greetingTimeout", "socketTimeout"]) {
      expect(typeof o[k]).toBe("number")
    }
  })

  it("NODE_TLS_REJECT_UNAUTHORIZED=0 in the environment does not switch verification off: the options still say true", async () => {
    const before = process.env.NODE_TLS_REJECT_UNAUTHORIZED
    process.env.NODE_TLS_REJECT_UNAUTHORIZED = "0"
    try {
      const env = {
        ...ENV,
        IMAP_TLS_REJECT_UNAUTHORIZED: "0",
        IMAP_INSECURE: "1",
        NODE_TLS_REJECT_UNAUTHORIZED: "0",
      } as NodeJS.ProcessEnv
      const f = fakeClient({})
      await source(f, env).uidValidity("INBOX")
      const o = created[0] as {
        secure: boolean
        tls?: { rejectUnauthorized?: unknown }
      }
      expect(o.secure).toBe(true)
      expect(o.tls?.rejectUnauthorized).toBe(true)
    } finally {
      if (before === undefined)
        process.env.NODE_TLS_REJECT_UNAUTHORIZED =
          undefined as unknown as string
      else process.env.NODE_TLS_REJECT_UNAUTHORIZED = before
    }
  })

  it.each([
    "ERR_TLS_CERT_ALTNAME_INVALID",
    "DEPTH_ZERO_SELF_SIGNED_CERT",
    "SELF_SIGNED_CERT_IN_CHAIN",
    "CERT_HAS_EXPIRED",
    "UNABLE_TO_VERIFY_LEAF_SIGNATURE",
    "UNABLE_TO_GET_ISSUER_CERT_LOCALLY",
  ])(
    "a certificate error (%s) is imap_tls_failed, with a fixed message and none of the server's text",
    async (code) => {
      const f = fakeClient({
        connectError: Object.assign(
          new Error(
            `Hostname/IP does not match certificate's altnames for ${USER}`,
          ),
          { code },
        ),
      })
      let caught: unknown
      try {
        await source(f).uidValidity("INBOX")
      } catch (err) {
        caught = err
      }
      expect(caught).toMatchObject({
        code: "imap_tls_failed",
        message: "imap_tls_failed",
      })
      expect(String((caught as Error).message)).not.toContain(USER)
      expect(names(f)).toContain("close")
    },
  )

  it("an ordinary connection error stays imap_connect_failed", async () => {
    const f = fakeClient({
      connectError: Object.assign(new Error("x"), { code: "ECONNREFUSED" }),
    })
    await expect(source(f).uidValidity("INBOX")).rejects.toMatchObject({
      code: "imap_connect_failed",
    })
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
      settle(source(h, ENV, { operationTimeoutMs: 30 }).uidValidity("INBOX")),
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

  it("a message over the size limit is NOT dropped: its first part is read and it is marked truncated", async () => {
    const f = fakeClient({
      messages: [
        ...many(2),
        {
          uid: 3,
          size: IMAP_LIMITS.maxMessageBytes + 1,
          source: mime({ messageId: "<m3@x>" }),
        },
        { uid: 4, size: 300, source: mime({ messageId: "<m4@x>" }) },
      ],
    })
    const out = await source(f).fetchSince("INBOX", 0)
    expect(out.mails.map((m) => m.uid)).toEqual([1, 2, 3, 4])
    expect(out.mails[2]).toMatchObject({
      uid: 3,
      messageId: "<m3@x>",
      truncated: true,
    })
    expect(out.mails[0]).not.toHaveProperty("truncated")
    expect(out.skipped).toEqual([])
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
    // (The first read goes newest first: UID 2 is parsed first.)
    expect(out.skipped).toEqual([{ uid: 2, code: "message_unreadable" }])
    expect(out.mails.map((m) => m.uid)).toEqual([1])
  })

  it("a search that never answers is a timeout, and the connection is closed", async () => {
    const f = fakeClient({ hang: "search" })
    await expect(
      settle(source(f, ENV, { operationTimeoutMs: 30 }).fetchSince("INBOX", 0)),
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
      ["auto", "date", "from", "messageId", "subject", "text", "to"].sort(),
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

// ---------------------------------------------------------------- fix round 1

const ok = (uid: number, over: Partial<Raw> = {}): Raw => ({
  uid,
  size: 300,
  source: mime({ messageId: `<m${uid}@x>`, subject: `Subject ${uid}` }),
  internalDate: new Date("2026-12-15T09:00:00Z"),
  ...over,
})

describe("one message the server cannot give does not stop the folder (P2)", () => {
  it("fetchOne throwing for UID 3 of 5: the other 4 come back, 3 is skipped with a code, the cursor is past it", async () => {
    const f = fakeClient({
      messages: [1, 2, 3, 4, 5].map((u) => ok(u)),
      poison: [3],
    })
    const out = await source(f).fetchSince("INBOX", 0)
    expect(out.mails.map((m) => m.uid)).toEqual([1, 2, 4, 5])
    expect(out.skipped).toEqual([{ uid: 3, code: "message_fetch_failed" }])
    expect(out.lastUid).toBe(5)
    expect(out.warning).toBeUndefined()
    // The server's words (they can echo the user name) are nowhere in the result.
    expect(JSON.stringify(out)).not.toContain(USER)
  })

  it("the same poison UID twice in a row: the second run is not stuck, it goes on past it", async () => {
    const messages = [1, 2, 3, 4, 5, 6].map((u) => ok(u))
    const f = fakeClient({ messages, poison: [3] })
    const s = source(f)
    const first = await s.fetchSince("INBOX", 0)
    expect(first.lastUid).toBe(6)
    const second = await s.fetchSince("INBOX", first.lastUid)
    expect(second.mails).toEqual([])
    expect(second.skipped).toEqual([])
    // And from the middle, as after a partial run: UID 3 is met again and skipped again.
    const again = await s.fetchSince("INBOX", 2)
    expect(again.mails.map((m) => m.uid)).toEqual([4, 5, 6])
    expect(again.skipped).toEqual([{ uid: 3, code: "message_fetch_failed" }])
  })

  it("a failure in the sizes is not fatal: the messages are fetched one by one, without sizes", async () => {
    const f = fakeClient({
      messages: [1, 2, 3].map((u) => ok(u)),
      sizesFail: true,
    })
    const out = await source(f).fetchSince("INBOX", 0)
    expect(out.mails.map((m) => m.uid)).toEqual([1, 2, 3])
    expect(out.mails.every((m) => m.truncated === undefined)).toBe(true)
  })
})

const from10 = (n: number) => Array.from({ length: n }, (_, i) => ok(11 + i))
const uids = (r: { mails: { uid: number }[] }) => r.mails.map((m) => m.uid)

describe("what was fetched before a failure is kept (partial results)", () => {
  it("a connection that drops after 2 messages: those 2 come back with more and a coded warning, and the cursor is after them", async () => {
    const f = fakeClient({ messages: from10(5), dropOnFetch: 3 })
    const out = await source(f).fetchSince("INBOX", 10)
    expect(uids(out)).toEqual([11, 12])
    expect(out.more).toBe(true)
    expect(out.warning).toBe("imap_connection_lost")
    expect(out.lastUid).toBe(12)
    expect(names(f)).toContain("release")
    expect(names(f)).toContain("close")
  })

  it.each([
    "EConnectionClosed",
    "StateLogout",
    "ETIMEOUT",
    "ClosedAfterConnectTLS",
    "ClosedAfterConnectGreeting",
    "ECONNRESET",
  ])(
    "a dropped connection that says %s is a lost connection too, not 28 skipped messages",
    async (code) => {
      const f = fakeClient({
        messages: from10(30),
        dropOnFetch: 3,
        dropCode: code,
      })
      const out = await source(f).fetchSince("INBOX", 10)
      expect(uids(out)).toEqual([11, 12])
      expect(out.skipped).toEqual([])
      expect(out.warning).toBe("imap_connection_lost")
      expect(f.calls.filter((c) => c.name === "fetchOne")).toHaveLength(3)
    },
  )

  it("a drop on the FIRST message: it is skipped (message_timeout), the read ends with the code, and each run goes one message further: never stuck", async () => {
    const f = fakeClient({ messages: from10(4), dropOnFetch: 1 })
    const s = source(f)
    const r1 = await s.fetchSince("INBOX", 10)
    expect(r1.skipped).toEqual([{ uid: 11, code: "message_timeout" }])
    expect(r1.warning).toBe("imap_connection_lost")
    expect(r1.more).toBe(true)
    expect(r1.lastUid).toBe(11)
    const r2 = await s.fetchSince("INBOX", r1.lastUid)
    expect(r2.skipped).toEqual([{ uid: 12, code: "message_timeout" }])
    expect(r2.lastUid).toBe(12)
  })

  it("a drop on the FIRST message that recovers on a new connection stores the message: nothing is skipped", async () => {
    const f = fakeClient({ messages: from10(3), dropAt: [1] })
    const out = await source(f).fetchSince("INBOX", 10)
    expect(uids(out)).toEqual([11, 12, 13])
    expect(out.skipped).toEqual([])
    expect(out.warning).toBeUndefined()
    // Two connections were made: the first dropped, the second read.
    expect(f.calls.filter((c) => c.name === "connect")).toHaveLength(2)
  })

  it("two drops on the first message (the retry drops as well): it is skipped with a code, after exactly one retry", async () => {
    const f = fakeClient({ messages: from10(3), dropAt: [1, 2] })
    const out = await source(f).fetchSince("INBOX", 10)
    expect(out.skipped).toEqual([{ uid: 11, code: "message_timeout" }])
    expect(out.warning).toBe("imap_connection_lost")
    expect(out.lastUid).toBe(11)
    expect(f.calls.filter((c) => c.name === "connect")).toHaveLength(2)
    expect(f.calls.filter((c) => c.name === "fetchOne")).toHaveLength(2)
  })

  it("a drop after the first message is not retried on a new connection (what was read is kept)", async () => {
    const f = fakeClient({ messages: from10(5), dropAt: [3] })
    const out = await source(f).fetchSince("INBOX", 10)
    expect(uids(out)).toEqual([11, 12])
    expect(out.warning).toBe("imap_connection_lost")
    expect(f.calls.filter((c) => c.name === "connect")).toHaveLength(1)
  })

  it("a message that stalls is tried ONCE more, then skipped as message_timeout; the read ends there with what came before", async () => {
    const f = fakeClient({ messages: from10(5), hangUids: [13] })
    const out = await settle(
      source(f, ENV, { messageTimeoutMs: 50 }).fetchSince("INBOX", 10),
    )
    expect(uids(out)).toEqual([11, 12])
    expect(out.skipped).toEqual([{ uid: 13, code: "message_timeout" }])
    expect(out.warning).toBe("imap_timeout")
    expect(out.more).toBe(true)
    expect(out.lastUid).toBe(13)
    expect(
      f.calls.filter(
        (c) => c.name === "fetchOne" && String(c.args[0]) === "13",
      ),
    ).toHaveLength(2)
  })

  it("a stall that clears on the second try loses nothing", async () => {
    const f = fakeClient({ messages: from10(3), slowFirst: { 12: 500 } })
    const out = await settle(
      source(f, ENV, { messageTimeoutMs: 50 }).fetchSince("INBOX", 10),
    )
    expect(uids(out)).toEqual([11, 12, 13])
    expect(out.skipped).toEqual([])
    expect(out.warning).toBeUndefined()
  })

  it("the FIRST message stalling: skipped after one retry, the cursor is past it, and the next run reads the rest", async () => {
    const f = fakeClient({ messages: from10(5), hangUids: [11] })
    const s = source(f, ENV, { messageTimeoutMs: 50 })
    const r1 = await settle(s.fetchSince("INBOX", 10))
    expect(r1.mails).toEqual([])
    expect(r1.skipped).toEqual([{ uid: 11, code: "message_timeout" }])
    expect(r1.lastUid).toBe(11)
    expect(r1.more).toBe(true)
    const r2 = await settle(s.fetchSince("INBOX", r1.lastUid))
    expect(uids(r2)).toEqual([12, 13, 14, 15])
    expect(r2.warning).toBeUndefined()
  })

  it("a UID that always stalls never stops the folder for more than one run", async () => {
    const f = fakeClient({ messages: from10(6), hangUids: [13] })
    const s = source(f, ENV, { messageTimeoutMs: 50 })
    const read: number[] = []
    let cursor = 10
    let runs = 0
    while (runs < 5) {
      runs++
      const out = await settle(s.fetchSince("INBOX", cursor))
      read.push(...uids(out))
      cursor = out.lastUid
      if (!out.more) break
    }
    expect(read).toEqual([11, 12, 14, 15, 16])
    expect(runs).toBe(2)
  })

  it("the whole-read limit also keeps what it has, and the abandoned read does no more work", async () => {
    const f = fakeClient({ messages: from10(4), latency: () => 30 })
    const out = await settle(
      source(f, ENV, {
        operationTimeoutMs: 100,
        messageTimeoutMs: 1000,
      }).fetchSince("INBOX", 10),
    )
    expect(out.mails.length).toBeGreaterThanOrEqual(1)
    expect(out.mails.length).toBeLessThan(4)
    expect(out.warning).toBe("imap_timeout")
    expect(out.lastUid).toBe(out.mails[out.mails.length - 1].uid)
    const seen = out.mails.length
    const fetched = f.calls.filter((c) => c.name === "fetchOne").length
    await vi.advanceTimersByTimeAsync(300)
    expect(out.mails.length).toBe(seen)
    expect(f.calls.filter((c) => c.name === "fetchOne").length).toBe(fetched)
  })

  it("a message that comes back after the read was given up on is not added to anything", async () => {
    const f = fakeClient({
      messages: [ok(11), { uid: 12, size: 10, source: undefined }, ok(13)],
      latency: (u) => (u === 12 ? 200 : 0),
    })
    const out = await settle(
      source(f, ENV, {
        operationTimeoutMs: 60,
        messageTimeoutMs: 1000,
      }).fetchSince("INBOX", 10),
    )
    expect(uids(out)).toEqual([11])
    expect(out.warning).toBe("imap_timeout")
    await vi.advanceTimersByTimeAsync(350)
    expect(out.skipped).toEqual([])
    expect(out.lastUid).toBe(11)
    expect(f.calls.filter((c) => c.name === "fetchOne")).toHaveLength(2)
  })

  it("a search that hangs with nothing fetched is still the coded error", async () => {
    const f = fakeClient({ hang: "search" })
    await expect(
      settle(source(f, ENV, { operationTimeoutMs: 30 }).fetchSince("INBOX", 0)),
    ).rejects.toMatchObject({ code: "imap_timeout" })
  })
})

describe("three failures in a row end the read (the breaker)", () => {
  it("3 consecutive refused messages: the read ends before them, with a code, and nothing is skipped past them", async () => {
    const f = fakeClient({ messages: from10(8), poison: [13, 14, 15] })
    const out = await source(f).fetchSince("INBOX", 10)
    expect(uids(out)).toEqual([11, 12])
    expect(out.skipped).toEqual([])
    expect(out.lastUid).toBe(12)
    expect(out.warning).toBe("imap_read_failed")
    expect(out.more).toBe(true)
    expect(f.calls.filter((c) => c.name === "fetchOne")).toHaveLength(5)
  })

  it("two in a row, then a good one: both are skipped, the read goes on", async () => {
    const f = fakeClient({ messages: from10(6), poison: [13, 14] })
    const out = await source(f).fetchSince("INBOX", 10)
    expect(uids(out)).toEqual([11, 12, 15, 16])
    expect(out.skipped).toEqual([
      { uid: 13, code: "message_fetch_failed" },
      { uid: 14, code: "message_fetch_failed" },
    ])
    expect(out.warning).toBeUndefined()
  })

  it("failures that are not in a row do not add up", async () => {
    const f = fakeClient({ messages: from10(8), poison: [12, 14, 16, 18] })
    const out = await source(f).fetchSince("INBOX", 10)
    expect(out.skipped).toHaveLength(4)
    expect(out.warning).toBeUndefined()
  })

  it("the breaker with nothing read before it is the coded error", async () => {
    const f = fakeClient({ messages: from10(5), poison: [11, 12, 13] })
    await expect(source(f).fetchSince("INBOX", 10)).rejects.toMatchObject({
      code: "imap_read_failed",
    })
  })
})

describe("a folder stopped twice on the same UID goes past it (m-4)", () => {
  it("the breaker error says which UID the refusals started at", async () => {
    const f = fakeClient({ messages: from10(5), poison: [11, 12, 13] })
    await expect(source(f).fetchSince("INBOX", 10)).rejects.toMatchObject({
      code: "imap_read_failed",
      uid: 11,
    })
  })

  it("a UID in skipUids is not fetched: it comes back skipped with a code, the cursor goes past it and the rest is read", async () => {
    const f = fakeClient({ messages: from10(5), poison: [11, 12, 13] })
    const out = await source(f).fetchSince("INBOX", 10, { skipUids: [11] })
    // 12 and 13 are still refused: two in a row is not the breaker.
    expect(out.skipped.map((x) => x.uid)).toEqual([11, 12, 13])
    expect(uids(out)).toEqual([14, 15])
    const fetched = f.calls
      .filter((c) => c.name === "fetchOne")
      .map((c) => String(c.args[0]))
    expect(fetched).not.toContain("11")
  })

  it("without skipUids nothing changes", async () => {
    const f = fakeClient({ messages: from10(3) })
    const out = await source(f).fetchSince("INBOX", 10)
    expect(uids(out)).toEqual([11, 12, 13])
  })
})

describe("a temporary refusal is tried once more (m-2)", () => {
  const temp = () =>
    Object.assign(new Error("NO [UNAVAILABLE] Temporary System Problem"), {
      code: "ServerBug",
    })

  it("the second try works: nothing is skipped", async () => {
    const f = fakeClient({ messages: from10(3), scripted: { 12: [temp()] } })
    const out = await source(f).fetchSince("INBOX", 10)
    expect(uids(out)).toEqual([11, 12, 13])
    expect(out.skipped).toEqual([])
    expect(
      f.calls.filter(
        (c) => c.name === "fetchOne" && String(c.args[0]) === "12",
      ),
    ).toHaveLength(2)
  })

  it("two refusals: skipped, with a code, the read goes on", async () => {
    const f = fakeClient({
      messages: from10(3),
      scripted: { 12: [temp(), temp()] },
    })
    const out = await source(f).fetchSince("INBOX", 10)
    expect(uids(out)).toEqual([11, 13])
    expect(out.skipped).toEqual([{ uid: 12, code: "message_fetch_failed" }])
  })

  it("an ordinary refusal is not retried", async () => {
    const f = fakeClient({ messages: from10(3), poison: [12] })
    await source(f).fetchSince("INBOX", 10)
    expect(
      f.calls.filter(
        (c) => c.name === "fetchOne" && String(c.args[0]) === "12",
      ),
    ).toHaveLength(1)
  })
})

describe("the first read: the newest first (and nothing newer than the cursor is lost)", () => {
  const hundred = () => Array.from({ length: 100 }, (_, i) => ok(i + 1))

  it("the newest messages are read first, newest first", async () => {
    const f = fakeClient({ messages: hundred() })
    await source(f).fetchSince("INBOX", 0)
    const order = f.calls
      .filter((c) => c.name === "fetchOne")
      .map((c) => Number(c.args[0]))
    expect(order.slice(0, 3)).toEqual([100, 99, 98])
    const firstSizes = String(
      f.calls.find((c) => c.name === "fetchAll")?.args[0],
    )
      .split(",")
      .map(Number)
    expect(firstSizes).toHaveLength(25)
    expect(firstSizes[0]).toBe(100)
    expect(firstSizes[24]).toBe(76)
  })

  it("the result is in UID order and the cursor is the newest", async () => {
    const f = fakeClient({ messages: hundred() })
    const out = await source(f).fetchSince("INBOX", 0)
    expect(uids(out)).toEqual(Array.from({ length: 100 }, (_, i) => i + 1))
    expect(out.lastUid).toBe(100)
    expect(out.more).toBe(false)
  })

  it("a stall at the 10th message: nothing newer than the cursor is lost, and the next run picks up what arrived since", async () => {
    const f = fakeClient({ messages: hundred(), hangUids: [91] })
    const first = await settle(
      source(f, ENV, { messageTimeoutMs: 50 }).fetchSince("INBOX", 0),
    )
    expect(uids(first)).toEqual([92, 93, 94, 95, 96, 97, 98, 99, 100])
    expect(first.skipped).toEqual([{ uid: 91, code: "message_timeout" }])
    expect(first.lastUid).toBe(100)
    expect(first.more).toBe(true)
    // Mail that arrived meanwhile is newer than the cursor and is read next.
    const f2 = fakeClient({ messages: [...hundred(), ok(101), ok(102)] })
    const second = await source(f2).fetchSince("INBOX", first.lastUid)
    expect(uids(second)).toEqual([101, 102])
  })

  it("when the first batch is slow, it stops after the NEWEST 25, with the cursor at the newest", async () => {
    const f = fakeClient({
      messages: Array.from({ length: 300 }, (_, i) => ok(i + 1)),
      latency: () => 8,
    })
    const out = await settle(
      source(f, ENV, { quickBatchMs: 50 }).fetchSince("INBOX", 0),
    )
    expect(uids(out)).toHaveLength(25)
    expect(out.mails[0].uid).toBe(276)
    expect(out.lastUid).toBe(300)
    expect(out.more).toBe(true)
  })

  it("after a cursor it still reads the oldest first, upward", async () => {
    const f = fakeClient({ messages: hundred() })
    await source(f).fetchSince("INBOX", 10)
    const order = f.calls
      .filter((c) => c.name === "fetchOne")
      .map((c) => Number(c.args[0]))
    expect(order.slice(0, 3)).toEqual([11, 12, 13])
  })
})

describe("a large message is read as far as the limit (P3)", () => {
  it("the server cuts at maxLength: the prefix is parsed, the headers survive, and it is marked truncated", async () => {
    const big = Buffer.concat([
      mime(
        {
          messageId: "<offer@x>",
          subject: "Offer letter",
          from: "HR <hr@acme.example>",
        },
        "We are pleased to offer you the position. ",
      ),
      Buffer.alloc(40_000, "A"),
    ])
    const f = fakeClient({
      messages: [
        {
          uid: 7,
          size: 5_000_000,
          source: big,
          internalDate: new Date("2026-12-15T09:00:00Z"),
        },
      ],
    })
    const out = await source(f, ENV, { maxMessageBytes: 2_000 }).fetchSince(
      "INBOX",
      0,
    )
    const fetchArg = f.calls.find((c) => c.name === "fetchOne")?.args[1] as {
      source: { maxLength: number }
    }
    expect(fetchArg.source.maxLength).toBe(2_000)
    expect(out.mails).toHaveLength(1)
    expect(out.mails[0]).toMatchObject({
      uid: 7,
      messageId: "<offer@x>",
      subject: "Offer letter",
      truncated: true,
      receivedAt: new Date("2026-12-15T09:00:00Z"),
    })
    expect(out.mails[0].from).toContain("hr@acme.example")
    expect(out.mails[0].text).toContain("pleased to offer")
    expect(out.skipped).toEqual([])
  })

  it("an offer letter with a PDF over the limit is stored with its headers even when no text survives", async () => {
    const withPdf = Buffer.from(
      [
        "From: HR <hr@acme.example>",
        "To: saad+abc123@example.com",
        "Message-ID: <pdf-offer@x>",
        "Subject: Offer of employment",
        "MIME-Version: 1.0",
        'Content-Type: multipart/mixed; boundary="B"',
        "",
        "--B",
        'Content-Type: application/pdf; name="offer.pdf"',
        'Content-Disposition: attachment; filename="offer.pdf"',
        "Content-Transfer-Encoding: base64",
        "",
        Buffer.alloc(30_000, "x").toString("base64"),
        "--B",
        "Content-Type: text/plain",
        "",
        "TEXT-AFTER-THE-PDF",
        "--B--",
        "",
      ].join("\r\n"),
    )
    const f = fakeClient({
      messages: [
        {
          uid: 1,
          size: 1_600_000,
          source: withPdf,
          internalDate: new Date("2026-12-15T09:00:00Z"),
        },
      ],
    })
    const out = await source(f, ENV, { maxMessageBytes: 5_000 }).fetchSince(
      "INBOX",
      0,
    )
    expect(out.skipped).toEqual([])
    expect(out.mails).toHaveLength(1)
    expect(out.mails[0]).toMatchObject({
      messageId: "<pdf-offer@x>",
      subject: "Offer of employment",
      truncated: true,
    })
    expect(out.mails[0].from).toContain("hr@acme.example")
    expect(out.mails[0].text).not.toContain("TEXT-AFTER-THE-PDF")
    expect(JSON.stringify(out)).not.toMatch(/eHh4/)
  })

  it("only a prefix that cannot be parsed at all is skipped, with a code", async () => {
    const f = fakeClient({
      messages: [{ uid: 1, size: 9_000_000, source: mime() }, ok(2)],
    })
    const s = imapSource(ENV, {
      createClient: (() => f.client) as never,
      limits: { maxMessageBytes: 2_000 },
      parse: async (buf: Buffer) => {
        if (buf.toString().includes("m1@acme")) throw new Error("cannot parse")
        return parseRawMessage(buf)
      },
    })
    const out = await s.fetchSince("INBOX", 0)
    expect(out.skipped).toEqual([{ uid: 1, code: "message_unreadable" }])
    expect(out.mails.map((m) => m.uid)).toEqual([2])
  })
})

describe("batches: a small first batch that grows when it was quick", () => {
  const many = (n: number) => Array.from({ length: n }, (_, i) => ok(i + 1))

  it("the first read starts with 25 and goes on to the limit when the first 25 were quick: the newest 100, oldest of them first", async () => {
    const f = fakeClient({ messages: many(300) })
    const out = await source(f).fetchSince("INBOX", 0)
    expect(out.mails).toHaveLength(100)
    expect(out.mails[0].uid).toBe(201)
    expect(out.mails[99].uid).toBe(300)
    const sizeCalls = f.calls.filter((c) => c.name === "fetchAll")
    expect(String(sizeCalls[0].args[0]).split(",")).toHaveLength(25)
    // The first batch was quick: the rest goes in one batch.
    expect(sizeCalls).toHaveLength(2)
    expect(String(sizeCalls[1].args[0]).split(",")).toHaveLength(75)
  })

  it("after a cursor it reads the oldest first and the next run continues from the cursor", async () => {
    const f = fakeClient({ messages: many(300) })
    const out = await source(f).fetchSince("INBOX", 10)
    expect(out.mails[0].uid).toBe(11)
    expect(out.mails).toHaveLength(100)
    expect(out.more).toBe(true)
    expect(out.lastUid).toBe(110)
  })
})

describe("the addresses and the headers that say 'automatic'", () => {
  it("Delivered-To and X-Original-To come FIRST, so 10,000 recipients cannot push the alias out", async () => {
    const recipients = Array.from(
      { length: 10_000 },
      (_, i) => `u${i}@x.com`,
    ).join(", ")
    const p = await parseRawMessage(
      mime({
        to: recipients,
        cc: recipients,
        deliveredTo: "saad+abc123@example.com",
        xOriginalTo: "saad+abc123@example.com",
      }),
    )
    expect(p.to.length).toBeLessThanOrEqual(50)
    expect(p.to.slice(0, 2)).toEqual([
      "saad+abc123@example.com",
      "saad+abc123@example.com",
    ])
  })

  const withHeaders = (extra: string[]) =>
    Buffer.from(
      [
        "From: a@b.com",
        "To: saad+abc123@example.com",
        "Message-ID: <h@x>",
        "Subject: Hi",
        ...extra,
        "",
        "Body",
      ].join("\r\n"),
    )

  it.each([
    ["Auto-Submitted: auto-replied"],
    ["Auto-Submitted: auto-generated"],
    ["X-Autoreply: yes"],
    ["X-Autorespond: yes"],
    ["Precedence: bulk"],
    ["Precedence: list"],
    ["Precedence: junk"],
    ["List-Unsubscribe: <mailto:u@x.com>"],
  ])("%s marks the mail as automatic", async (header) => {
    expect((await parseRawMessage(withHeaders([header]))).auto).toBe(true)
  })

  it("a person's mail is not marked: no such header, Auto-Submitted: no, Precedence: first-class", async () => {
    expect((await parseRawMessage(withHeaders([]))).auto).toBe(false)
    expect(
      (await parseRawMessage(withHeaders(["Auto-Submitted: no"]))).auto,
    ).toBe(false)
    expect(
      (await parseRawMessage(withHeaders(["Precedence: first-class"]))).auto,
    ).toBe(false)
  })

  it("fetchSince passes the mark on, and leaves it off for an ordinary mail", async () => {
    const f = fakeClient({
      messages: [
        {
          uid: 1,
          size: 200,
          source: withHeaders(["Auto-Submitted: auto-replied"]),
        },
        { uid: 2, size: 200, source: mime({ messageId: "<p@x>" }) },
      ],
    })
    const out = await source(f).fetchSince("INBOX", 0)
    expect(out.mails[0].auto).toBe(true)
    expect(out.mails[1]).not.toHaveProperty("auto")
  })
})

describe("folder names", () => {
  it.each([
    "INBOX,Junk Email",
    "INBOX,Bulk",
    "INBOX,Junk",
    "INBOX,Spam",
    "INBOX,[Gmail]/Spam",
    "INBOX,[Google Mail]/Spam",
    "Junk E-mail",
  ])("%s is allowed", (list) => {
    expect(() =>
      source(fakeClient({}), { ...ENV, IMAP_FOLDERS: list }).folders(),
    ).not.toThrow()
  })

  it.each([
    "INBOX,Posta indesiderata",
    "INBOX,[Gmail]/Posta indesiderata",
    "INBOX,Courrier indésirable",
    "INBOX,Sent",
    "INBOX,Bulk Mail",
  ])("%s is refused, loudly", (list) => {
    expect(() =>
      source(fakeClient({}), { ...ENV, IMAP_FOLDERS: list }).folders(),
    ).toThrowError(expect.objectContaining({ code: "imap_folder_not_allowed" }))
  })
})

describe("the settings are checked before anything else (before the lock)", () => {
  it("checkImapSettings throws the coded error for a missing or bad setting, without creating a client", () => {
    expect(() => checkImapSettings(ENV)).not.toThrow()
    expect(() =>
      checkImapSettings({ ...ENV, IMAP_HOST: "" } as NodeJS.ProcessEnv),
    ).toThrowError(expect.objectContaining({ code: "imap_env_missing" }))
    expect(() =>
      checkImapSettings({ ...ENV, IMAP_PORT: "abc" } as NodeJS.ProcessEnv),
    ).toThrowError(expect.objectContaining({ code: "imap_env_invalid" }))
    expect(() =>
      checkImapSettings({ ...ENV, IMAP_FOLDERS: "Sent" } as NodeJS.ProcessEnv),
    ).toThrowError(expect.objectContaining({ code: "imap_folder_not_allowed" }))
  })
})

describe("the client is only ever used through the allowed methods (recording Proxy)", () => {
  it("a whole read touches nothing outside the list, and reads no flag", async () => {
    const f = fakeClient({ messages: [1, 2, 3].map((u) => ok(u)), poison: [2] })
    await source(f).uidValidity("INBOX")
    await source(f).fetchSince("INBOX", 0)
    const touched = new Set(f.accessed)
    for (const p of touched) expect(ALLOWED_PROPERTIES.has(p), p).toBe(true)
    for (const m of MUTATORS) expect(touched.has(m), m).toBe(false)
  })

  it("code that reached for a method outside the list would fail here (the guard itself works)", () => {
    const f = fakeClient({})
    expect(
      () =>
        (f.client as unknown as { messageFlagsAdd: unknown }).messageFlagsAdd,
    ).toThrow(/not allowed/)
    expect(() => (f.client as unknown as { append: unknown }).append).toThrow(
      /not allowed/,
    )
  })
})
