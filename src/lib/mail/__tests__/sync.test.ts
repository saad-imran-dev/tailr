import { beforeEach, describe, expect, it, vi } from "vitest"

// MailSync as an in-memory table with the unique index on folder; recordMail and
// markStale are fakes (their own behaviour is tested in effects.test.ts and,
// against the real database, in scripts/e2e-check.ts).
const { table, prismaMock, effects } = vi.hoisted(() => {
  type Row = {
    id: string
    folder: string
    uidValidity: string
    lastUid: number
    stuckUid?: number
  }
  const table = new Map<string, Row>()
  let n = 0
  const prismaMock = {
    mailSync: {
      findUnique: vi.fn(
        async ({ where }: { where: { folder: string } }) =>
          table.get(where.folder) ?? null,
      ),
      create: vi.fn(async ({ data }: { data: Omit<Row, "id"> }) => {
        if (table.has(data.folder))
          throw Object.assign(new Error("unique"), { code: "P2002" })
        const row = { id: `r${++n}`, stuckUid: 0, ...data }
        table.set(data.folder, row)
        return row
      }),
      updateMany: vi.fn(
        async ({
          where,
          data,
        }: {
          where: { folder: string; uidValidity: { lt: string } | string }
          data: Partial<Row>
        }) => {
          const row = table.get(where.folder)
          if (!row) return { count: 0 }
          // Either "expired" (lt) or "still mine" (the exact token).
          const ok =
            typeof where.uidValidity === "string"
              ? row.uidValidity === where.uidValidity
              : row.uidValidity < where.uidValidity.lt
          if (!ok) return { count: 0 }
          Object.assign(row, data)
          return { count: 1 }
        },
      ),
      upsert: vi.fn(
        async ({
          where,
          create,
          update,
        }: {
          where: { folder: string }
          create: Omit<Row, "id">
          update: Partial<Row>
        }) => {
          const row = table.get(where.folder)
          if (row) return Object.assign(row, update)
          const made = { id: `r${++n}`, stuckUid: 0, ...create }
          table.set(create.folder, made)
          return made
        },
      ),
      deleteMany: vi.fn(
        async ({
          where,
        }: { where: { folder: string; uidValidity: string } }) => {
          const row = table.get(where.folder)
          if (row && row.uidValidity === where.uidValidity) {
            table.delete(where.folder)
            return { count: 1 }
          }
          return { count: 0 }
        },
      ),
    },
  }
  const effects = { recordMail: vi.fn(), markStale: vi.fn() }
  return { table, prismaMock, effects }
})
vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }))
vi.mock("../../prisma", () => ({ prisma: prismaMock }))
vi.mock("../effects", () => effects)

import {
  type FetchResult,
  MailError,
  type MailSource,
  type RawMail,
} from "../imap"
import { formatSummary, syncMailbox } from "../sync"

const NOW = new Date("2026-12-16T12:00:00Z")
const mail = (uid: number, over: Partial<RawMail> = {}): RawMail => ({
  uid,
  messageId: `<m${uid}@x>`,
  receivedAt: new Date("2026-12-15T09:00:00Z"),
  from: "hr@acme.example",
  to: ["saad+abc@example.com"],
  subject: `Subject number ${uid} CONFIDENTIAL`,
  text: `Body of mail ${uid} CONFIDENTIAL`,
  ...over,
})
const result = (
  uids: number[],
  over: Partial<FetchResult> = {},
): FetchResult => ({
  uidValidity: "100",
  mails: uids.map((u) => mail(u)),
  skipped: [],
  lastUid: uids.length > 0 ? Math.max(...uids) : 0,
  more: false,
  ...over,
})
function fakeSource(
  per: Record<
    string,
    {
      validity?: string
      fetch: (last: number) => FetchResult | Promise<FetchResult>
    }
  >,
) {
  const fetchSince = vi.fn(async (folder: string, last: number) =>
    per[folder].fetch(last),
  )
  const uidValidity = vi.fn(
    async (folder: string) => per[folder].validity ?? "100",
  )
  const source: MailSource = {
    folders: () => Object.keys(per),
    uidValidity,
    fetchSince,
  }
  return { source, fetchSince, uidValidity }
}
const stored = (id = "ev1") => ({
  kind: "stored" as const,
  eventId: id,
  applicationId: "app1",
  how: "alias" as const,
  class: "interview_invite" as const,
  confidence: 0.9,
  source: "rules" as const,
  applied: "interview",
  suggested: null,
  firstReply: true,
  lateReply: false,
})
const deps = (source: MailSource, over: Record<string, unknown> = {}) => ({
  source,
  now: () => NOW,
  mailbox: "saad@example.com",
  ...over,
})

