import { readFileSync } from "node:fs"
import { describe, expect, it } from "vitest"
import {
  type CardState,
  type Intent,
  type Reply,
  decisionBody,
  finishDecision,
  initialCard,
  startDecision,
} from "../decision"

const CREATED =
  "The bullet was created but the decision could not be saved. Do not accept it again: refresh the page and check the profile."

const form = {
  text: "Built it",
  skills: ["Go"],
  metric: null,
  target: { kind: "experience", id: "e1" },
}

// A stand-in for POST /api/candidates/decide: counts bullets and decisions the
// way the real route does. "accept" creates a bullet and then saves the
// decision; "reject" only saves the decision (it never creates a bullet).
function fakeServer(
  opts: { createFails?: boolean; decisionFails?: number } = {},
) {
  const s = {
    bullets: 0,
    decisionAttempts: 0,
    decided: false,
    requests: [] as { action: string }[],
  }
  let decisionFails = opts.decisionFails ?? 0
  const handle = (body: { action: string }): Reply => {
    s.requests.push({ action: body.action })
    if (s.decided)
      return { status: 409, error: "This candidate was already decided" }
    if (body.action === "accept") {
      if (opts.createFails)
        return {
          status: 500,
          error: "Could not create the bullet",
          bulletCreated: false,
        }
      s.bullets++
      s.decisionAttempts++
      if (decisionFails > 0) {
        decisionFails--
        return { status: 500, error: CREATED, bulletCreated: true }
      }
      s.decided = true
      return { status: 200 }
    }
    s.decisionAttempts++
    if (decisionFails > 0) {
      decisionFails--
      return { status: 500, error: "Could not save the decision" }
    }
    s.decided = true
    return { status: 200 }
  }
  return { s, handle }
}

// Drives a card the way the page does: start, send, finish.
function click(
  state: CardState,
  intent: Intent,
  server: ReturnType<typeof fakeServer>,
) {
  const started = startDecision(state, intent)
  if (!started) return { state, sent: false }
  const reply = server.handle(decisionBody(intent, "c1", form))
  return { state: finishDecision(started.state, intent, reply), sent: true }
}

describe("a decision that works", () => {
  it("accept ok: the card is done with one bullet", () => {
    const server = fakeServer()
    const r = click(initialCard, "accept", server)
    expect(r.state.phase).toBe("done")
    expect(server.s).toMatchObject({ bullets: 1, decided: true })
  })

  it("reject ok: done, and no bullet", () => {
    const server = fakeServer()
    const r = click(initialCard, "reject", server)
    expect(r.state.phase).toBe("done")
    expect(server.s).toMatchObject({ bullets: 0, decided: true })
  })
})

describe("create fails: no decision is attempted and the card stays", () => {
  it("stays editable with the error, nothing decided", () => {
    const server = fakeServer({ createFails: true })
    const r = click(initialCard, "accept", server)
    expect(r.state).toEqual({
      phase: "editing",
      error: "Could not create the bullet",
      bulletCreated: false,
    })
    expect(server.s).toMatchObject({
      bullets: 0,
      decisionAttempts: 0,
      decided: false,
    })
  })

  it("can be accepted again, because no bullet exists", () => {
    const server = fakeServer({ createFails: true })
    let st = click(initialCard, "accept", server).state
    expect(startDecision(st, "accept")).not.toBeNull()
    st = click(st, "accept", server).state
    expect(st.phase).toBe("editing")
    expect(server.s.bullets).toBe(0)
  })
})

