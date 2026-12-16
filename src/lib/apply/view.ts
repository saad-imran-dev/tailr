// Pure helpers for the packet pages: no server code, nothing touches the DOM.
// Every text that reaches the page (the summary, the letter, the answers, an
// error) is shown as plain text; nothing here builds HTML.
import { PDF_FAILED_WARNING, PREPARING_MARKER, STALE_AFTER_MS } from "./status"

export const ALIAS_NOTE =
  "Use this address in the email field of the application form: replies to it are matched to this packet."

// ---------------------------------------------------------------- preparing

export type PreparingInfo =
  | { preparing: false }
  | { preparing: true; minutes: number; stale: boolean }

type Packet = { warnings: string[]; createdAt: string }

// A packet with the marker is still being written. After five minutes it is
// taken for a dead run. A date that cannot be read counts as fresh: it is never
// a reason to start the work again.
export function preparingInfo(packet: Packet, nowMs: number): PreparingInfo {
  if (!packet.warnings.includes(PREPARING_MARKER)) return { preparing: false }
  const started = Date.parse(packet.createdAt)
  if (Number.isNaN(started))
    return { preparing: true, minutes: 0, stale: false }
  const age = Math.max(0, nowMs - started)
  return {
    preparing: true,
    minutes: Math.floor(age / 60_000),
    stale: age > STALE_AFTER_MS,
  }
}

// The page polls while a packet is being written, and stops when it is done or
// looks dead (the state machine that counts failures is the jobs page's).
export function pollRunning(packet: Packet, nowMs: number): boolean {
  const info = preparingInfo(packet, nowMs)
  return info.preparing && !info.stale
}

// ------------------------------------------------------------------ actions

export type PacketActions = {
  showDownload: boolean
  showRerender: boolean
  showMarkApplied: boolean
  showStatusSelect: boolean
  showCopy: boolean
  showPrepareAgain: boolean
  pdfFailed: boolean
}

// What the page may offer. A packet that is still being written has nothing to
// download, nothing to mark as applied and no status to set: it offers only a
// new attempt once the old one looks dead.
export function packetActions(
  packet: Packet & {
    status: string
    hasPdf: boolean
    appliedAt: string | null
  },
  nowMs: number,
): PacketActions {
  const info = preparingInfo(packet, nowMs)
  if (info.preparing) {
    return {
      showDownload: false,
      showRerender: false,
      showMarkApplied: false,
      showStatusSelect: false,
      showCopy: false,
      showPrepareAgain: info.stale,
      pdfFailed: false,
    }
  }
  return {
    showDownload: packet.hasPdf,
    showRerender: !packet.hasPdf,
    showMarkApplied: packet.status !== "applied" && !packet.appliedAt,
    showStatusSelect: true,
    showCopy: true,
    showPrepareAgain: false,
    pdfFailed: !packet.hasPdf,
  }
}

// ----------------------------------------------------------------- warnings

export type WarningGroups = {
  profile: string[]
  attention: string[]
  style: string[]
  other: string[]
}

const PROFILE_PREFIX = "Check against your profile: "
const STYLE_PREFIX = "Style: "
const ATTENTION =
  /^(Summary used the variant fallback|Summary fallback reason:|Cover letter (was not written|retry failed)|The CV PDF could not be rendered)/

// What the text claims about the person comes first, then what went wrong in
// the making, then style. The marker is not a warning.
export function groupWarnings(warnings: string[]): WarningGroups {
  const groups: WarningGroups = {
    profile: [],
    attention: [],
    style: [],
    other: [],
  }
  for (const w of warnings) {
    if (w === PREPARING_MARKER) continue
    if (w.startsWith(PROFILE_PREFIX))
      groups.profile.push(w.slice(PROFILE_PREFIX.length))
    else if (w.startsWith(STYLE_PREFIX))
      groups.style.push(w.slice(STYLE_PREFIX.length))
    else if (ATTENTION.test(w)) groups.attention.push(w)
    else groups.other.push(w)
  }
  return groups
}

export const warningCount = (warnings: string[]) =>
  warnings.filter((w) => w !== PREPARING_MARKER).length

export const PDF_WARNING = PDF_FAILED_WARNING

// ------------------------------------------------------------------ loading

export const GONE_TEXT =
  "This packet no longer exists (it may have been prepared again)."

const PLAIN_ID = /^[a-z0-9]{1,64}$/

// Where the page goes after "Prepare again": a 202 names the packet being
// prepared (a new one: the dead run's row is removed), a 200 is the packet. No
// other answer, and no id that is not a plain id, leads anywhere.
export function preparedTarget(status: number, body: unknown): string | null {
  const o = (body ?? {}) as { id?: unknown; applicationId?: unknown }
  const id = status === 202 ? o.applicationId : status === 200 ? o.id : null
  return typeof id === "string" && PLAIN_ID.test(id) ? id : null
}

