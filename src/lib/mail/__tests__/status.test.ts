import { describe, expect, it } from "vitest"
import { APPLICATION_STATUSES } from "../../apply/status"
import { MAIL_CLASSES } from "../classify"
import { STATUS_RANK, isReply, nextStatus } from "../status"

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
