import { MAIL_CLASSES, type MailClass } from "@/lib/mail/classify"
import {
  classSource,
  effectiveStatus,
  isReply,
  nextStatus,
} from "@/lib/mail/status"

// What the inbox shows, as plain data and pure functions, so the part that
// decides what is on the page is tested without a browser. Everything that
// comes from a mail (sender, subject, snippet) is text and stays text: the page
// renders it as React text, never as markup, and never turns it into a link.

const DAY_MS = 86_400_000
const WINDOW_DAYS = 30
const RECENT_COUNT = 50
const MAX_TEXT = 300

export type EventRow = {
  id: string
  receivedAt: string
  from: string
  subject: string
  snippet: string
  class: MailClass
  confidence: number
  // Where the class came from (see classSource): a model's is a guess.
  source: "rules" | "llm" | "none"
  applicationId: string | null
  company: string | null
  title: string | null
  matchedBy: string
  conflict: boolean
  effect: string
  suggestedStatus: string | null
  resolution: string
  applicationStatus: string | null
  // The owner has marked the packet applied.
  applied: boolean
  // A reply the alias found for a packet that is marked no_response.
  lateReply: boolean
  // A pending suggestion whose target is still above the packet's status now.
  canAccept: boolean
  // No packet yet: the owner can pick one.
  canAssign: boolean
}

type RawEvent = {
  id: string
  receivedAt: Date
  fromAddr: unknown
  subject: unknown
  snippet: unknown
  class: unknown
  confidence: unknown
  applicationId: string | null
  matchedBy: unknown
  conflict: unknown
  effect: unknown
  suggestedStatus: unknown
  resolution: unknown
  application: {
    status: string
    appliedAt: Date | null
    manualStatusAt: Date | null
    job: { company: string; title: string }
  } | null
}

function text(value: unknown): string {
  if (typeof value !== "string") return ""
  const cut = value.slice(0, MAX_TEXT)
  const last = cut.charCodeAt(cut.length - 1)
  // Never end on half of a surrogate pair.
  return last >= 0xd800 && last <= 0xdbff ? cut.slice(0, -1) : cut
}

const isClass = (c: unknown): c is MailClass =>
  typeof c === "string" && (MAIL_CLASSES as readonly string[]).includes(c)

// One stored event, with its packet, as the row the page shows.
export function toEventRow(event: RawEvent, _nowMs: number): EventRow {
  const cls: MailClass = isClass(event.class) ? event.class : "other"
  const app = event.application
  const manual = app ? app.manualStatusAt !== null : false
  const effective = app ? effectiveStatus(app.status, manual) : null
  const pending = event.effect === "suggested" && event.resolution === "pending"
  return {
    id: event.id,
    receivedAt: event.receivedAt.toISOString(),
    from: text(event.fromAddr),
    subject: text(event.subject),
    snippet: text(event.snippet),
    class: cls,
    confidence: typeof event.confidence === "number" ? event.confidence : 0,
    source: classSource(event.confidence),
    applicationId: event.applicationId,
    company: app?.job.company ?? null,
    title: app?.job.title ?? null,
    matchedBy: text(event.matchedBy) || "none",
    conflict: event.conflict === true,
    effect: text(event.effect) || "none",
    suggestedStatus: event.suggestedStatus ? text(event.suggestedStatus) : null,
    resolution: text(event.resolution) || "none",
    applicationStatus: app?.status ?? null,
    applied: app?.appliedAt != null,
    lateReply:
      // Stored as "late" when the owner's own no_response or withdrawn could not
      // act on it, or: an alias-found reply on a packet marked no_response.
      event.effect === "late" ||
      (app?.status === "no_response" &&
        event.matchedBy === "alias" &&
        isReply(cls)),
    // Never a suggestion whose target is not above the packet's status now.
    canAccept:
      pending && effective !== null && nextStatus(effective, cls) !== effective,
    canAssign: event.applicationId === null,
  }
}

export type InboxGroups = {
  top: EventRow[]
  suggestions: EventRow[]
  priority: EventRow[]
  notApplied: EventRow[]
  unmatched: EventRow[]
  recent: EventRow[]
}

const time = (r: EventRow) => Date.parse(r.receivedAt)
const newestFirst = (a: EventRow, b: EventRow) =>
  time(b) - time(a) || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0)
const PRIORITY = new Set<MailClass>([
  "interview_invite",
  "assessment",
  "recruiter_screen",
])

