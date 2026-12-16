import { describe, expect, it } from "vitest"
import { APPLICATION_STATUSES } from "../../apply/status"
import { MAIL_CLASSES } from "../classify"
import {
  AUTOMATIC_CLASSES,
  STATUS_RANK,
  classSource,
  countsAsHappened,
  effectiveStatus,
  isAutomatic,
  isReply,
  nextStatus,
  planStatusChange,
} from "../status"

describe("STATUS_RANK", () => {
  it("has the plan's ranks and only statuses of the shared vocabulary", () => {
    expect(STATUS_RANK).toEqual({
      prepared: 0,
      applied: 1,
      acknowledged: 2,
      screen: 3,
      assessment: 3,
      interview: 4,
      offer: 5,
      rejected: 5,
    })
    for (const key of Object.keys(STATUS_RANK)) {
      expect(APPLICATION_STATUSES as readonly string[]).toContain(key)
    }
  })

  it("leaves the two terminal statuses out", () => {
    expect(STATUS_RANK).not.toHaveProperty("no_response")
    expect(STATUS_RANK).not.toHaveProperty("withdrawn")
  })
})

describe("nextStatus", () => {
  it("maps each class to its status when that is a step forward", () => {
    expect(nextStatus("applied", "acknowledgement")).toBe("acknowledged")
    expect(nextStatus("applied", "recruiter_screen")).toBe("screen")
    expect(nextStatus("acknowledged", "assessment")).toBe("assessment")
    expect(nextStatus("screen", "interview_invite")).toBe("interview")
    expect(nextStatus("interview", "offer")).toBe("offer")
    expect(nextStatus("applied", "rejection")).toBe("rejected")
  })

  it("never moves backward: a late acknowledgement does not undo an interview", () => {
    expect(nextStatus("interview", "acknowledgement")).toBe("interview")
    expect(nextStatus("offer", "interview_invite")).toBe("offer")
    expect(nextStatus("interview", "recruiter_screen")).toBe("interview")
    expect(nextStatus("rejected", "acknowledgement")).toBe("rejected")
  })

  it("a rejection is not final: a screen, an assessment or an interview invitation can follow it", () => {
    expect(nextStatus("rejected", "interview_invite")).toBe("interview")
    expect(nextStatus("rejected", "recruiter_screen")).toBe("screen")
    expect(nextStatus("rejected", "assessment")).toBe("assessment")
    expect(nextStatus("rejected", "offer")).toBe("offer")
  })

  it("but a late acknowledgement, other mail or a second rejection leave it", () => {
    expect(nextStatus("rejected", "acknowledgement")).toBe("rejected")
    expect(nextStatus("rejected", "info_request")).toBe("rejected")
    expect(nextStatus("rejected", "other")).toBe("rejected")
    expect(nextStatus("rejected", "rejection")).toBe("rejected")
  })

  it("an offer is not replaced by anything that follows", () => {
    for (const cls of [
      "interview_invite",
      "recruiter_screen",
      "assessment",
      "rejection",
      "acknowledgement",
    ] as const) {
      expect(nextStatus("offer", cls), cls).toBe("offer")
    }
  })

  it("keeps the status of the same rank (assessment and screen are both 3)", () => {
    expect(nextStatus("assessment", "recruiter_screen")).toBe("assessment")
    expect(nextStatus("screen", "assessment")).toBe("screen")
  })

  it("an offer is never replaced by a rejection, but a rejection can be followed by an offer", () => {
    expect(nextStatus("offer", "rejection")).toBe("offer")
    expect(nextStatus("rejected", "offer")).toBe("offer")
    expect(nextStatus("offer", "offer")).toBe("offer")
    expect(nextStatus("rejected", "rejection")).toBe("rejected")
  })

  it("leaves the status for the classes that mean nothing for it", () => {
    expect(nextStatus("applied", "other")).toBe("applied")
    expect(nextStatus("applied", "info_request")).toBe("applied")
    expect(nextStatus("prepared", "other")).toBe("prepared")
  })

  it("never changes a terminal status, whatever the mail says", () => {
    for (const cls of MAIL_CLASSES) {
      expect(nextStatus("no_response", cls)).toBe("no_response")
      expect(nextStatus("withdrawn", cls)).toBe("withdrawn")
    }
  })

  it("keeps a status it does not know, and never invents one", () => {
    expect(nextStatus("bogus", "offer")).toBe("bogus")
    expect(nextStatus("", "rejection")).toBe("")
    for (const from of APPLICATION_STATUSES) {
      for (const cls of MAIL_CLASSES) {
        expect(APPLICATION_STATUSES as readonly string[]).toContain(
          nextStatus(from, cls),
        )
      }
    }
  })

  it("a mail to a packet that was only prepared still moves it forward", () => {
    expect(nextStatus("prepared", "acknowledgement")).toBe("acknowledged")
  })
})