beforeEach(() => {
  vi.clearAllMocks()
  table.clear()
  effects.recordMail.mockReset()
  effects.recordMail.mockImplementation(async () => stored())
  effects.markStale.mockReset()
  effects.markStale.mockResolvedValue(0)
})

// Yields to the event loop n times, so that two runs overlap without a clock.
const ticks = async (n: number) => {
  for (let i = 0; i < n; i++) await new Promise((r) => setImmediate(r))
}

describe("the sync loop", () => {
  it("records each message with its folder, the addresses as an array, and the injected clock; then marks stale ones", async () => {
    effects.markStale.mockResolvedValue(2)
    const { source } = fakeSource({ INBOX: { fetch: () => result([1, 2]) } })
    const out = await syncMailbox(deps(source))
    expect(effects.recordMail).toHaveBeenCalledTimes(2)
    const [m, d] = effects.recordMail.mock.calls[0]
    expect(m).toMatchObject({
      messageId: "<m1@x>",
      folder: "INBOX",
      to: ["saad+abc@example.com"],
      subject: expect.stringContaining("Subject number 1"),
    })
    expect(d.mailbox).toBe("saad@example.com")
    expect(d.now()).toEqual(NOW)
    expect(effects.markStale).toHaveBeenCalledWith(NOW)
    expect(out.staleMarked).toBe(2)
  })

  it("counts what happened, and the summary has no mail text", async () => {
    effects.recordMail
      .mockResolvedValueOnce(stored("a"))
      .mockResolvedValueOnce({ kind: "duplicate", eventId: "b" })
      .mockResolvedValueOnce({
        ...stored("c"),
        applicationId: null,
        applied: null,
        suggested: "rejected",
        firstReply: false,
      })
      .mockResolvedValueOnce({ ...stored("d"), applied: null, lateReply: true })
    const { source } = fakeSource({
      INBOX: {
        fetch: () =>
          result([1, 2, 3, 4], {
            skipped: [{ uid: 5, code: "message_too_large" }],
            lastUid: 5,
          }),
      },
    })
    const out = await syncMailbox(deps(source))
    expect(out.folders).toEqual([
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
        unrelated: 0,
        warnings: ["message_too_large"],
        complete: true,
      },
    ])
    expect(JSON.stringify(out)).not.toMatch(/CONFIDENTIAL|hr@acme|saad\+abc/)
    expect(formatSummary(out).join("\n")).not.toMatch(/CONFIDENTIAL|hr@acme/)
    expect(formatSummary(out).join("\n")).toContain("INBOX")
  })

  it("saves the cursor after a folder: the highest UID looked at, skipped ones too, and the validity", async () => {
    const { source } = fakeSource({
      INBOX: {
        fetch: () =>
          result([1, 2], {
            skipped: [{ uid: 3, code: "message_unparsable" }],
            lastUid: 3,
          }),
      },
    })
    await syncMailbox(deps(source))
    expect(table.get("INBOX")).toMatchObject({ uidValidity: "100", lastUid: 3 })
  })

  it("reads from the cursor next time: incremental", async () => {
    table.set("INBOX", {
      id: "r",
      folder: "INBOX",
      uidValidity: "100",
      lastUid: 40,
    })
    const { source, fetchSince } = fakeSource({
      INBOX: { fetch: () => result([41]) },
    })
    await syncMailbox(deps(source))
    expect(fetchSince).toHaveBeenCalledWith("INBOX", 40)
    expect(table.get("INBOX")?.lastUid).toBe(41)
  })

  it("starts from zero when UIDVALIDITY changed, and stores the new number", async () => {
    table.set("INBOX", {
      id: "r",
      folder: "INBOX",
      uidValidity: "100",
      lastUid: 40,
    })
    const { source, fetchSince } = fakeSource({
      INBOX: {
        validity: "200",
        fetch: () => result([1, 2], { uidValidity: "200" }),
      },
    })
    await syncMailbox(deps(source))
    expect(fetchSince).toHaveBeenCalledWith("INBOX", 0)
    expect(table.get("INBOX")).toMatchObject({ uidValidity: "200", lastUid: 2 })
  })

  it("starts from zero the first time a folder is seen", async () => {
    const { source, fetchSince } = fakeSource({
      INBOX: { fetch: () => result([]) },
    })
    await syncMailbox(deps(source))
    expect(fetchSince).toHaveBeenCalledWith("INBOX", 0)
  })

  it("does not move the cursor if the validity changed between the two reads", async () => {
    table.set("INBOX", {
      id: "r",
      folder: "INBOX",
      uidValidity: "100",
      lastUid: 40,
    })
    const { source } = fakeSource({
      INBOX: { fetch: () => result([41], { uidValidity: "999" }) },
    })
    const out = await syncMailbox(deps(source))
    expect(effects.recordMail).not.toHaveBeenCalled()
    expect(table.get("INBOX")).toMatchObject({
      uidValidity: "100",
      lastUid: 40,
    })
    expect(out.folders[0].warnings).toContain("uidvalidity_changed")
    expect(out.folders[0].complete).toBe(false)
  })

  it("stops a folder at a message that could not be stored, and the cursor stays before it", async () => {
    effects.recordMail
      .mockResolvedValueOnce(stored())
      .mockRejectedValueOnce(new Error("database said: secret detail"))
    const { source } = fakeSource({ INBOX: { fetch: () => result([1, 2, 3]) } })
    const out = await syncMailbox(deps(source))
    expect(effects.recordMail).toHaveBeenCalledTimes(2)
    expect(table.get("INBOX")?.lastUid).toBe(1)
    expect(out.folders[0].warnings).toContain("record_failed")
    expect(out.folders[0].complete).toBe(false)
    expect(JSON.stringify(out)).not.toContain("secret detail")
    // The next run starts again at the failed one.
  })

  it("a message with no id is counted as skipped and the cursor goes past it", async () => {
    effects.recordMail.mockResolvedValueOnce({
      kind: "skipped",
      reason: "no_message_id",
    })
    const { source } = fakeSource({ INBOX: { fetch: () => result([1]) } })
    const out = await syncMailbox(deps(source))
    expect(out.folders[0]).toMatchObject({ skipped: 1, stored: 0 })
    expect(out.folders[0].warnings).toContain("no_message_id")
    expect(table.get("INBOX")?.lastUid).toBe(1)
  })

  it("mail that matched nothing and is not job mail is counted as unrelated, not as a warning, and the cursor goes past it", async () => {
    effects.recordMail
      .mockResolvedValueOnce({ kind: "skipped", reason: "skipped_unrelated" })
      .mockResolvedValueOnce({ kind: "skipped", reason: "skipped_unrelated" })
      .mockResolvedValueOnce(stored("c"))
    const { source } = fakeSource({ INBOX: { fetch: () => result([1, 2, 3]) } })
    const out = await syncMailbox(deps(source))
    expect(out.folders[0]).toMatchObject({
      unrelated: 2,
      skipped: 0,
      stored: 1,
      complete: true,
    })
    expect(out.folders[0].warnings).toEqual([])
    expect(table.get("INBOX")?.lastUid).toBe(3)
    expect(formatSummary(out).join("\n")).toContain("2 unrelated")
  })

  it("a mail the effects refuse (bad_mail) is a coded warning, and the folder goes on past it", async () => {
    effects.recordMail
      .mockResolvedValueOnce({ kind: "skipped", reason: "bad_mail" })
      .mockResolvedValueOnce(stored("b"))
    const { source } = fakeSource({ INBOX: { fetch: () => result([1, 2]) } })
    const out = await syncMailbox(deps(source))
    expect(effects.recordMail).toHaveBeenCalledTimes(2)
    expect(out.folders[0]).toMatchObject({
      skipped: 1,
      stored: 1,
      complete: true,
    })
    expect(out.folders[0].warnings).toContain("bad_mail")
    expect(table.get("INBOX")?.lastUid).toBe(2)
  })

  it.each(["imap_timeout", "imap_read_failed", "imap_connection_lost"])(
    "a folder read that fails with %s (not a connect or login failure) is a folder warning: the other folder and markStale still run",
    async (code) => {
      table.set("INBOX", {
        id: "r",
        folder: "INBOX",
        uidValidity: "100",
        lastUid: 40,
      })
      const { source } = fakeSource({
        INBOX: {
          fetch: () => {
            throw new MailError(code)
          },
        },
        Spam: { fetch: () => result([1]) },
      })
      effects.markStale.mockResolvedValue(3)
      const out = await syncMailbox(deps(source))
      expect(out.folders[0]).toMatchObject({ folder: "INBOX", complete: false })
      expect(out.folders[0].warnings).toEqual([code])
      expect(out.folders[1]).toMatchObject({
        folder: "Spam",
        stored: 1,
        complete: true,
      })
      expect(out.staleMarked).toBe(3)
      // The cursor of the folder that failed did not move.
      expect(table.get("INBOX")?.lastUid).toBe(40)
      expect(table.has("__sync_lock__")).toBe(false)
    },
  )

  it.each(["imap_auth_failed", "imap_connect_failed", "imap_tls_failed"])(
    "%s is still fatal: the run ends with its code",
    async (code) => {
      const { source } = fakeSource({
        INBOX: {
          fetch: () => {
            throw new MailError(code)
          },
        },
        Spam: { fetch: () => result([1]) },
      })
      await expect(syncMailbox(deps(source))).rejects.toMatchObject({ code })
      expect(effects.markStale).not.toHaveBeenCalled()
      expect(table.has("__sync_lock__")).toBe(false)
    },
  )

  it("a folder that could not even be opened (its first connection) with a timeout is fatal: the server is not answering at all", async () => {
    const { source, uidValidity } = fakeSource({
      INBOX: { fetch: () => result([1]) },
    })
    uidValidity.mockRejectedValueOnce(new MailError("imap_timeout"))
    await expect(syncMailbox(deps(source))).rejects.toMatchObject({
      code: "imap_timeout",
    })
  })

  it("keeps going with the next folder when one is not on the server", async () => {
    const { source } = fakeSource({
      INBOX: { fetch: () => result([1]) },
      Spam: {
        fetch: () => {
          throw new MailError("imap_folder_unavailable")
        },
      },
    })
    const out = await syncMailbox(deps(source))
    expect(out.folders.map((f) => [f.folder, f.warnings])).toEqual([
      ["INBOX", []],
      ["Spam", ["imap_folder_unavailable"]],
    ])
    expect(table.get("INBOX")?.lastUid).toBe(1)
  })

  it("a connection or login failure is thrown as its code, and the lock is released", async () => {
    const { source } = fakeSource({
      INBOX: {
        fetch: () => {
          throw new MailError("imap_auth_failed")
        },
      },
    })
    await expect(syncMailbox(deps(source))).rejects.toMatchObject({
      code: "imap_auth_failed",
    })
    expect(table.size).toBe(0)
  })

  it("any other failure is a coded sync_failed with none of its text", async () => {
    const { source } = fakeSource({
      INBOX: {
        fetch: () => {
          throw new Error("boom password=hunter2")
        },
      },
    })
    const err = await syncMailbox(deps(source)).catch((e) => e)
    expect(err).toMatchObject({ code: "sync_failed" })
    expect(String(err.message)).not.toContain("hunter2")
    expect(table.size).toBe(0)
  })

  it("stops between messages when the overall time is up, with a warning, and the cursor stays where it got to", async () => {
    let t = NOW.getTime()
    const clock = () => new Date(t)
    effects.recordMail.mockImplementation(async () => {
      t += 100_000
      return stored()
    })
    const { source } = fakeSource({
      INBOX: { fetch: () => result([1, 2, 3, 4]) },
    })
    const out = await syncMailbox(
      deps(source, { now: clock, limits: { overallMs: 150_000 } }),
    )
    expect(effects.recordMail.mock.calls.length).toBeLessThan(4)
    expect(out.folders[0].warnings).toContain("sync_deadline")
    expect(out.folders[0].complete).toBe(false)
    expect(table.get("INBOX")?.lastUid).toBe(
      effects.recordMail.mock.calls.length,
    )
  })
})

