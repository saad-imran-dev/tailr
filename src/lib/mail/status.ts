import type { MailClass } from "./classify"

// How far along an application is. "no_response" and "withdrawn" are the
// owner's own final decisions: they have no rank, and no mail changes them.
export const STATUS_RANK: Record<string, number> = {
  prepared: 0,
  applied: 1,
  acknowledged: 2,
  screen: 3,
  assessment: 3,
  interview: 4,
  offer: 5,
  rejected: 5,
}

const TARGET: Partial<Record<MailClass, string>> = {
  acknowledgement: "acknowledged",
  recruiter_screen: "screen",
  assessment: "assessment",
  interview_invite: "interview",
  offer: "offer",
  rejection: "rejected",
}

// A rejection is not final in practice (a company reopens, a recruiter writes
// again): these three may follow it.
const REOPENS = new Set<MailClass>([
  "interview_invite",
  "recruiter_screen",
  "assessment",
])

// The status after a mail of this class. Statuses only move forward: a late
// acknowledgement never undoes an interview. An offer or a rejection applies
// unless the application already has an offer (so a rejection never replaces an
// offer, and an offer can follow a rejection). After a rejection a screen, an
// assessment or an interview invitation may reopen the application. A status
// that is not in the vocabulary, or a final one, is kept.
export function nextStatus(current: string, cls: MailClass): string {
  const target = TARGET[cls]
  const currentRank = STATUS_RANK[current]
  if (!target || currentRank === undefined) return current
  if (target === "rejected" || target === "offer") {
    return current === "offer" ? current : target
  }
  if (current === "rejected") return REOPENS.has(cls) ? target : current
  return STATUS_RANK[target] > currentRank ? target : current
}

// What a mail may change BY ITSELF, when it names the packet by its alias and a
// phrase rule classified it. A rejection and an offer are the two that matter
// most (a false rejection hides a live application), so they are only ever
// suggested for the owner to confirm. A model's answer or a company-name match
// is a suggestion too.
export const AUTOMATIC_CLASSES: readonly MailClass[] = [
  "acknowledgement",
  "recruiter_screen",
  "interview_invite",
  "assessment",
]

export const isAutomatic = (cls: MailClass) => AUTOMATIC_CLASSES.includes(cls)

export type StatusPlan = {
  // Set now, without asking.
  apply: string | null
  // Shown in the inbox for the owner to confirm.
  suggest: string | null
}

// Decides what to do with a classified, matched mail. A packet that was never
// applied to is left alone (the mail is only recorded), and nothing is planned
// when the status would not change.
export function planStatusChange(input: {
  current: string
  cls: MailClass
  how: "alias" | "company" | "none"
  source: "rules" | "llm" | "none"
  applied: boolean
  // The rule found a rejection phrase next to this class: never by itself.
  conflict?: boolean
  // The class came from suggest-only phrases: never by itself.
  suggestOnly?: boolean
}): StatusPlan {
  const none: StatusPlan = { apply: null, suggest: null }
  if (!input.applied) return none
  const target = nextStatus(input.current, input.cls)
  if (target === input.current) return none
  const byItself =
    input.how === "alias" &&
    input.source === "rules" &&
    isAutomatic(input.cls) &&
    !input.conflict &&
    !input.suggestOnly
  return byItself
    ? { apply: target, suggest: null }
    : { apply: null, suggest: target }
}

// A reply is a message from a person about the application: everything except
// the automatic acknowledgement and mail that is about something else.
export function isReply(cls: MailClass): boolean {
  return cls !== "acknowledgement" && cls !== "other"
}