describe("isReply", () => {
  it("is true for every class except an acknowledgement and other", () => {
    for (const cls of MAIL_CLASSES) {
      expect(isReply(cls), cls).toBe(
        cls !== "acknowledgement" && cls !== "other",
      )
    }
  })
})

describe("what may change a status by itself", () => {
  it("only four classes: acknowledgement, screen, interview invitation and assessment (information requests have no rule and no target)", () => {
    expect([...AUTOMATIC_CLASSES].sort()).toEqual([
      "acknowledgement",
      "assessment",
      "interview_invite",
      "recruiter_screen",
    ])
    for (const cls of MAIL_CLASSES)
      expect(isAutomatic(cls), cls).toBe(AUTOMATIC_CLASSES.includes(cls))
    expect(isAutomatic("rejection")).toBe(false)
    expect(isAutomatic("offer")).toBe(false)
    expect(isAutomatic("other")).toBe(false)
  })
})

describe("planStatusChange", () => {
  const alias = { how: "alias", source: "rules" } as const
  const plan = (
    current: string,
    cls: Parameters<typeof nextStatus>[1],
    evidence: {
      how: "alias" | "company" | "none"
      source: "rules" | "llm" | "none"
    } = alias,
    applied = true,
  ) => planStatusChange({ current, cls, ...evidence, applied })

  it("applies an automatic class by itself when the mail names the packet by its alias and a rule classified it", () => {
    expect(plan("applied", "acknowledgement")).toEqual({
      apply: "acknowledged",
      suggest: null,
    })
    expect(plan("acknowledged", "interview_invite")).toEqual({
      apply: "interview",
      suggest: null,
    })
    expect(plan("applied", "recruiter_screen")).toEqual({
      apply: "screen",
      suggest: null,
    })
    expect(plan("acknowledged", "assessment")).toEqual({
      apply: "assessment",
      suggest: null,
    })
    // Screen and assessment have the same rank: one after the other changes nothing.
    expect(plan("screen", "assessment")).toEqual({ apply: null, suggest: null })
    // info_request has no status of its own: nothing to change.
    expect(plan("applied", "info_request")).toEqual({
      apply: null,
      suggest: null,
    })
  })

  it("never applies a rejection or an offer by itself: they are suggestions to confirm", () => {
    expect(plan("applied", "rejection")).toEqual({
      apply: null,
      suggest: "rejected",
    })
    expect(plan("interview", "rejection")).toEqual({
      apply: null,
      suggest: "rejected",
    })
    expect(plan("interview", "offer")).toEqual({
      apply: null,
      suggest: "offer",
    })
    expect(plan("rejected", "offer")).toEqual({ apply: null, suggest: "offer" })
  })

  it("a reversal of a rejection is automatic when it comes by alias and a rule", () => {
    expect(plan("rejected", "interview_invite")).toEqual({
      apply: "interview",
      suggest: null,
    })
  })

  it("is only a suggestion when the mail was matched by a company name or classified by the model", () => {
    for (const evidence of [
      { how: "company", source: "rules" },
      { how: "alias", source: "llm" },
      { how: "company", source: "llm" },
      { how: "none", source: "rules" },
      { how: "alias", source: "none" },
    ] as const) {
      expect(
        plan("applied", "acknowledgement", evidence),
        JSON.stringify(evidence),
      ).toEqual({
        apply: null,
        suggest: "acknowledged",
      })
    }
  })

  it("does nothing for a packet that was never applied to: the mail is only recorded", () => {
    for (const cls of MAIL_CLASSES) {
      expect(plan("prepared", cls, alias, false), cls).toEqual({
        apply: null,
        suggest: null,
      })
    }
  })

  it("suggests nothing when the status would not change, or is final", () => {
    expect(plan("interview", "acknowledgement")).toEqual({
      apply: null,
      suggest: null,
    })
    expect(plan("offer", "rejection")).toEqual({ apply: null, suggest: null })
    expect(plan("no_response", "interview_invite")).toEqual({
      apply: null,
      suggest: null,
    })
    expect(plan("withdrawn", "offer")).toEqual({ apply: null, suggest: null })
  })

  it("never returns a status outside the vocabulary", () => {
    for (const from of APPLICATION_STATUSES) {
      for (const cls of MAIL_CLASSES) {
        const out = plan(from, cls)
        for (const status of [out.apply, out.suggest]) {
          if (status !== null)
            expect(APPLICATION_STATUSES as readonly string[]).toContain(status)
        }
        expect(out.apply !== null && out.suggest !== null).toBe(false)
      }
    }
  })
})