describe("before anything is touched", () => {
  it("a missing APPLICATION_MAILBOX is a coded error and the source is never used", async () => {
    const { source, uidValidity, fetchSince } = fakeSource({
      INBOX: { fetch: () => result([]) },
    })
    await expect(
      syncMailbox({ source, now: () => NOW, mailbox: "" }),
    ).rejects.toMatchObject({
      code: "mailbox_env_missing",
      message: expect.stringContaining("APPLICATION_MAILBOX"),
    })
    expect(uidValidity).not.toHaveBeenCalled()
    expect(fetchSince).not.toHaveBeenCalled()
    expect(table.size).toBe(0)
  })

  it("with no source given, the mailbox settings come from the env passed in: missing ones are coded", async () => {
    await expect(
      syncMailbox({
        env: {
          APPLICATION_MAILBOX: "saad@example.com",
        } as unknown as NodeJS.ProcessEnv,
        now: () => NOW,
      }),
    ).rejects.toMatchObject({ code: "imap_env_missing" })
    expect(table.size).toBe(0)
  })

  it("the settings are checked BEFORE the lock: a missing one touches the database not at all", async () => {
    await expect(
      syncMailbox({
        env: {
          APPLICATION_MAILBOX: "saad@example.com",
          IMAP_USER: "u",
          IMAP_PASSWORD: "p",
        } as unknown as NodeJS.ProcessEnv,
        now: () => NOW,
      }),
    ).rejects.toMatchObject({ code: "imap_env_missing" })
    for (const fn of Object.values(prismaMock.mailSync)) {
      expect(fn).not.toHaveBeenCalled()
    }
    await expect(
      syncMailbox({
        env: {
          APPLICATION_MAILBOX: "saad@example.com",
          IMAP_HOST: "h",
          IMAP_USER: "u",
          IMAP_PASSWORD: "p",
          IMAP_FOLDERS: "Sent",
        } as unknown as NodeJS.ProcessEnv,
        now: () => NOW,
      }),
    ).rejects.toMatchObject({ code: "imap_folder_not_allowed" })
    expect(prismaMock.mailSync.create).not.toHaveBeenCalled()
  })
})

