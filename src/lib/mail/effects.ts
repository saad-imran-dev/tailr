import { isPreparing } from "../apply/status"
import { lockPacket, recordChange } from "../apply/status-change"
import { prisma } from "../prisma"
import { applicationIdFromAddresses } from "./alias"
import {
  type MailClass,
  classifyMail,
  hasAcknowledgementPhrase,
  jobMailByRules,
} from "./classify"
import { matchApplication } from "./match"
import {
  effectiveStatus,
  isReply,
  nextStatus,
  planStatusChange,
} from "./status"

// What one mail does: it is stored as an event with what it did (applied a
// status, or only suggested one), and, when the evidence is good, it moves the
// packet it belongs to. Everything in a mail comes from outside, so the stored
// fields are short plain text and the body is never kept. This file reads no
// mailbox and uses no network: it is given one parsed message.

export const SNIPPET_CHARS = 300
export const MAX_FIELD_CHARS = 300
const MAX_FOLDER_CHARS = 200
const MAX_MESSAGE_ID_CHARS = 512
// Only the start of a body is looked at; the snippet is 300 characters of it.
const MAX_BODY_SCAN_CHARS = 20_000
const DAY_MS = 86_400_000
const RULE_CONFIDENCE = 0.9
// A lost race is judged again against the new status, this many times.
const MAX_REPLANS = 3

export type IncomingMail = {
  messageId: string
  folder: string
  // The server's arrival time (IMAP INTERNALDATE), not the Date header: the
  // sender controls the header. The first reply date is kept between the
  // applied date and now whatever this says.
  receivedAt: Date
  from: string
  to: string[]
  subject: string
  text: string
  // The headers say it is an automatic reply or bulk mail (Auto-Submitted,
  // X-Autoreply, Precedence bulk or list, List-Unsubscribe): never acted on by
  // itself. The subject is looked at here too.
  auto?: boolean
}

// An out-of-office or other automatic reply says so at the start of its subject.
const AUTO_SUBJECT =
  /^\s*(?:automatic reply|auto:|out of office|abwesenheit|risposta automatica)/i

// A string that is well formed UTF-16: a half of a surrogate pair (an emoji cut
// at a limit, or a broken input) would make the database refuse the whole mail.
const LONE_SURROGATE =
  /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g
function wellFormed(text: string): string {
  const last = text.charCodeAt(text.length - 1)
  // A cut through a pair leaves its first half at the end: drop it.
  const whole = last >= 0xd800 && last <= 0xdbff ? text.slice(0, -1) : text
  return whole.replace(LONE_SURROGATE, "�")
}

// Plain text: control and format characters (a NUL cannot be stored, a bidi mark
// can disguise a name) become nothing, runs of white space one space, and the
// text is cut (never through a character). Markup stays what it is, characters:
// the page shows it as text. Leading white space is skipped first, so it cannot
// use up the bounded part that is read.
function clean(value: unknown, max: number, scan = max * 4): string {
  if (typeof value !== "string") return ""
  const start = value.search(/[^\s\p{Cc}\p{Cf}]/u)
  if (start === -1) return ""
  return wellFormed(
    value
      .slice(start, start + scan)
      .replace(/[\s\p{Cc}]+/gu, " ")
      .replace(/\p{Cf}/gu, "")
      .trim()
      .slice(0, max),
  )
}

// The Message-ID is the key of idempotence, so it is kept as it came: only the
// cut, a NUL (the database cannot hold one) and broken surrogates are touched.
function messageIdOf(value: unknown): string {
  if (typeof value !== "string") return ""
  const raw = value.replaceAll("\u0000", "")
  if (raw.trim() === "") return ""
  return wellFormed(raw.slice(0, MAX_MESSAGE_ID_CHARS))
}

// The first 300 characters of the text, white space collapsed.
export function snippetOf(text: string): string {
  return clean(text, SNIPPET_CHARS, MAX_BODY_SCAN_CHARS)
}

