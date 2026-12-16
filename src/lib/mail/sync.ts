import { randomUUID } from "node:crypto"
import { prisma } from "../prisma"
import type { classifyMail } from "./classify"
import { markStale, recordMail } from "./effects"
import { MailError, type MailSource, imapSource } from "./imap"

// One pass over the mailbox: for each folder, read what is new since the cursor
// (through a MailSource, which can only read), hand each message to recordMail,
// then save the cursor. The result is counts and codes: no mail text.

export const SYNC_LIMITS = {
  // The whole run, checked between messages.
  overallMs: 180_000,
  // How long a lock holds if its run dies without releasing it.
  lockTtlMs: 300_000,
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

const isUniqueViolation = (err: unknown) =>
  (err as { code?: string } | null)?.code === "P2002"

async function acquireLock(now: Date, ttlMs: number): Promise<string | null> {
  const token = `${new Date(now.getTime() + ttlMs).toISOString()}|${randomUUID()}`
  // An expired lock is taken over in one statement; otherwise the row is
  // created, and a unique violation means someone holds it.
  const taken = await prisma.mailSync.updateMany({
    where: { folder: LOCK_FOLDER, uidValidity: { lt: now.toISOString() } },
    data: { uidValidity: token },
  })
  if (taken.count === 1) return token
  try {
    await prisma.mailSync.create({
      data: { folder: LOCK_FOLDER, uidValidity: token, lastUid: 0 },
    })
    return token
  } catch (err) {
    if (isUniqueViolation(err)) return null
    throw err
  }
}

const releaseLock = (token: string) =>
  prisma.mailSync
    .deleteMany({ where: { folder: LOCK_FOLDER, uidValidity: token } })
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
  const source = deps.source ?? imapSource(deps.env as NodeJS.ProcessEnv)

  const token = await acquireLock(now(), limits.lockTtlMs)
  if (!token) throw new MailError("sync_busy", "Another mail sync is running")
  try {
    return await run(source, { ...deps, mailbox }, now, limits.overallMs)
  } catch (err) {
    // Never the text of whatever failed: it can carry connection details.
    throw err instanceof MailError ? err : new MailError("sync_failed")
  } finally {
    await releaseLock(token)
  }
}

async function run(
  source: MailSource,
  deps: SyncDeps & { mailbox: string },
  now: () => Date,
  overallMs: number,
): Promise<SyncSummary> {
  const startedAt = now().getTime()
  const overtime = () => now().getTime() - startedAt > overallMs
  const folders: FolderSummary[] = []
  let timedOut = false

  for (const folder of source.folders()) {
    const sum = empty(folder)
    folders.push(sum)
    const warn = (code: string) => {
      if (!sum.warnings.includes(code)) sum.warnings.push(code)
    }
    if (timedOut || overtime()) {
      timedOut = true
      warn("sync_deadline")
      sum.complete = false
      continue
    }
    try {
      const row = await prisma.mailSync.findUnique({ where: { folder } })
      const validity = await source.uidValidity(folder)
      // A new validity number means the old UIDs mean nothing: start again
      // (the read takes the newest messages, so this is bounded).
      const from = !row || row.uidValidity !== validity ? 0 : row.lastUid
      const found = await source.fetchSince(folder, from)
      if (found.uidValidity !== validity) {
        warn("uidvalidity_changed")
        sum.complete = false
        continue
      }
      sum.fetched = found.mails.length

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
        update: { uidValidity: validity, lastUid: cursor },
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
  return { folders, staleMarked: await markStale(now()) }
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