describe("one sync at a time", () => {
  it("a second run while the first is going is refused, and the first is not disturbed", async () => {
    let release: (r: FetchResult) => void = () => {}
    const gate = new Promise<FetchResult>((r) => {
      release = r
    })
    const slow = fakeSource({ INBOX: { fetch: () => gate } })
    const first = syncMailbox(deps(slow.source))
    await ticks(10)
    const other = fakeSource({ INBOX: { fetch: () => result([9]) } })
    await expect(syncMailbox(deps(other.source))).rejects.toMatchObject({
      code: "sync_busy",
    })
    expect(other.uidValidity).not.toHaveBeenCalled()
    release(result([1]))
    await first
    // Released: the next one runs.
    await expect(syncMailbox(deps(other.source))).resolves.toBeDefined()
    expect(table.has("__sync_lock__")).toBe(false)
  })

  it("two at the same moment: exactly one runs", async () => {
    const a = fakeSource({
      INBOX: {
        fetch: async () => {
          await ticks(5)
          return result([1])
        },
      },
    })
    const b = fakeSource({
      INBOX: {
        fetch: async () => {
          await ticks(5)
          return result([1])
        },
      },
    })
    const out = await Promise.allSettled([
      syncMailbox(deps(a.source)),
      syncMailbox(deps(b.source)),
    ])
    expect(out.map((o) => o.status).sort()).toEqual(["fulfilled", "rejected"])
  })

  it("a lock left by a crashed run is taken over once it has expired, and not before", async () => {
    const live = new Date(NOW.getTime() + 60_000).toISOString()
    table.set("__sync_lock__", {
      id: "l",
      folder: "__sync_lock__",
      uidValidity: `${live}|x`,
      lastUid: 0,
    })
    const { source } = fakeSource({ INBOX: { fetch: () => result([]) } })
    await expect(syncMailbox(deps(source))).rejects.toMatchObject({
      code: "sync_busy",
    })
    const old = new Date(NOW.getTime() - 60_000).toISOString()
    table.set("__sync_lock__", {
      id: "l",
      folder: "__sync_lock__",
      uidValidity: `${old}|x`,
      lastUid: 0,
    })
    await expect(syncMailbox(deps(source))).resolves.toBeDefined()
    expect(table.has("__sync_lock__")).toBe(false)
  })

  it("the lock is released when the run fails", async () => {
    effects.markStale.mockRejectedValueOnce(new Error("db down"))
    const { source } = fakeSource({ INBOX: { fetch: () => result([]) } })
    await expect(syncMailbox(deps(source))).rejects.toMatchObject({
      code: "sync_failed",
    })
    expect(table.has("__sync_lock__")).toBe(false)
  })

  it("never lets the lock row be used as a folder", async () => {
    const { source } = fakeSource({ INBOX: { fetch: () => result([]) } })
    await syncMailbox(deps(source))
    expect([...table.keys()]).not.toContain("__sync_lock__")
  })
})

