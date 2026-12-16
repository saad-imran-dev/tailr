import { randomUUID } from "node:crypto"
import { prisma } from "../prisma"
import type { classifyMail } from "./classify"
import { markStale, recordMail } from "./effects"
import {
  MailError,
  type MailSource,
  checkImapSettings,
  imapSource,
} from "./imap"

// One pass over the mailbox: for each folder, read what is new since the cursor
// (through a MailSource, which can only read), hand each message to recordMail,
// then save the cursor. The result is counts and codes: no mail text.

export const SYNC_LIMITS = {
  // The whole run, checked between messages.
  overallMs: 180_000,
  // How long a lock holds if its run dies without releasing it. A live run
  // renews it before every message, so this only has to cover one message.
  lockTtlMs: 600_000,
}

// One row of MailSync holds the lock, so the CLI and the route (two processes)
// exclude each other through the database. Its "folder" cannot be a real folder
// name, and its validity column holds "<expiry ISO time>|<token>".
const LOCK_FOLDER = "__sync_lock__"

export type FolderSummary = {
  folder: string
  fetched: number
  stored: number
  duplicates: number
  matched: number
  unmatched: number
  applied: number
  suggested: number
  lateReplies: number
  skipped: number
  // Mail that matched no packet and that no rule calls job mail: not read by a
  // model, not stored.
  unrelated: number
  // Codes only, each once.
  warnings: string[]
  // False when something stopped the folder before its last message.
  complete: boolean
}

export type SyncSummary = { folders: FolderSummary[]; staleMarked: number }

export type SyncDeps = {
  source?: MailSource
  // Needed when no source is given (imapSource reads its settings from it) and
  // for APPLICATION_MAILBOX when no mailbox is given. The caller passes it: this
  // file does not read the process environment.
  env?: NodeJS.ProcessEnv
  classify?: typeof classifyMail
  now?: () => Date
  mailbox?: string
  limits?: Partial<typeof SYNC_LIMITS>
}

// Failures that end the whole run (nothing else can work either).
const FATAL_CODES = new Set([
  "imap_auth_failed",
  "imap_connect_failed",
  "imap_tls_failed",
  "imap_env_missing",
  "imap_env_invalid",
  "imap_folder_not_allowed",
])

const isUniqueViolation = (err: unknown) =>
  (err as { code?: string } | null)?.code === "P2002"

type HeldLock = { token: string; uuid: string }

const lockToken = (now: Date, ttlMs: number, uuid: string) =>
  `${new Date(now.getTime() + ttlMs).toISOString()}|${uuid}`

async function acquireLock(now: Date, ttlMs: number): Promise<HeldLock | null> {
  const uuid = randomUUID()
  const token = lockToken(now, ttlMs, uuid)
  // An expired lock is taken over in one statement; otherwise the row is
  // created, and a unique violation means someone holds it.
  const taken = await prisma.mailSync.updateMany({
    where: { folder: LOCK_FOLDER, uidValidity: { lt: now.toISOString() } },
    data: { uidValidity: token },
  })
  if (taken.count === 1) return { token, uuid }
  try {
    await prisma.mailSync.create({
      data: { folder: LOCK_FOLDER, uidValidity: token, lastUid: 0 },
    })
    return { token, uuid }
  } catch (err) {
    if (isUniqueViolation(err)) return null
    throw err
  }
}

// Renews the lock while it is still ours (the row still holds our token). False
// means someone else holds it now.
async function refreshLock(
  held: HeldLock,
  now: Date,
  ttlMs: number,
): Promise<boolean> {
  const next = lockToken(now, ttlMs, held.uuid)
  const { count } = await prisma.mailSync.updateMany({
    where: { folder: LOCK_FOLDER, uidValidity: held.token },
    data: { uidValidity: next },
  })
  if (count === 1) held.token = next
  return count === 1
}

const releaseLock = (held: HeldLock) =>
  prisma.mailSync
    .deleteMany({ where: { folder: LOCK_FOLDER, uidValidity: held.token } })
    .catch(() => {})

const empty = (folder: string): FolderSummary => ({
  folder,
  fetched: 0,
  stored: 0,
  duplicates: 0,
  matched: 0,
  unmatched: 0,
  applied: 0,
  suggested: 0,
  lateReplies: 0,
  skipped: 0,
  unrelated: 0,
  warnings: [],
  complete: true,
})