// The groups of the inbox. A mail can be in more than one group here;
// sections() shows each only once.
export function groupEvents(rows: EventRow[], nowMs: number): InboxGroups {
  const sorted = [...rows].sort(newestFirst)
  const recentEnough = (r: EventRow) => nowMs - time(r) <= WINDOW_DAYS * DAY_MS
  return {
    // Offers and rejections are what matters most, and what is never done by
    // itself: always on top (a dismissed one is answered).
    top: sorted.filter(
      (r) =>
        (r.class === "offer" || r.class === "rejection") &&
        recentEnough(r) &&
        r.resolution !== "dismissed",
    ),
    suggestions: sorted.filter((r) => r.canAccept),
    priority: sorted.filter((r) => PRIORITY.has(r.class) && recentEnough(r)),
    notApplied: sorted.filter(
      (r) => r.applicationId !== null && !r.applied && isReply(r.class),
    ),
    unmatched: sorted.filter((r) => r.applicationId === null),
    recent: sorted.slice(0, RECENT_COUNT),
  }
}

export type Section = {
  key: keyof InboxGroups
  title: string
  rows: EventRow[]
}

const TITLES: [keyof InboxGroups, string][] = [
  ["top", "Offers and rejections"],
  ["suggestions", "Suggested changes"],
  ["notApplied", "Replies to packets not marked applied"],
  ["priority", "Interviews, assessments and screens"],
  ["unmatched", "Not matched to a packet"],
  ["recent", "Recent mail"],
]

// What the page shows: the groups in order, each mail once (in the first group
// that has it), an empty group left out.
export function sections(groups: InboxGroups): Section[] {
  const seen = new Set<string>()
  const out: Section[] = []
  for (const [key, title] of TITLES) {
    const rows = groups[key].filter((r) => !seen.has(r.id))
    for (const r of rows) seen.add(r.id)
    if (rows.length > 0) out.push({ key, title, rows })
  }
  return out
}

// ------------------------------------------------------------------ words

const CLASS_NAMES: Record<MailClass, string> = {
  acknowledgement: "Acknowledgement",
  rejection: "Rejection",
  recruiter_screen: "Recruiter screen",
  interview_invite: "Interview invitation",
  assessment: "Assessment",
  info_request: "Information request",
  offer: "Offer",
  other: "Other",
}

export const visibleText = {
  className: (cls: string): string =>
    isClass(cls) ? CLASS_NAMES[cls] : CLASS_NAMES.other,
  // A model's reading is a guess and is worded as one.
  classLabel: (r: { class: string; source: string }): string => {
    const name = isClass(r.class) ? CLASS_NAMES[r.class] : CLASS_NAMES.other
    return r.source === "llm" && r.class !== "other"
      ? `Possibly: ${name.toLowerCase()} (read by a model)`
      : name
  },
  statusWord: (status: string | null): string =>
    status ? status.replace(/_/g, " ") : "",
  day: (iso: string | null): string => {
    if (!iso) return ""
    const t = Date.parse(iso)
    return Number.isNaN(t) ? "" : new Date(t).toISOString().slice(0, 10)
  },
}

// ------------------------------------------------------------------- sync

const WARNING_WORDS: Record<string, string> = {
  message_too_large: "a message was too large",
  message_unparsable: "a message could not be read",
  message_unreadable: "a message could not be read",
  message_fetch_failed: "a message could not be fetched",
  message_timeout: "a message took too long and was skipped",
  imap_read_failed: "the server refused several messages in a row: sync again",
  imap_connection_lost: "the connection dropped: sync again",
  imap_timeout: "the server was slow: sync again",
  lock_lost: "another sync took over",
  bad_mail: "a message could not be stored",
  no_message_id: "a message had no id",
  imap_folder_unavailable: "a folder is not on the server",
  sync_deadline: "the sync ran out of time",
  record_failed: "a message could not be saved",
  uidvalidity_changed: "the folder changed while it was read",
  more_waiting: "more mail is waiting: sync again",
}

type FolderCounts = {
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
  warnings: string[]
  complete: boolean
}

const COUNTS = [
  "fetched",
  "stored",
  "duplicates",
  "matched",
  "unmatched",
  "applied",
  "suggested",
  "lateReplies",
  "skipped",
] as const

function isFolder(f: unknown): f is FolderCounts {
  if (typeof f !== "object" || f === null) return false
  const o = f as Record<string, unknown>
  return (
    typeof o.folder === "string" &&
    typeof o.complete === "boolean" &&
    Array.isArray(o.warnings) &&
    COUNTS.every((k) => Number.isFinite(o[k]))
  )
}