describe("the lock lasts, and is kept alive while the run goes on", () => {
  const expiryOf = () => {
    const row = table.get("__sync_lock__")
    return row ? Date.parse(row.uidValidity.split("|")[0]) : Number.NaN
  }

  it("the lock is good for 10 minutes", async () => {
    let seen = Number.NaN
    const { source } = fakeSource({
      INBOX: {
        fetch: () => {
          seen = expiryOf()
          return result([])
        },
      },
    })
    await syncMailbox(deps(source))
    expect(seen - NOW.getTime()).toBe(10 * 60_000)
  })

  it("it is renewed before each message, so a long run keeps it", async () => {
    let t = NOW.getTime()
    const clock = () => new Date(t)
    const expiries: number[] = []
    effects.recordMail.mockImplementation(async () => {
      expiries.push(expiryOf())
      t += 100_000
      return stored()
    })
    const { source } = fakeSource({ INBOX: { fetch: () => result([1, 2, 3]) } })
    await syncMailbox(
      deps(source, { now: clock, limits: { overallMs: 10_000_000 } }),
    )
    expect(expiries).toHaveLength(3)
    expect(expiries[1]).toBeGreaterThan(expiries[0])
    expect(expiries[2]).toBeGreaterThan(expiries[1])
    expect(table.has("__sync_lock__")).toBe(false)
  })

  it("if the lock was taken over in the meantime, the run stops at once and does not touch the other run's lock", async () => {
    effects.recordMail.mockImplementation(async () => {
      // Someone else holds it now.
      table.set("__sync_lock__", {
        id: "l",
        folder: "__sync_lock__",
        uidValidity: `${new Date(NOW.getTime() + 600_000).toISOString()}|other`,
        lastUid: 0,
      })
      return stored()
    })
    const { source } = fakeSource({ INBOX: { fetch: () => result([1, 2, 3]) } })
    const out = await syncMailbox(deps(source))
    expect(effects.recordMail).toHaveBeenCalledTimes(1)
    expect(out.folders[0].warnings).toContain("lock_lost")
    expect(out.folders[0].complete).toBe(false)
    expect(table.get("INBOX")?.lastUid).toBe(1)
    // The other run's lock is still there: ours was not released over it.
    expect(table.get("__sync_lock__")?.uidValidity).toMatch(/\|other$/)
    expect(effects.markStale).not.toHaveBeenCalled()
  })
})