export async function syncMailbox(deps: SyncDeps = {}): Promise<SyncSummary> {
  const now = deps.now ?? (() => new Date())
  const limits = { ...SYNC_LIMITS, ...deps.limits }
  const mailbox = deps.mailbox ?? deps.env?.APPLICATION_MAILBOX ?? ""
  if (!mailbox.trim()) {
    throw new MailError(
      "mailbox_env_missing",
      'Set APPLICATION_MAILBOX in .env (see the README, "Mail tracking")',
    )
  }
  if (!deps.source && !deps.env) {
    throw new MailError(
      "imap_env_missing",
      'Set IMAP_HOST, IMAP_USER and IMAP_PASSWORD in .env (see the README, "Mail tracking")',
    )
  }
  // The settings are checked before the lock is taken: a missing one must not
  // touch the database.
  if (!deps.source) checkImapSettings(deps.env as NodeJS.ProcessEnv)
  const source = deps.source ?? imapSource(deps.env as NodeJS.ProcessEnv)

  const lock = await acquireLock(now(), limits.lockTtlMs)
  if (!lock) throw new MailError("sync_busy", "Another mail sync is running")
  try {
    return await run(source, { ...deps, mailbox }, now, limits.overallMs, () =>
      refreshLock(lock, now(), limits.lockTtlMs),
    )
  } catch (err) {
    // Never the text of whatever failed: it can carry connection details.
    throw err instanceof MailError ? err : new MailError("sync_failed")
  } finally {
    await releaseLock(lock)
  }
}

