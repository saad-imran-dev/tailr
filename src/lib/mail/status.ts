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

// The status after a mail of this class. Statuses only move forward: a late
// acknowledgement never undoes an interview. An offer or a rejection applies
// unless the application already has an offer (so a rejection never replaces an
// offer, and an offer can follow a rejection). A status that is not in the
// vocabulary, or a final one, is kept.
export function nextStatus(current: string, cls: MailClass): string {
  const target = TARGET[cls]
  const currentRank = STATUS_RANK[current]
  if (!target || currentRank === undefined) return current
  if (target === "rejected" || target === "offer") {
    return current === "offer" ? current : target
  }
  return STATUS_RANK[target] > currentRank ? target : current
}

// A reply is a message from a person about the application: everything except
// the automatic acknowledgement and mail that is about something else.
export function isReply(cls: MailClass): boolean {
  return cls !== "acknowledgement" && cls !== "other"
}