describe("what the source passes on", () => {
  it("an automatic or bulk mark reaches recordMail, and a plain mail has none", async () => {
    const { source } = fakeSource({
      INBOX: {
        fetch: () => ({
          ...result([1, 2]),
          mails: [{ ...mail(1), auto: true as const }, mail(2)],
        }),
      },
    })
    await syncMailbox(deps(source))
    expect(effects.recordMail.mock.calls[0][0]).toMatchObject({ auto: true })
    expect(effects.recordMail.mock.calls[1][0].auto).toBeUndefined()
  })

  it("a read that stopped early still has its messages stored and the cursor after them; the code is a warning, and more is waiting", async () => {
    const { source } = fakeSource({
      INBOX: {
        fetch: () => ({
          ...result([1, 2]),
          more: true,
          warning: "imap_connection_lost",
        }),
      },
    })
    const out = await syncMailbox(deps(source))
    expect(effects.recordMail).toHaveBeenCalledTimes(2)
    expect(out.folders[0].warnings).toContain("imap_connection_lost")
    expect(out.folders[0].complete).toBe(false)
    expect(table.get("INBOX")).toMatchObject({ lastUid: 2, uidValidity: "100" })
    // And the next folder and the stale pass still run.
    expect(effects.markStale).toHaveBeenCalled()
  })

  it("a message skipped because the server could not give it moves the cursor past it", async () => {
    const { source } = fakeSource({
      INBOX: {
        fetch: () =>
          result([1, 3], {
            skipped: [{ uid: 2, code: "message_fetch_failed" }],
            lastUid: 3,
          }),
      },
    })
    const out = await syncMailbox(deps(source))
    expect(out.folders[0].warnings).toContain("message_fetch_failed")
    expect(table.get("INBOX")?.lastUid).toBe(3)
  })
})

