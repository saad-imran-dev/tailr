import { describe, expect, it } from "vitest"
import {
  LOST_CONTACT_TEXT,
  MAX_FAILED_POLLS,
  type PollEvent,
  type PollState,
  initialPoll,
  nextPollState,
} from "../poll"

const state = (over: Partial<PollState> = {}): PollState => ({
  ...initialPoll,
  ...over,
})
const run = (events: PollEvent[], from: PollState = initialPoll) =>
  events.reduce(nextPollState, from)

const STATES: [string, PollState][] = [
  ["idle", state()],
  ["polling, no failures", state({ active: true })],
  ["polling, one failure", state({ active: true, failures: 1 })],
  ["polling, two failures", state({ active: true, failures: 2 })],
  ["lost contact", state({ failures: MAX_FAILED_POLLS, lost: true })],
]

describe("nextPollState", () => {
  it("starts idle", () => {
    expect(initialPoll).toEqual({ active: false, failures: 0, lost: false })
    expect(MAX_FAILED_POLLS).toBe(3)
    expect(LOST_CONTACT_TEXT).toBe(
      "Lost contact with the server; reload the page",
    )
  })

  describe("startClicked", () => {
    it.each(STATES)("from %s it polls again with a clean slate", (_n, from) => {
      expect(nextPollState(from, { type: "startClicked" })).toEqual({
        active: true,
        failures: 0,
        lost: false,
      })
    })
  })

  describe("pollOk", () => {
    it.each(STATES)(
      "from %s a run in progress keeps polling and resets the failures",
      (_n, from) => {
        expect(nextPollState(from, { type: "pollOk", running: true })).toEqual({
          active: true,
          failures: 0,
          lost: false,
        })
      },
    )

    it.each(STATES)(
      "from %s a finished run stops polling and resets the failures",
      (_n, from) => {
        expect(nextPollState(from, { type: "pollOk", running: false })).toEqual(
          {
            active: false,
            failures: 0,
            lost: false,
          },
        )
      },
    )
  })

  describe("pollFailed", () => {
    it("counts a failure while polling and keeps polling", () => {
      expect(
        nextPollState(state({ active: true }), { type: "pollFailed" }),
      ).toEqual({
        active: true,
        failures: 1,
        lost: false,
      })
      expect(
        nextPollState(state({ active: true, failures: 1 }), {
          type: "pollFailed",
        }),
      ).toEqual({ active: true, failures: 2, lost: false })
    })

    it("stops after the third consecutive failure and reports the lost contact", () => {
      expect(
        nextPollState(state({ active: true, failures: 2 }), {
          type: "pollFailed",
        }),
      ).toEqual({ active: false, failures: 3, lost: true })
    })

    it("ignores a failure when nothing is polling (the first look at the page)", () => {
      expect(nextPollState(initialPoll, { type: "pollFailed" })).toEqual(
        initialPoll,
      )
    })

    it("stays lost, and does not count further, after the contact was lost", () => {
      const lost = state({ failures: 3, lost: true })
      expect(nextPollState(lost, { type: "pollFailed" })).toEqual(lost)
    })
  })

  describe("unmount", () => {
    it.each(STATES)(
      "from %s stops polling and changes nothing else",
      (_n, from) => {
        expect(nextPollState(from, { type: "unmount" })).toEqual({
          ...from,
          active: false,
        })
      },
    )
  })

  describe("sequences", () => {
    it("a success between failures resets the count", () => {
      const end = run([
        { type: "startClicked" },
        { type: "pollFailed" },
        { type: "pollFailed" },
        { type: "pollOk", running: true },
        { type: "pollFailed" },
        { type: "pollFailed" },
      ])
      expect(end).toEqual({ active: true, failures: 2, lost: false })
    })

    it("three failures in a row lose contact; one more success recovers", () => {
      const lost = run([
        { type: "startClicked" },
        { type: "pollFailed" },
        { type: "pollFailed" },
        { type: "pollFailed" },
      ])
      expect(lost).toEqual({ active: false, failures: 3, lost: true })
      expect(nextPollState(lost, { type: "pollOk", running: false })).toEqual(
        initialPoll,
      )
    })

    it("the page's cleanup (unmount) ends a poll that was going, without losing contact", () => {
      const going = run([{ type: "startClicked" }, { type: "pollFailed" }])
      expect(going).toEqual({ active: true, failures: 1, lost: false })
      expect(nextPollState(going, { type: "unmount" })).toEqual({
        active: false,
        failures: 1,
        lost: false,
      })
    })

    it("a new start after lost contact polls again", () => {
      const lost = run([
        { type: "startClicked" },
        { type: "pollFailed" },
        { type: "pollFailed" },
        { type: "pollFailed" },
      ])
      expect(run([{ type: "startClicked" }], lost)).toEqual({
        active: true,
        failures: 0,
        lost: false,
      })
    })

    it("a run that ends normally never loses contact", () => {
      expect(
        run([
          { type: "startClicked" },
          { type: "pollOk", running: true },
          { type: "pollOk", running: true },
          { type: "pollOk", running: false },
        ]),
      ).toEqual(initialPoll)
    })

    it("finding a run already in progress when the page opens starts polling", () => {
      expect(run([{ type: "pollOk", running: true }])).toEqual({
        active: true,
        failures: 0,
        lost: false,
      })
    })

    it("does not mutate the state it is given", () => {
      const from = Object.freeze(state({ active: true, failures: 1 }))
      expect(() => nextPollState(from, { type: "pollFailed" })).not.toThrow()
      expect(from).toEqual({ active: true, failures: 1, lost: false })
    })

    it("is total: every state and event gives a state with a non-negative count, at most the limit", () => {
      const events: PollEvent[] = [
        { type: "startClicked" },
        { type: "pollOk", running: true },
        { type: "pollOk", running: false },
        { type: "pollFailed" },
        { type: "unmount" },
      ]
      for (const [, from] of STATES) {
        for (const event of events) {
          const next = nextPollState(from, event)
          expect(next.failures).toBeGreaterThanOrEqual(0)
          expect(next.failures).toBeLessThanOrEqual(MAX_FAILED_POLLS)
          // lost contact and an active poll never go together
          expect(next.lost && next.active).toBe(false)
        }
      }
    })
  })
})
