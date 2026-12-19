// What the jobs page does while a run is going, as a pure state machine, so the
// part that decides when to stop polling is tested without a browser.
export const MAX_FAILED_POLLS = 3
export const LOST_CONTACT_TEXT = "Lost contact with the server; reload the page"

export type PollState = {
  // the interval should be running
  active: boolean
  // consecutive failed polls
  failures: number
  // the polls kept failing: stopped, buttons back, tell the user
  lost: boolean
}

export type PollEvent =
  | { type: "startClicked" }
  | { type: "pollOk"; running: boolean }
  | { type: "pollFailed" }
  | { type: "unmount" }

export const initialPoll: PollState = {
  active: false,
  failures: 0,
  lost: false,
}

export function nextPollState(state: PollState, event: PollEvent): PollState {
  switch (event.type) {
    case "startClicked":
      return { active: true, failures: 0, lost: false }
    case "pollOk":
      // polling goes on only while a run is; any success resets the count
      return { active: event.running, failures: 0, lost: false }
    case "pollFailed": {
      // a failure only counts while polling (the first look at the page is not a poll)
      if (!state.active) return state
      const failures = state.failures + 1
      return failures >= MAX_FAILED_POLLS
        ? { active: false, failures, lost: true }
        : { active: true, failures, lost: false }
    }
    case "unmount":
      return { ...state, active: false }
  }
}