describe("a folder stopped twice on the same first UID goes past it (m-4)", () => {
  const stop = (uid: number) => () => {
    throw new MailError("imap_read_failed", undefined, uid)
  }

  it("the first stop is a warning and is remembered; the second stop on the same UID is read again with that UID skipped", async () => {
    effects.recordMail.mockResolvedValue({
      kind: "stored",
      applicationId: null,
      applied: null,
      suggested: null,
      lateReply: false,
    })
    table.set("INBOX", {
      id: "r0",
      folder: "INBOX",
      uidValidity: "100",
      lastUid: 10,
      stuckUid: 0,
    })
    const first = fakeSource({ INBOX: { fetch: stop(11) } })
    const out1 = await syncMailbox({
      source: first.source,
      now: () => NOW,
      mailbox: "saad@example.com",
    })
    expect(out1.folders[0].warnings).toContain("imap_read_failed")
    expect(table.get("INBOX")).toMatchObject({ lastUid: 10, stuckUid: 11 })

    const calls: unknown[][] = []
    const second = fakeSource({
      INBOX: {
        fetch: () =>
          result([12], {
            skipped: [{ uid: 11, code: "message_fetch_failed" }],
          }),
      },
    })
    second.fetchSince.mockImplementationOnce(async (...a: unknown[]) => {
      calls.push(a)
      throw new MailError("imap_read_failed", undefined, 11)
    })
    const out2 = await syncMailbox({
      source: second.source,
      now: () => NOW,
      mailbox: "saad@example.com",
    })
    expect(second.fetchSince).toHaveBeenNthCalledWith(2, "INBOX", 10, {
      skipUids: [11],
    })
    expect(out2.folders[0].skipped).toBeGreaterThanOrEqual(1)
    expect(out2.folders[0].warnings).toContain("message_fetch_failed")
    expect(table.get("INBOX")).toMatchObject({ lastUid: 12, stuckUid: 0 })
  })

  it("a stop on a DIFFERENT UID is only remembered, nothing is skipped", async () => {
    table.set("INBOX", {
      id: "r0",
      folder: "INBOX",
      uidValidity: "100",
      lastUid: 10,
      stuckUid: 11,
    })
    const s = fakeSource({ INBOX: { fetch: stop(14) } })
    await syncMailbox({
      source: s.source,
      now: () => NOW,
      mailbox: "saad@example.com",
    })
    expect(s.fetchSince).toHaveBeenCalledTimes(1)
    expect(table.get("INBOX")).toMatchObject({ lastUid: 10, stuckUid: 14 })
  })

  it("a good read forgets the remembered UID", async () => {
    table.set("INBOX", {
      id: "r0",
      folder: "INBOX",
      uidValidity: "100",
      lastUid: 10,
      stuckUid: 11,
    })
    effects.recordMail.mockResolvedValue({
      kind: "stored",
      applicationId: null,
      applied: null,
      suggested: null,
      lateReply: false,
    })
    const s = fakeSource({ INBOX: { fetch: () => result([11]) } })
    await syncMailbox({
      source: s.source,
      now: () => NOW,
      mailbox: "saad@example.com",
    })
    expect(table.get("INBOX")?.stuckUid).toBe(0)
  })

  it("a changed validity number forgets it: the old UID means nothing", async () => {
    table.set("INBOX", {
      id: "r0",
      folder: "INBOX",
      uidValidity: "99",
      lastUid: 10,
      stuckUid: 11,
    })
    const s = fakeSource({ INBOX: { fetch: stop(11) } })
    await syncMailbox({
      source: s.source,
      now: () => NOW,
      mailbox: "saad@example.com",
    })
    expect(s.fetchSince).toHaveBeenCalledTimes(1)
  })
})
