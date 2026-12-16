import { isPreparing } from "../apply/status"
import { prisma } from "../prisma"
import { type MailClass, classifyMail } from "./classify"
import { matchApplication } from "./match"
import { isAutomatic, isReply, planStatusChange } from "./status"

// What one mail does: it is stored as an event, and, when the evidence is good,
// it moves the packet it belongs to. Everything in a mail comes from outside, so
// the stored fields are short plain text and the body is never kept. This file
// reads no mailbox and uses no network: it is given one parsed message.

export const SNIPPET_CHARS = 300
export const MAX_FIELD_CHARS = 300
const MAX_FOLDER_CHARS = 200
const MAX_MESSAGE_ID_CHARS = 512
// Only the start of a body is looked at; the snippet is 300 characters of it.
const MAX_BODY_SCAN_CHARS = 20_000
const MAX_PACKETS = 5000
const DAY_MS = 86_400_000
const RULE_CONFIDENCE = 0.9

export type IncomingMail = {
  messageId: string
  folder: string
  receivedAt: Date
  from: string
  to: string[]
  subject: string
  text: string
}

// Plain text: control and format characters (a NUL cannot be stored, a bidi mark
// can disguise a name) become nothing, runs of white space one space, and the
// text is cut. Markup stays what it is, characters: the page shows it as text.
function clean(value: unknown, max: number, scan = max * 4): string {
  if (typeof value !== "string") return ""
  // Only the start is read: a long run of white space in front still leaves the
  // characters the field is allowed to keep.
  return value
    .slice(0, scan)
    .replace(/[\s\p{Cc}]+/gu, " ")
    .replace(/\p{Cf}/gu, "")
    .trim()
    .slice(0, max)
}

// The first 300 characters of the text, white space collapsed.
export function snippetOf(text: string): string {
  return clean(text, SNIPPET_CHARS, MAX_BODY_SCAN_CHARS)
}

// Only a confidence is stored with an event. A phrase rule gives 0.9 and the
// model never more than 0.85, so the confidence says which of them it was.
export function sourceFromConfidence(
  confidence: number,
): "rules" | "llm" | "none" {
  if (!(confidence > 0)) return "none"
  return confidence >= RULE_CONFIDENCE ? "rules" : "llm"
}

export type RecordResult =
  | { kind: "skipped"; reason: "no_message_id" }
  | { kind: "duplicate"; eventId: string }
  | {
      kind: "stored"
      eventId: string
      applicationId: string | null
      how: "alias" | "company" | "none"
      class: MailClass
      confidence: number
      source: "rules" | "llm" | "none"
      // The status that was set now, or the one the owner is asked to confirm.
      applied: string | null
      suggested: string | null
      // The first reply of the application was recorded by this mail.
      firstReply: boolean
      // A reply to an application that had been marked no_response.
      lateReply: boolean
    }

const isUniqueViolation = (err: unknown) =>
  (err as { code?: string } | null)?.code === "P2002"

type Deps = {
  classify?: typeof classifyMail
  now?: () => Date
  // The dedicated address: the alias is the part before the @ plus an id.
  mailbox: string
}