// The lines under the Sync button: counts and plain words, never mail text. An
// answer that is not a summary shows nothing.
export function syncLines(summary: unknown): string[] {
  const s = summary as { folders?: unknown; staleMarked?: unknown } | null
  if (!s || !Array.isArray(s.folders) || !s.folders.every(isFolder)) return []
  const lines = (s.folders as FolderCounts[]).map((f) => {
    const parts = [
      `${f.stored} stored`,
      `${f.duplicates} already known`,
      `${f.matched} matched`,
      `${f.unmatched} not matched`,
      `${f.applied} status changed`,
      `${f.suggested} suggested`,
      `${f.lateReplies} late replies`,
      `${f.skipped} skipped`,
    ]
    const notes = [
      ...new Set(
        f.warnings.map((w) =>
          typeof w === "string" && w in WARNING_WORDS
            ? WARNING_WORDS[w]
            : "a warning",
        ),
      ),
    ]
    return `${text(f.folder)}: ${parts.join(", ")}${f.complete ? "" : " (not finished)"}${notes.length > 0 ? `; ${notes.join("; ")}` : ""}`
  })
  const stale = Number.isFinite(s.staleMarked) ? Number(s.staleMarked) : 0
  lines.push(`No response: ${stale} marked`)
  return lines
}

const KNOWN_VARIABLES = ["IMAP_HOST", "IMAP_USER", "IMAP_PASSWORD"]

const SYNC_ERRORS: Record<string, string> = {
  local_only: "The sync only works from the machine Tailr runs on.",
  sync_busy: "A sync is already running.",
  imap_env_invalid: "IMAP_PORT must be a port number such as 993.",
  mailbox_env_missing: "Set APPLICATION_MAILBOX in .env.",
  imap_auth_failed:
    "The mail server refused the login. Check IMAP_USER and IMAP_PASSWORD.",
  imap_connect_failed:
    "Could not connect to the mail server. Check IMAP_HOST and IMAP_PORT.",
  imap_timeout: "The mail server took too long to answer.",
  imap_tls_failed: "The mail server's certificate was not accepted.",
  imap_folder_not_allowed:
    "IMAP_FOLDERS may name INBOX and one spam folder only.",
  sync_failed: "The sync failed.",
}

// A code from the server becomes a fixed sentence. Nothing the server wrote is
// repeated, except one of three setting names when a setting is missing.
export function syncErrorText(code: unknown, message: unknown): string {
  if (typeof code !== "string") return "The sync failed."
  if (code === "imap_env_missing") {
    const name = KNOWN_VARIABLES.find(
      (v) => typeof message === "string" && message.startsWith(`Set ${v} in`),
    )
    return name ? `Set ${name} in .env.` : "Set the IMAP settings in .env."
  }
  if (code in SYNC_ERRORS) return SYNC_ERRORS[code]
  return /^[a-z_]{1,40}$/.test(code)
    ? `The sync failed (${code}).`
    : "The sync failed."
}

const ACTION_ERRORS: Record<string, string> = {
  not_forward:
    "The application is already further along than this suggestion, so nothing was changed.",
  already_resolved: "That suggestion was already answered.",
  no_suggestion: "That mail has no suggestion to answer.",
  not_found: "That mail or packet no longer exists.",
  event_not_found: "That mail or packet no longer exists.",
  application_not_found: "That mail or packet no longer exists.",
  preparing: "That packet is still being prepared.",
  already_assigned: "That mail already belongs to a packet.",
  busy: "Something changed at the same moment; try again.",
}

// What a failed action says. Only a known code is turned into a sentence.
export function actionErrorText(_status: number, body: unknown): string {
  const code = (body as { error?: unknown } | null)?.error
  return typeof code === "string" && code in ACTION_ERRORS
    ? ACTION_ERRORS[code]
    : "That did not work."
}

// One answer of a refresh: a good one goes on, any other one is a failed poll
// (three in a row stop the refreshing; see src/lib/jobs/poll.ts).
export function inboxPollEvent(
  status: number,
): { type: "pollOk"; running: true } | { type: "pollFailed" } {
  return status >= 200 && status < 300
    ? { type: "pollOk", running: true }
    : { type: "pollFailed" }
}

// What the page says after accept or dismiss: a good answer, or a code, as a
// fixed sentence.
export function answerText(
  kind: "accept" | "dismiss",
  status: number,
  body: unknown,
): string {
  const o = (body ?? {}) as {
    alreadyResolved?: unknown
    status?: unknown
    dismissed?: unknown
    error?: unknown
  }
  if (status >= 200 && status < 300) {
    if (o.alreadyResolved === true)
      return "That suggestion was already answered."
    if (kind === "dismiss") return "Suggestion dismissed."
    return typeof o.status === "string" && /^[a-z_]{1,20}$/.test(o.status)
      ? `Status set to ${visibleText.statusWord(o.status)}.`
      : "Done."
  }
  return actionErrorText(status, body)
}

// Said above the lists when the inbox was cut to the newest mails.
export function limitNote(limited: unknown, limit: number): string {
  if (limited !== true) return ""
  return limit > 0
    ? `Showing only the newest ${limit} mails; older mail is not listed here.`
    : "Showing only the newest mails; older mail is not listed here."
}