describe("create ok, decision fails, retry ok: exactly one bullet", () => {
  it("moves to 'unsaved' with the bullet remembered", () => {
    const server = fakeServer({ decisionFails: 1 })
    const r = click(initialCard, "accept", server)
    expect(r.state).toEqual({
      phase: "unsaved",
      error: CREATED,
      bulletCreated: true,
    })
    expect(server.s).toMatchObject({ bullets: 1, decided: false })
  })

  it("a retry saves only the decision and the card is done", () => {
    const server = fakeServer({ decisionFails: 1 })
    let st = click(initialCard, "accept", server).state
    st = click(st, "retry", server).state
    expect(st.phase).toBe("done")
    expect(server.s).toMatchObject({
      bullets: 1,
      decisionAttempts: 2,
      decided: true,
    })
    // the retry request was not an accept
    expect(server.s.requests.map((q) => q.action)).toEqual(["accept", "reject"])
  })

  it("a retry that fails too stays unsaved, and the next retry still creates nothing", () => {
    const server = fakeServer({ decisionFails: 3 })
    let st = click(initialCard, "accept", server).state
    st = click(st, "retry", server).state
    expect(st).toMatchObject({
      phase: "unsaved",
      bulletCreated: true,
      error: "Could not save the decision",
    })
    st = click(st, "retry", server).state
    expect(st.phase).toBe("unsaved")
    st = click(st, "retry", server).state
    expect(st.phase).toBe("done")
    expect(server.s.bullets).toBe(1)
  })

  it("while unsaved, accepting or rejecting again is refused: no second bullet", () => {
    const server = fakeServer({ decisionFails: 1 })
    const st = click(initialCard, "accept", server).state
    expect(startDecision(st, "accept")).toBeNull()
    expect(startDecision(st, "reject")).toBeNull()
    expect(click(st, "accept", server).sent).toBe(false)
    expect(server.s.bullets).toBe(1)
  })

  it("a retry answered 'already decided' (409) is done", () => {
    const st: CardState = {
      phase: "unsaved",
      error: CREATED,
      bulletCreated: true,
    }
    const started = startDecision(st, "retry")
    expect(started).not.toBeNull()
    expect(
      finishDecision((started as { state: CardState }).state, "retry", {
        status: 409,
        error: "This candidate was already decided",
      }).phase,
    ).toBe("done")
  })

  it("a failed retry with no answer at all stays unsaved", () => {
    const st: CardState = {
      phase: "unsaved",
      error: CREATED,
      bulletCreated: true,
    }
    const started = startDecision(st, "retry") as { state: CardState }
    expect(
      finishDecision(started.state, "retry", { status: null }),
    ).toMatchObject({
      phase: "unsaved",
      bulletCreated: true,
      error: "Could not save the decision",
    })
  })
})

describe("double clicks cannot send twice", () => {
  it.each(["accept", "reject"] as Intent[])(
    "a second %s while one is in flight is ignored",
    (intent) => {
      const first = startDecision(initialCard, intent)
      expect(first?.state.phase).toBe("saving")
      expect(
        startDecision((first as { state: CardState }).state, intent),
      ).toBeNull()
      expect(
        startDecision((first as { state: CardState }).state, "retry"),
      ).toBeNull()
    },
  )

  it("a retry while the retry is in flight is ignored", () => {
    const unsaved: CardState = {
      phase: "unsaved",
      error: CREATED,
      bulletCreated: true,
    }
    const first = startDecision(unsaved, "retry") as { state: CardState }
    expect(first.state).toEqual({
      phase: "saving",
      error: "",
      bulletCreated: true,
    })
    expect(startDecision(first.state, "retry")).toBeNull()
  })

  it("nothing can be sent from a done card", () => {
    const done: CardState = { phase: "done", error: "", bulletCreated: false }
    for (const intent of ["accept", "reject", "retry"] as Intent[]) {
      expect(startDecision(done, intent)).toBeNull()
    }
  })

  it("a retry is refused on a card that has no unsaved bullet", () => {
    expect(startDecision(initialCard, "retry")).toBeNull()
  })
})