export type RecordResult =
  | {
      kind: "skipped"
      // skipped_unrelated: nothing matched a packet and no rule says job mail.
      reason: "no_message_id" | "bad_mail" | "skipped_unrelated"
    }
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

// A database that cannot be reached is not a bad mail: it is thrown, so the sync
// stops and tries the same message again next time.
function isUnavailable(err: unknown): boolean {
  const e = err as { name?: string; code?: string } | null
  return (
    e?.name === "PrismaClientInitializationError" ||
    e?.name === "PrismaClientRustPanicError" ||
    /^P1\d{3}$/.test(e?.code ?? "") ||
    e?.code === "P2024" ||
    e?.code === "P2034" ||
    e?.code === "P2028"
  )
}

type Deps = {
  classify?: typeof classifyMail
  now?: () => Date
  // The dedicated address: the alias is the part before the @ plus an id.
  mailbox: string
}

// The first reply is kept between the day the owner applied and now: the date
// of a mail is not to be trusted to be in that range.
function clampReply(receivedAt: Date, appliedAt: Date, now: Date): Date {
  const t = Math.min(
    Math.max(receivedAt.getTime(), appliedAt.getTime()),
    now.getTime(),
  )
  return new Date(t)
}

// Stores one mail and applies what the rules allow. The same Message-ID is never
// processed twice: it is checked first (no classifying, no model call), and the
// event is created first inside the transaction that changes the packet, so a
// second request that gets past the check fails on the unique id and changes
// nothing. A mail the database refuses is a coded "skipped", never a throw.
export async function recordMail(
  mail: IncomingMail,
  deps: Deps,
): Promise<RecordResult> {
  try {
    return await record(mail, deps)
  } catch (err) {
    if (isUnavailable(err)) throw err
    return { kind: "skipped", reason: "bad_mail" }
  }
}

