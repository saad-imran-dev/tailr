// What a candidate card does when it is accepted, rejected or retried, as pure
// functions, so the part that must never create a second bullet is tested
// without a browser.
//
// The route creates the bullet and then saves the decision. If the second step
// fails the bullet exists but the candidate is still undecided; accepting it
// again would create a duplicate. So the card moves to "unsaved" and offers one
// thing: a retry that saves only the decision. That retry is the route's reject
// request (it marks the candidate decided and never touches the bullet tables).

export type Phase = "editing" | "saving" | "unsaved" | "done"
export type Intent = "accept" | "reject" | "retry"

export type CardState = {
  phase: Phase
  error: string
  // a bullet was created for this card and its decision is not saved yet
  bulletCreated: boolean
}

// status null: no answer from the server at all. bulletCreated is the route's
// own statement that accepting created the bullet (it is only sent on failures
// that happen after that point or because of it).
export type Reply = {
  status: number | null
  error?: string
  bulletCreated?: boolean
}

export const initialCard: CardState = {
  phase: "editing",
  error: "",
  bulletCreated: false,
}

const SAVE_FAILED = "Could not save the decision"

// Whether this intent may be sent now; null when it must be ignored: while a
// request is in flight (a double click), once done, a retry with no unsaved
// bullet, and any accept or reject while a bullet is already waiting for its
// decision (that would be a second bullet).
export function startDecision(
  state: CardState,
  intent: Intent,
): { state: CardState; intent: Intent } | null {
  if (state.phase === "saving" || state.phase === "done") return null
  if (
    intent === "retry" ? state.phase !== "unsaved" : state.phase === "unsaved"
  ) {
    return null
  }
  return { state: { ...state, phase: "saving", error: "" }, intent }
}

export function finishDecision(
  state: CardState,
  intent: Intent,
  reply: Reply,
): CardState {
  const ok = reply.status !== null && reply.status >= 200 && reply.status < 300
  // Already decided elsewhere (another tab) counts as done: it leaves the list.
  if (ok || reply.status === 409) return { ...state, phase: "done", error: "" }

  const error = reply.error || SAVE_FAILED
  if (intent === "retry") {
    return { phase: "unsaved", error, bulletCreated: true }
  }
  // The route says whether the bullet exists; the wording of its message is
  // not read.
  if (intent === "accept" && reply.bulletCreated === true) {
    return { phase: "unsaved", error, bulletCreated: true }
  }
  return { phase: "editing", error, bulletCreated: false }
}

export type DecisionForm = {
  text: string
  skills: string[]
  metric: string | null
  target: { kind: string; id: string }
}

export function decisionBody(intent: Intent, id: string, form: DecisionForm) {
  if (intent === "accept") {
    return {
      id,
      action: "accept" as const,
      text: form.text,
      skills: form.skills,
      metric: form.metric,
      target: form.target,
    }
  }
  // reject, and the retry that saves only the decision
  return { id, action: "reject" as const }
}