describe("planStatusChange: a conflicted mail is only a suggestion", () => {
  const plan = (
    current: string,
    cls: Parameters<typeof nextStatus>[1],
    conflict?: boolean,
  ) =>
    planStatusChange({
      current,
      cls,
      how: "alias",
      source: "rules",
      applied: true,
      conflict,
    })

  it("never applies a conflicted mail, even for an automatic class with alias and rule", () => {
    expect(plan("applied", "interview_invite", true)).toEqual({
      apply: null,
      suggest: "interview",
    })
    expect(plan("acknowledged", "assessment", true)).toEqual({
      apply: null,
      suggest: "assessment",
    })
    expect(plan("applied", "recruiter_screen", true)).toEqual({
      apply: null,
      suggest: "screen",
    })
    expect(plan("applied", "acknowledgement", true)).toEqual({
      apply: null,
      suggest: "acknowledged",
    })
  })

  it("a rejected packet plus a conflicted interview mail stays rejected, as a suggestion only", () => {
    const out = plan("rejected", "interview_invite", true)
    expect(out.apply).toBeNull()
    expect(out.suggest).toBe("interview")
  })

  it("a clean interview invitation after a rejection still reopens it, and a missing or false conflict is clean", () => {
    expect(plan("rejected", "interview_invite")).toEqual({
      apply: "interview",
      suggest: null,
    })
    expect(plan("rejected", "interview_invite", false)).toEqual({
      apply: "interview",
      suggest: null,
    })
  })

  it("a conflict changes nothing when the status would not change or the packet was never applied", () => {
    expect(plan("interview", "acknowledgement", true)).toEqual({
      apply: null,
      suggest: null,
    })
    expect(
      planStatusChange({
        current: "prepared",
        cls: "interview_invite",
        how: "alias",
        source: "rules",
        applied: false,
        conflict: true,
      }),
    ).toEqual({ apply: null, suggest: null })
  })
})

describe("planStatusChange: a class found only by suggest-only phrases is a suggestion", () => {
  const plan = (
    current: string,
    cls: Parameters<typeof nextStatus>[1],
    suggestOnly?: boolean,
  ) =>
    planStatusChange({
      current,
      cls,
      how: "alias",
      source: "rules",
      applied: true,
      suggestOnly,
    })

  it("never applies it, and still names the status", () => {
    expect(plan("applied", "interview_invite", true)).toEqual({
      apply: null,
      suggest: "interview",
    })
    expect(plan("applied", "assessment", true)).toEqual({
      apply: null,
      suggest: "assessment",
    })
    expect(plan("applied", "recruiter_screen", true)).toEqual({
      apply: null,
      suggest: "screen",
    })
  })

  it("a missing or false flag is a clean mail", () => {
    expect(plan("applied", "interview_invite")).toEqual({
      apply: "interview",
      suggest: null,
    })
    expect(plan("applied", "interview_invite", false)).toEqual({
      apply: "interview",
      suggest: null,
    })
  })
})

