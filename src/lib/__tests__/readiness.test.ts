import { beforeEach, describe, expect, it, vi } from "vitest"

const { prisma } = vi.hoisted(() => ({
  prisma: {
    profile: { count: vi.fn() },
    experience: { findMany: vi.fn() },
    cvVariant: { count: vi.fn() },
    searchProfile: { findMany: vi.fn() },
  },
}))
vi.mock("@/lib/prisma", () => ({ prisma }))

import { ReadinessError, assertReady, profileReadiness } from "../readiness"

const ALL_MISSING = [
  "Profile",
  "A role with at least 3 bullets",
  "A CV variant",
  "A search profile with work-rights answers",
]

function setReady() {
  prisma.profile.count.mockResolvedValue(1)
  prisma.experience.findMany.mockResolvedValue([{ _count: { bullets: 3 } }])
  prisma.cvVariant.count.mockResolvedValue(1)
  prisma.searchProfile.findMany.mockResolvedValue([
    { workRightsAuthorized: "Yes", workRightsNeedsSponsorship: "No" },
  ])
}

beforeEach(() => {
  vi.clearAllMocks()
  prisma.profile.count.mockResolvedValue(0)
  prisma.experience.findMany.mockResolvedValue([])
  prisma.cvVariant.count.mockResolvedValue(0)
  prisma.searchProfile.findMany.mockResolvedValue([])
})

describe("profileReadiness", () => {
  it("lists all four missing items on an empty database", async () => {
    expect(await profileReadiness()).toEqual({
      ready: false,
      missing: ALL_MISSING,
    })
  })

  it("is ready when everything exists", async () => {
    setReady()
    expect(await profileReadiness()).toEqual({ ready: true, missing: [] })
  })

  it("does not count a role with fewer than 3 bullets", async () => {
    setReady()
    prisma.experience.findMany.mockResolvedValue([{ _count: { bullets: 2 } }])
    expect((await profileReadiness()).missing).toEqual([
      "A role with at least 3 bullets",
    ])
  })

  it("does not count an enabled profile with only one answer", async () => {
    setReady()
    prisma.searchProfile.findMany.mockResolvedValue([
      { workRightsAuthorized: "Yes", workRightsNeedsSponsorship: null },
      { workRightsAuthorized: " ", workRightsNeedsSponsorship: "No" },
    ])
    expect((await profileReadiness()).missing).toEqual([
      "A search profile with work-rights answers",
    ])
  })

  it("only looks at enabled search profiles", async () => {
    await profileReadiness()
    expect(prisma.searchProfile.findMany).toHaveBeenCalledWith({
      where: { enabled: true },
      select: { workRightsAuthorized: true, workRightsNeedsSponsorship: true },
    })
  })
})

describe("assertReady", () => {
  it("throws ReadinessError carrying the missing items", async () => {
    const err = await assertReady().catch((e) => e)
    expect(err).toBeInstanceOf(ReadinessError)
    expect(err.missing).toEqual(ALL_MISSING)
  })

  it("resolves when ready", async () => {
    setReady()
    await expect(assertReady()).resolves.toBeUndefined()
  })
})