async function record(mail: IncomingMail, deps: Deps): Promise<RecordResult> {
  const now = deps.now ?? (() => new Date())
  const messageId = messageIdOf(mail.messageId)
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

  // The alias names the packet (looked up by its id, whatever the number of
  // packets); only without it are companies loaded, for the name fallback.
  const aliasId = applicationIdFromAddresses(
    Array.isArray(mail.to) ? mail.to : [],
    deps.mailbox,
  )
  let applicationId: string | null = null
  let how: "alias" | "company" | "none" = "none"
  if (aliasId) {
    const packet = await prisma.application.findUnique({
      where: { id: aliasId },
      select: { id: true, warnings: true },
    })
    if (packet && !isPreparing(packet)) {
      applicationId = packet.id
      how = "alias"
    }
  }
  if (how === "none") {
    const applied = await prisma.application.findMany({
      where: { appliedAt: { not: null } },
      select: { id: true, warnings: true, job: { select: { company: true } } },
    })
    const byName = matchApplication(
      { from, subject, addrs: [] },
      applied
        .filter((p) => !isPreparing(p))
        .map((p) => ({ id: p.id, company: p.job.company })),
      deps.mailbox,
    )
    if (byName.applicationId) {
      applicationId = byName.applicationId
      how = "company"
    }
  }

  // Who may be read, and by what (R-C9: the supported setup is a DEDICATED
  // mailbox; on a shared one this is what keeps everyday mail out):
  //  - a mail that names a packet by its ADDRESS is read by the rules and, when no
  //    rule knows it, by the model (subject, sender and 300 characters);
  //  - a mail that matches only a company NAME, and a mail that matches nothing,
  //    is read by the phrase rules alone, never by the model, and is kept only if
  //    a rule calls it job mail (an automatic phrase or a strong rejection
  //    phrase, never the soft or weak words), it is not bulk (headers or an
  //    auto-reply subject), and, when it matched nothing, it is not just an
  //    acknowledgement. Anything else is dropped: not read, not stored.
  // An automatic reply or bulk mail is never acted on by itself.
  const autoMail = mail.auto === true || AUTO_SUBJECT.test(subject)
  let classification: Awaited<ReturnType<typeof classifyMail>>
  if (how === "alias") {
    // The classifier never throws, but a replacement might: a failure is "other".
    try {
      classification = await (deps.classify ?? classifyMail)({
        subject,
        snippet,
        from,
      })
    } catch {
      classification = { class: "other", confidence: 0, source: "none" }
    }
  } else {
    const hit = autoMail ? null : jobMailByRules(subject, snippet, from)
    if (!hit || (how === "none" && hit.class === "acknowledgement")) {
      return { kind: "skipped", reason: "skipped_unrelated" }
    }
    classification = { ...hit, source: "rules" }
  }
  const { class: cls, confidence, source } = classification
  const conflict = classification.conflict === true
  const suggestOnly = classification.suggestOnly === true || autoMail

  try {
    return await prisma.$transaction(async (tx) => {
      // The packet first (see the lock order in status-change.ts), then the event.
      if (applicationId) await lockPacket(tx, applicationId)
      const event = await tx.emailEvent.create({
        data: {
          messageId,
          applicationId,
          folder: clean(mail.folder, MAX_FOLDER_CHARS),
          receivedAt,
          fromAddr: from,
          subject,
          snippet,
          class: cls,
          confidence,
          matchedBy: how,
          conflict,
        },
      })
      const base = {
        kind: "stored" as const,
        eventId: event.id,
        applicationId,
        how,
        class: cls,
        confidence,
        source,
        applied: null as string | null,
        suggested: null as string | null,
        firstReply: false,
        lateReply: false,
      }
      if (!applicationId) return base

      // What the packet is NOW, not what it was when the mail was read. If the
      // guarded write loses a race, the mail is judged again against the new
      // status (a screen and an interview at the same moment end at interview).
      let applied: string | null = null
      let suggested: string | null = null
      let current: {
        status: string
        appliedAt: Date | null
        firstReplyAt: Date | null
        manualStatusAt: Date | null
      } | null = null
      // The packet's row is locked first (a lock that does not conflict with the
      // event rows' foreign key), so "Mark applied" at the same moment either
      // sees this event when it looks for replies, or this mail sees the packet
      // as applied: no reply is left doing nothing.
      await lockPacket(tx, applicationId)
      for (let attempt = 0; attempt < MAX_REPLANS; attempt++) {
        const row = await tx.application.findUnique({
          where: { id: applicationId },
          select: {
            status: true,
            appliedAt: true,
            firstReplyAt: true,
            manualStatusAt: true,
          },
        })
        // A copy: it describes the packet as it was when the mail was judged.
        current = row ? { ...row } : null
        if (!current) break
        const plan = planStatusChange({
          current: effectiveStatus(
            current.status,
            current.manualStatusAt !== null,
          ),
          cls,
          how,
          source,
          applied: current.appliedAt !== null,
          conflict,
          suggestOnly,
          manual: current.manualStatusAt !== null,
        })
        if (!plan.apply) {
          suggested = plan.suggest
          break
        }
        const { count } = await tx.application.updateMany({
          where: { id: applicationId, status: current.status },
          data: { status: plan.apply },
        })
        if (count === 1) {
          applied = plan.apply
          // The history: this mail put the packet here.
          await recordChange(tx, applicationId, plan.apply, "mail", event.id)
          break
        }
        // Lost: judged again. After the last try it stays a suggestion.
        suggested = plan.apply
      }
      if (applied) suggested = null

      // A reply by the alias is a reply, whatever read it and whatever it says
      // (a rejection too): only the status waits for the owner. A spoofed one
      // can only set a date, kept between the applied date and now.
      // A rejection that thanks the candidate for applying is a template, and an
      // automatic reply is not a person: neither is a reply.
      const reply =
        how === "alias" &&
        isReply(cls) &&
        !autoMail &&
        !(
          cls === "rejection" &&
          source === "rules" &&
          hasAcknowledgementPhrase(`${subject}\n${snippet}`)
        ) &&
        current !== null &&
        current.appliedAt !== null
      let firstReply = false
      if (
        reply &&
        current &&
        current.appliedAt &&
        current.firstReplyAt === null
      ) {
        const { count } = await tx.application.updateMany({
          where: { id: applicationId, firstReplyAt: null },
          data: {
            firstReplyAt: clampReply(receivedAt, current.appliedAt, now()),
          },
        })
        firstReply = count === 1
      }

      // A reply the owner's final status cannot act on (their own no_response,
      // or withdrawn) is kept as "late", so the inbox can show it.
      const late =
        reply &&
        !applied &&
        !suggested &&
        current !== null &&
        ((current.status === "no_response" &&
          current.manualStatusAt !== null) ||
          current.status === "withdrawn")
      if (applied || suggested || late) {
        await tx.emailEvent.update({
          where: { id: event.id },
          data: applied
            ? { effect: "applied" }
            : suggested
              ? {
                  effect: "suggested",
                  suggestedStatus: suggested,
                  resolution: "pending",
                }
              : { effect: "late" },
        })
      }
      return {
        ...base,
        applied,
        suggested,
        firstReply,
        lateReply:
          reply &&
          (current?.status === "no_response" ||
            current?.status === "withdrawn"),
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

export type ResolveResult =
  | { kind: "not_found" }
  | { kind: "no_suggestion" }
  | { kind: "accepted"; status: string; changed: boolean }
  | { kind: "dismissed" }
  | { kind: "already_resolved"; resolution: string }
  | { kind: "not_forward" }
  | { kind: "busy" }

// The owner accepts a suggestion. It goes through nextStatus against the status
// the packet has NOW (forward only, never "applied"); if the target is not above
// it the suggestion stays pending and the answer is "not_forward". Accepting the
// same one again changes nothing.
export async function acceptSuggestion(
  eventId: string,
  clock: () => Date = () => new Date(),
): Promise<ResolveResult> {
  return prisma.$transaction(async (tx) => {
    // The packet first (the lock order in status-change.ts), then the event.
    const owner = await tx.emailEvent.findUnique({
      where: { id: eventId },
      select: { applicationId: true },
    })
    if (owner?.applicationId) await lockPacket(tx, owner.applicationId)
    for (let attempt = 0; attempt < MAX_REPLANS; attempt++) {
      const event = await tx.emailEvent.findUnique({ where: { id: eventId } })
      if (!event) return { kind: "not_found" } as const
      const app = event.applicationId
        ? await tx.application.findUnique({
            where: { id: event.applicationId },
            select: {
              status: true,
              appliedAt: true,
              firstReplyAt: true,
              manualStatusAt: true,
            },
          })
        : null
      if (event.resolution === "accepted") {
        return {
          kind: "accepted",
          status: app?.status ?? "",
          changed: false,
        } as const
      }
      if (event.resolution === "dismissed") {
        return { kind: "already_resolved", resolution: "dismissed" } as const
      }
      if (
        event.effect !== "suggested" ||
        event.resolution !== "pending" ||
        !app ||
        app.appliedAt === null
      ) {
        return { kind: "no_suggestion" } as const
      }
      const effective = effectiveStatus(app.status, app.manualStatusAt !== null)
      const target = nextStatus(effective, event.class as MailClass)
      if (target === effective) {
        // The packet has moved past it: the suggestion is over.
        await tx.emailEvent.updateMany({
          where: { id: eventId, resolution: "pending" },
          data: { resolution: "dismissed", resolvedAt: clock() },
        })
        return { kind: "not_forward" } as const
      }

      // Claim the suggestion first: of two accepts at once only one gets it, and
      // the other finds it accepted on its next look.
      const claim = await tx.emailEvent.updateMany({
        where: { id: eventId, resolution: "pending" },
        data: { resolution: "accepted", resolvedAt: clock() },
      })
      if (claim.count === 0) continue
      const { count } = await tx.application.updateMany({
        where: { id: event.applicationId as string, status: app.status },
        // Moved by an accepted mail: no longer the owner's own setting.
        data: { status: target, manualStatusAt: null },
      })
      if (count === 1) {
        await recordChange(
          tx,
          event.applicationId as string,
          target,
          "mail",
          eventId,
        )
      }
      if (count === 0) {
        // The packet moved meanwhile: give the suggestion back and look again.
        await tx.emailEvent.updateMany({
          where: { id: eventId },
          data: { resolution: "pending", resolvedAt: null },
        })
        continue
      }

      if (
        event.matchedBy === "alias" &&
        isReply(event.class as MailClass) &&
        app.appliedAt !== null &&
        app.firstReplyAt === null
      ) {
        await tx.application.updateMany({
          where: { id: event.applicationId as string, firstReplyAt: null },
          data: {
            firstReplyAt: clampReply(event.receivedAt, app.appliedAt, clock()),
          },
        })
      }
      return { kind: "accepted", status: target, changed: true } as const
    }
    return { kind: "busy" } as const
  })
}

// The owner turns a suggestion down. Doing it again changes nothing.
export async function dismissSuggestion(
  eventId: string,
  clock: () => Date = () => new Date(),
): Promise<ResolveResult> {
  return prisma.$transaction(async (tx): Promise<ResolveResult> => {
    // The packet first (the lock order in status-change.ts), then the event.
    const owner = await tx.emailEvent.findUnique({
      where: { id: eventId },
      select: { applicationId: true },
    })
    if (owner?.applicationId) await lockPacket(tx, owner.applicationId)
    const event = await tx.emailEvent.findUnique({ where: { id: eventId } })
    if (!event) return { kind: "not_found" }
    if (event.resolution === "dismissed") return { kind: "dismissed" }
    if (event.resolution === "accepted") {
      return { kind: "already_resolved", resolution: "accepted" }
    }
    if (event.effect !== "suggested") return { kind: "no_suggestion" }
    await tx.emailEvent.updateMany({
      where: { id: eventId, resolution: "pending" },
      data: { resolution: "dismissed", resolvedAt: clock() },
    })
    return { kind: "dismissed" }
  })
}

// An application that is still only "applied" or "acknowledged" after this many
// days with no reply at all is taken as unanswered. Counted from the applied
// date, with the clock given. A packet with a suggestion waiting, or with a mail
// from the alias that is a reply (even a rejection nobody confirmed yet), is a
// live conversation and is left alone. The no_response it sets is not the
// owner's choice, so the manual mark is cleared. Returns how many were changed.
export async function markStale(now: Date, days = 30): Promise<number> {
  const cutoff = new Date(now.getTime() - days * DAY_MS)
  const { count } = await prisma.application.updateMany({
    where: {
      status: { in: ["applied", "acknowledged"] },
      appliedAt: { lt: cutoff },
      firstReplyAt: null,
      events: {
        none: {
          OR: [
            // A suggestion that waits blocks it, but a company-name one older
            // than 30 days (a newsletter nobody cleared) does not.
            {
              effect: "suggested",
              resolution: "pending",
              // (An acknowledgement waiting in the inbox is not a conversation.)
              class: { notIn: ["acknowledgement", "other"] },
              OR: [
                { matchedBy: "alias" },
                { receivedAt: { gte: new Date(now.getTime() - 30 * DAY_MS) } },
              ],
            },
            {
              matchedBy: "alias",
              class: { notIn: ["acknowledgement", "other"] },
            },
          ],
        },
      },
    },
    data: { status: "no_response", manualStatusAt: null },
  })
  return count
}