describe("planStatusChange: after the owner changed the status by hand, mail only suggests", () => {
  const plan = (
    current: string,
    cls: Parameters<typeof nextStatus>[1],
    manual?: boolean,
  ) =>
    planStatusChange({
      current,
      cls,
      how: "alias",
      source: "rules",
      applied: true,
      manual,
    })

  it("never applies, and still names the status", () => {
    expect(plan("applied", "interview_invite", true)).toEqual({
      apply: null,
      suggest: "interview",
    })
    expect(plan("rejected", "interview_invite", true)).toEqual({
      apply: null,
      suggest: "interview",
    })
    expect(plan("applied", "acknowledgement", true)).toEqual({
      apply: null,
      suggest: "acknowledged",
    })
  })

  it("a packet the owner did not touch is unchanged", () => {
    expect(plan("applied", "interview_invite", false)).toEqual({
      apply: "interview",
      suggest: null,
    })
    expect(plan("applied", "interview_invite")).toEqual({
      apply: "interview",
      suggest: null,
    })
  })
})

describe("effectiveStatus: a no_response that markStale set is judged as applied", () => {
  it("automatic no_response reads as applied; the owner's own stays", () => {
    expect(effectiveStatus("no_response", false)).toBe("applied")
    expect(effectiveStatus("no_response", true)).toBe("no_response")
  })

  it("every other status is itself", () => {
    for (const s of Object.keys(STATUS_RANK).concat(["withdrawn"])) {
      expect(effectiveStatus(s, false), s).toBe(s)
      expect(effectiveStatus(s, true), s).toBe(s)
    }
  })

  it("lets a mail after an automatic no_response be planned as from applied", () => {
    const plan = (cls: Parameters<typeof nextStatus>[1]) =>
      planStatusChange({
        current: effectiveStatus("no_response", false),
        cls,
        how: "alias",
        source: "rules",
        applied: true,
      })
    expect(plan("interview_invite")).toEqual({
      apply: "interview",
      suggest: null,
    })
    expect(plan("rejection")).toEqual({ apply: null, suggest: "rejected" })
    expect(plan("offer")).toEqual({ apply: null, suggest: "offer" })
  })
})

describe("countsAsHappened: what the insights may count", () => {
  it("an applied effect, or an accepted suggestion", () => {
    expect(countsAsHappened({ effect: "applied", resolution: "none" })).toBe(
      true,
    )
    expect(
      countsAsHappened({ effect: "suggested", resolution: "accepted" }),
    ).toBe(true)
  })

  it("not a pending or dismissed suggestion, not a mail that did nothing", () => {
    expect(
      countsAsHappened({ effect: "suggested", resolution: "pending" }),
    ).toBe(false)
    expect(
      countsAsHappened({ effect: "suggested", resolution: "dismissed" }),
    ).toBe(false)
    expect(countsAsHappened({ effect: "none", resolution: "none" })).toBe(false)
    expect(countsAsHappened({ effect: "none", resolution: "pending" })).toBe(
      false,
    )
    expect(countsAsHappened({})).toBe(false)
  })

  it("a reverted event (the owner moved the packet back) does not count, even if it was accepted", () => {
    expect(countsAsHappened({ effect: "reverted", resolution: "none" })).toBe(
      false,
    )
    expect(
      countsAsHappened({ effect: "reverted", resolution: "accepted" }),
    ).toBe(false)
  })

  it("never counts an unknown value", () => {
    expect(
      countsAsHappened({ effect: "APPLIED", resolution: "Accepted" }),
    ).toBe(false)
    expect(countsAsHappened({ effect: null, resolution: null })).toBe(false)
  })
})

describe("classSource: the ONE place that says where a class came from (there is no column)", () => {
  it("0.9 is a phrase rule, anything lower and above 0 is a model, 0 is nothing", () => {
    expect(classSource(0.9)).toBe("rules")
    expect(classSource(0.85)).toBe("llm")
    expect(classSource(0.5)).toBe("llm")
    expect(classSource(0.01)).toBe("llm")
    expect(classSource(0)).toBe("none")
    expect(classSource(Number.NaN)).toBe("none")
    expect(classSource(-1)).toBe("none")
    expect(classSource("0.9" as unknown as number)).toBe("none")
    expect(classSource(undefined)).toBe("none")
  })
})