describe("every other reply", () => {
  it.each([
    [{ status: 400, error: "Invalid target" }, "Invalid target"],
    [{ status: 404, error: "Target not found" }, "Target not found"],
    [
      { status: 500, error: "Could not create the bullet" },
      "Could not create the bullet",
    ],
    [{ status: 500 }, "Could not save the decision"],
    [{ status: null }, "Could not save the decision"],
  ] as [Reply, string][])(
    "accept answered %j keeps the card editable with %s",
    (reply, error) => {
      const started = startDecision(initialCard, "accept") as {
        state: CardState
      }
      expect(finishDecision(started.state, "accept", reply)).toEqual({
        phase: "editing",
        error,
        bulletCreated: false,
      })
    },
  )

  it("a 409 on accept (decided in another tab) is done", () => {
    const started = startDecision(initialCard, "accept") as { state: CardState }
    expect(
      finishDecision(started.state, "accept", { status: 409, error: "x" })
        .phase,
    ).toBe("done")
  })

  it("a failed reject keeps the card editable", () => {
    const started = startDecision(initialCard, "reject") as { state: CardState }
    expect(
      finishDecision(started.state, "reject", {
        status: 500,
        error: "Could not save",
      }),
    ).toMatchObject({
      phase: "editing",
      error: "Could not save",
    })
  })

  it("only the bulletCreated field means a bullet exists, not the wording", () => {
    const started = startDecision(initialCard, "accept") as { state: CardState }
    const finish = (reply: Reply) =>
      finishDecision(started.state, "accept", reply)
    // the field says so: unsaved, whatever the sentence is
    for (const error of [
      CREATED,
      "Anything else entirely",
      "",
      "Le puce est créée",
    ]) {
      expect(finish({ status: 500, error, bulletCreated: true })).toMatchObject(
        {
          phase: "unsaved",
          bulletCreated: true,
        },
      )
    }
    // the sentence without the field: no bullet is assumed
    expect(finish({ status: 500, error: CREATED }).phase).toBe("editing")
    expect(
      finish({ status: 500, error: CREATED, bulletCreated: false }).phase,
    ).toBe("editing")
    // the field false: the card stays editable
    expect(
      finish({
        status: 500,
        error: "Could not create the bullet",
        bulletCreated: false,
      }).bulletCreated,
    ).toBe(false)
  })

  it("changing the sentence does not break the card logic, dropping the field does", () => {
    const server = fakeServer({ decisionFails: 1 })
    const reply = server.handle({ action: "accept" })
    const reworded = { ...reply, error: "Different words, same meaning" }
    const started = startDecision(initialCard, "accept") as { state: CardState }
    expect(finishDecision(started.state, "accept", reworded).phase).toBe(
      "unsaved",
    )
    const { bulletCreated: _dropped, ...withoutField } = reply
    expect(finishDecision(started.state, "accept", withoutField).phase).toBe(
      "editing",
    )
  })

  it("never mutates the state it is given", () => {
    const frozen = Object.freeze({ ...initialCard })
    expect(() => startDecision(frozen, "accept")).not.toThrow()
    expect(frozen).toEqual(initialCard)
  })
})

describe("what is sent", () => {
  it("accept sends the edited bullet and its target", () => {
    expect(decisionBody("accept", "c1", form)).toEqual({
      id: "c1",
      action: "accept",
      text: "Built it",
      skills: ["Go"],
      metric: null,
      target: { kind: "experience", id: "e1" },
    })
  })

  it("reject and retry send only the id and the decision: no text, skills or target", () => {
    expect(decisionBody("reject", "c1", form)).toEqual({
      id: "c1",
      action: "reject",
    })
    // The route's reject path only marks the candidate decided and never touches
    // the bullet tables, so it is the "save the decision only" request.
    expect(decisionBody("retry", "c1", form)).toEqual({
      id: "c1",
      action: "reject",
    })
  })
})

describe("contract with the route", () => {
  const route = readFileSync("src/app/api/candidates/decide/route.ts", "utf8")

  it("the route sends bulletCreated: true when the bullet exists and its decision was not saved, and false when it could not be created", () => {
    const last = route.lastIndexOf("await markDecided(id)")
    const saved = route.slice(last)
    expect(saved).toMatch(/bulletCreated: true/)
    const created = route.slice(route.indexOf("create failed"), last)
    expect(created).toMatch(/bulletCreated: false/)
  })

  it("the route's reject path marks the decision without touching the bullet tables", () => {
    const reject = route.slice(
      route.indexOf('if (action === "reject" || !edited) {'),
      route.indexOf("const text = (edited.text"),
    )
    expect(reject).toContain("markDecided(id)")
    expect(reject).not.toMatch(/prisma|create\(/)
  })
})