export type PollEventLike =
  | { type: "pollOk"; running: boolean }
  | { type: "pollFailed" }

// One answer of a poll: a good one tells whether to go on, any other one is a
// failed poll (three in a row stop the polling).
export function pollEventFor(status: number, running: boolean): PollEventLike {
  return status >= 200 && status < 300
    ? { type: "pollOk", running }
    : { type: "pollFailed" }
}

export type LoadOutcome =
  | { kind: "ok"; event: PollEventLike }
  | { kind: "gone"; message: string }
  | { kind: "failed"; message: string; event: PollEventLike }

const isPacketBody = (body: unknown): body is Packet =>
  typeof body === "object" &&
  body !== null &&
  Array.isArray((body as Packet).warnings) &&
  typeof (body as Packet).createdAt === "string"

// What one look at the packet means for the page. A 404 means the packet is
// gone (stop for good); an answer that is not ok, or not a packet, fails the
// poll.
export function loadOutcome(
  status: number,
  body: unknown,
  nowMs: number,
): LoadOutcome {
  if (status === 404) return { kind: "gone", message: GONE_TEXT }
  if (status < 200 || status >= 300 || !isPacketBody(body)) {
    return {
      kind: "failed",
      message: apiErrorText(body, "Could not load this packet"),
      event: { type: "pollFailed" },
    }
  }
  return {
    kind: "ok",
    event: pollEventFor(status, pollRunning(body, nowMs)),
  }
}

// ------------------------------------------------------------------ answers

export type AnswerRow = {
  key: string
  label: string
  value: string
  kind: string
  draft: boolean
}

const ANSWER_KINDS = new Set([
  "factual",
  "work_rights",
  "salary",
  "eeo",
  "draft",
])

// The stored answers are JSON: anything that is not a complete answer is left
// out, and the text is kept exactly as it is.
export function answerRows(json: unknown): AnswerRow[] {
  if (!Array.isArray(json)) return []
  return json.flatMap((item): AnswerRow[] => {
    if (typeof item !== "object" || item === null) return []
    const o = item as Record<string, unknown>
    if (
      typeof o.key !== "string" ||
      typeof o.label !== "string" ||
      typeof o.value !== "string" ||
      !o.value.trim() ||
      typeof o.kind !== "string" ||
      !ANSWER_KINDS.has(o.kind)
    ) {
      return []
    }
    return [
      {
        key: o.key,
        label: o.label,
        value: o.value,
        kind: o.kind,
        draft: o.kind === "draft",
      },
    ]
  })
}

// --------------------------------------------------------------------- list

export type ListInput = Packet & {
  id: string
  status: string
  score: number | null
  variantName: string | null
  appliedAt: string | null
  job: { company: string; title: string }
}

export type ListRow = {
  id: string
  company: string
  title: string
  scoreText: string
  variantName: string
  status: string
  appliedDay: string
  preparing: boolean
  stale: boolean
  attention: boolean
  warningCount: number
}

export function listRow(app: ListInput, nowMs: number): ListRow {
  const info = preparingInfo(app, nowMs)
  const count = warningCount(app.warnings)
  return {
    id: app.id,
    company: app.job.company,
    title: app.job.title,
    scoreText: scoreText(app.score),
    variantName: app.variantName ?? "",
    status: app.status,
    appliedDay: formatDay(app.appliedAt),
    preparing: info.preparing,
    stale: info.preparing && info.stale,
    attention: count > 0,
    warningCount: count,
  }
}

// ---------------------------------------------------------------- formatters

export function scoreText(score: number | null): string {
  return score === null || !Number.isFinite(score) ? "" : score.toFixed(1)
}

export function formatDay(iso: string | null): string {
  if (!iso) return ""
  const time = Date.parse(iso)
  return Number.isNaN(time) ? "" : new Date(time).toISOString().slice(0, 10)
}

const MAX_ERROR_CHARS = 200

// The server's own plain message, cut and cleaned, or the fallback. Anything
// that is not a string in an "error" field is never shown.
export function apiErrorText(body: unknown, fallback: string): string {
  const error = (body as { error?: unknown } | null)?.error
  if (typeof error !== "string") return fallback
  // No control characters (they can move the cursor or recolour a terminal).
  const clean = [...error]
    .filter((c) => c.charCodeAt(0) >= 32 && c.charCodeAt(0) !== 127)
    .join("")
    .trim()
  return clean ? clean.slice(0, MAX_ERROR_CHARS) : fallback
}