async function run(
  source: MailSource,
  deps: SyncDeps & { mailbox: string },
  now: () => Date,
  overallMs: number,
  // Renews the lock: false when it is no longer ours.
  refresh: () => Promise<boolean>,
): Promise<SyncSummary> {
  const startedAt = now().getTime()
  const overtime = () => now().getTime() - startedAt > overallMs
  const folders: FolderSummary[] = []
  let timedOut = false
  let lost = false

  for (const folder of source.folders()) {
    const sum = empty(folder)
    folders.push(sum)
    const warn = (code: string) => {
      if (!sum.warnings.includes(code)) sum.warnings.push(code)
    }
    if (lost) {
      warn("lock_lost")
      sum.complete = false
      continue
    }
    if (timedOut || overtime()) {
      timedOut = true
      warn("sync_deadline")
      sum.complete = false
      continue
    }
    if (!(await refresh())) {
      lost = true
      warn("lock_lost")
      sum.complete = false
      continue
    }
    try {
      const row = await prisma.mailSync.findUnique({ where: { folder } })
      const validity = await source.uidValidity(folder)
      // A new validity number means the old UIDs mean nothing: start again
      // (the read takes the newest messages, so this is bounded).
      const from = !row || row.uidValidity !== validity ? 0 : row.lastUid
      let found: Awaited<ReturnType<MailSource["fetchSince"]>>
      // The UID this folder was stopped on last time, if the cursor is still the
      // same one (a new validity number means the UIDs mean nothing).
      const stuck = row && row.uidValidity === validity ? row.stuckUid : 0
      try {
        try {
          found = await source.fetchSince(folder, from)
        } catch (first) {
          // Stopped by refused messages on the same first UID as last time: that
          // message is the problem. It is skipped, once, and the read goes on.
          if (
            first instanceof MailError &&
            first.code === "imap_read_failed" &&
            first.uid !== undefined &&
            first.uid === stuck
          ) {
            found = await source.fetchSince(folder, from, {
              skipUids: [first.uid],
            })
          } else {
            if (
              first instanceof MailError &&
              first.code === "imap_read_failed" &&
              first.uid !== undefined
            ) {
              // The first stop: remembered, so a second one on it is recognised.
              await prisma.mailSync.upsert({
                where: { folder },
                create: {
                  folder,
                  uidValidity: validity,
                  lastUid: from,
                  stuckUid: first.uid,
                },
                update: { uidValidity: validity, stuckUid: first.uid },
              })
            }
            throw first
          }
        }
      } catch (err) {
        // A read that fails after the folder was opened (a timeout, a dropped
        // connection, a refusal) is this folder's warning: the other folder and
        // the stale pass still run, and the cursor stays. A failed connection or
        // login is not: it ends the run.
        if (err instanceof MailError && !FATAL_CODES.has(err.code)) {
          warn(err.code)
          sum.complete = false
          continue
        }
        throw err
      }
      if (found.uidValidity !== validity) {
        warn("uidvalidity_changed")
        sum.complete = false
        continue
      }
      sum.fetched = found.mails.length
      // The read stopped early (a timeout, a dropped connection): what it got is
      // stored below, the cursor goes to the last message dealt with, and the
      // rest waits for the next run.
      if (found.warning) {
        warn(found.warning)
        sum.complete = false
      }

      const items = [
        ...found.mails.map((mail) => ({ uid: mail.uid, mail })),
        ...found.skipped.map((s) => ({ uid: s.uid, code: s.code })),
      ].sort((a, b) => a.uid - b.uid)

      let cursor = from
      for (const item of items) {
        if (overtime()) {
          timedOut = true
          warn("sync_deadline")
          sum.complete = false
          break
        }
        // Renewed before every message: a long run keeps its lock, and a run that
        // lost it stops at once.
        if (!(await refresh())) {
          lost = true
          warn("lock_lost")
          sum.complete = false
          break
        }
        if ("code" in item) {
          sum.skipped++
          warn(item.code)
          cursor = item.uid
          continue
        }
        const { mail } = item
        let out: Awaited<ReturnType<typeof recordMail>>
        try {
          out = await recordMail(
            {
              messageId: mail.messageId,
              folder,
              receivedAt: mail.receivedAt,
              from: mail.from,
              to: mail.to,
              subject: mail.subject,
              text: mail.text,
              ...(mail.auto ? { auto: true } : {}),
            },
            { classify: deps.classify, now, mailbox: deps.mailbox },
          )
        } catch {
          // The cursor stays before this message: the next run tries it again.
          warn("record_failed")
          sum.complete = false
          break
        }
        if (out.kind === "skipped" && out.reason === "skipped_unrelated") {
          sum.unrelated++
        } else if (out.kind === "skipped") {
          sum.skipped++
          warn(out.reason)
        } else if (out.kind === "duplicate") {
          sum.duplicates++
        } else {
          sum.stored++
          if (out.applicationId) sum.matched++
          else sum.unmatched++
          if (out.applied !== null) sum.applied++
          if (out.suggested !== null) sum.suggested++
          if (out.lateReply) sum.lateReplies++
        }
        cursor = item.uid
      }
      if (sum.complete) cursor = Math.max(cursor, found.lastUid)
      if (sum.complete && found.more) warn("more_waiting")
      await prisma.mailSync.upsert({
        where: { folder },
        create: { folder, uidValidity: validity, lastUid: cursor },
        update: { uidValidity: validity, lastUid: cursor, stuckUid: 0 },
      })
    } catch (err) {
      // A folder the server does not have is a warning; a failed connection or
      // login is not, and ends the run.
      if (err instanceof MailError && err.code === "imap_folder_unavailable") {
        warn(err.code)
        sum.complete = false
        continue
      }
      throw err
    }
  }
  // A run that lost its lock does nothing more.
  return { folders, staleMarked: lost ? 0 : await markStale(now()) }
}

// The lines the command prints: counts and codes, never mail text.
export function formatSummary(summary: SyncSummary): string[] {
  const lines = summary.folders.map((f) => {
    const parts = [
      `${f.fetched} read`,
      `${f.stored} stored`,
      `${f.duplicates} already known`,
      `${f.matched} matched`,
      `${f.unmatched} not matched`,
      `${f.applied} status changed`,
      `${f.suggested} suggested`,
      `${f.lateReplies} late replies`,
      `${f.skipped} skipped`,
      `${f.unrelated} unrelated`,
    ]
    const tail = f.warnings.length > 0 ? ` [${f.warnings.join(", ")}]` : ""
    return `${f.folder}: ${parts.join(", ")}${f.complete ? "" : " (not finished)"}${tail}`
  })
  lines.push(`No response: ${summary.staleMarked} marked`)
  return lines
}