// Stores one mail and applies what the rules allow. The same Message-ID is never
// processed twice: it is checked first (no classifying, no model call), and the
// event is created first inside the transaction that changes the packet, so a
// second request that gets past the check fails on the unique id and changes
// nothing.
export async function recordMail(
  mail: IncomingMail,
  deps: Deps,
): Promise<RecordResult> {
  const now = deps.now ?? (() => new Date())
  const messageId = clean(mail.messageId, MAX_MESSAGE_ID_CHARS)
  if (!messageId) return { kind: "skipped", reason: "no_message_id" }

  const existing = await prisma.emailEvent.findUnique({ where: { messageId } })
  if (existing) return { kind: "duplicate", eventId: existing.id }

  const subject = clean(mail.subject, MAX_FIELD_CHARS)
  const from = clean(mail.from, MAX_FIELD_CHARS)
  const snippet = snippetOf(mail.text)
  const receivedAt =
    mail.receivedAt instanceof Date && !Number.isNaN(mail.receivedAt.getTime())
      ? mail.receivedAt
      : now()

  // The classifier never throws, but a replacement might: a failure is "other".
  let classification: Awaited<ReturnType<typeof classifyMail>>
  try {
    classification = await (deps.classify ?? classifyMail)({
      subject,
      snippet,
      from,
    })
  } catch {
    classification = { class: "other", confidence: 0, source: "none" }
  }
  const { class: cls, confidence, source } = classification
  const conflict = classification.conflict === true
  const suggestOnly = classification.suggestOnly === true

  // Packets that are done (not still being prepared). The alias finds any of
  // them; a company name only counts for one that was applied to.
  // (Filtered here: "not has" on the warnings array matches nothing in Postgres.)
  const packets = (
    await prisma.application.findMany({
      select: {
        id: true,
        warnings: true,
        appliedAt: true,
        job: { select: { company: true } },
      },
      take: MAX_PACKETS,
    })
  ).filter((p) => !isPreparing(p))
  const all = packets.map((p) => ({ id: p.id, company: p.job.company }))
  const input = { from, subject, addrs: Array.isArray(mail.to) ? mail.to : [] }
  let match = matchApplication(input, all, deps.mailbox)
  if (match.how !== "alias") {
    match = matchApplication(
      input,
      all.filter((a) => packets.find((p) => p.id === a.id)?.appliedAt),
      deps.mailbox,
    )
  }

  try {
    return await prisma.$transaction(async (tx) => {
      const event = await tx.emailEvent.create({
        data: {
          messageId,
          applicationId: match.applicationId,
          folder: clean(mail.folder, MAX_FOLDER_CHARS),
          receivedAt,
          fromAddr: from,
          subject,
          snippet,
          class: cls,
          confidence,
        },
      })
      const base = {
        kind: "stored" as const,
        eventId: event.id,
        applicationId: match.applicationId,
        how: match.how,
        class: cls,
        confidence,
        source,
        applied: null as string | null,
        suggested: null as string | null,
        firstReply: false,
        lateReply: false,
      }
      if (!match.applicationId) return base

      // What the packet is NOW, not what it was when the mail was read.
      const current = await tx.application.findUnique({
        where: { id: match.applicationId },
        select: { status: true, appliedAt: true, firstReplyAt: true },
      })
      if (!current) return base

      const plan = planStatusChange({
        current: current.status,
        cls,
        how: match.how,
        source,
        applied: current.appliedAt !== null,
        conflict,
        suggestOnly,
      })
      let applied: string | null = null
      if (plan.apply) {
        const { count } = await tx.application.updateMany({
          where: { id: match.applicationId, status: current.status },
          data: { status: plan.apply },
        })
        if (count === 1) applied = plan.apply
      }

      // A reply counts as the first reply under the same evidence as an
      // automatic status change: the alias, a rule, one of the automatic classes,
      // no rejection phrase next to it, and a packet that was applied to (a
      // final status does not matter).
      const trusted =
        match.how === "alias" &&
        source === "rules" &&
        isAutomatic(cls) &&
        !conflict &&
        !suggestOnly &&
        isReply(cls) &&
        current.appliedAt !== null
      let firstReply = false
      if (trusted && current.firstReplyAt === null) {
        const { count } = await tx.application.updateMany({
          where: { id: match.applicationId, firstReplyAt: null },
          data: { firstReplyAt: receivedAt },
        })
        firstReply = count === 1
      }

      return {
        ...base,
        applied,
        suggested: applied ? null : (plan.apply ?? plan.suggest),
        firstReply,
        lateReply: trusted && current.status === "no_response",
      }
    })
  } catch (err) {
    // Another request stored this message first: nothing was changed here.
    if (isUniqueViolation(err)) {
      const found = await prisma.emailEvent.findUnique({ where: { messageId } })
      return { kind: "duplicate", eventId: found?.id ?? "" }
    }
    throw err
  }
}

// An application that is still only "applied" after this many days, with no
// reply at all, is taken as unanswered. Counted from the applied date, with the
// clock given. Returns how many were changed.
export async function markStale(now: Date, days = 30): Promise<number> {
  const cutoff = new Date(now.getTime() - days * DAY_MS)
  const { count } = await prisma.application.updateMany({
    where: {
      status: "applied",
      appliedAt: { lt: cutoff },
      firstReplyAt: null,
    },
    data: { status: "no_response" },
  })
  return count
}
