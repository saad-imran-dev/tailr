import { beforeEach, describe, expect, it, vi } from "vitest"

const { prisma, loadProfileSnapshot } = vi.hoisted(() => ({
  prisma: { cvVariant: { findUnique: vi.fn(), update: vi.fn() } },
  loadProfileSnapshot: vi.fn(),
}))
vi.mock("@/lib/prisma", () => ({ prisma }))
vi.mock("@/lib/profile-snapshot", () => ({ loadProfileSnapshot }))

import { POST as poolPOST } from "@/app/api/cv-variants/[id]/pool/route"
import { PUT as variantPUT } from "@/app/api/cv-variants/[id]/route"

const ctx = (id: string) => ({ params: Promise.resolve({ id }) })
const post = () =>
  new Request("http://localhost/api", {
    method: "POST",
    headers: { host: "localhost" },
  })
const put = (body: unknown) =>
  new Request("http://localhost/api", {
    method: "PUT",
    headers: { host: "localhost" },
    body: JSON.stringify(body),
  })

const snapshot = {
  profile: null,
  skills: [],
  projects: [],
  education: [],
  experiences: [
    {
      id: "e1",
      company: "C",
      role: "R",
      location: null,
      startDate: "2024-01-01",
      endDate: null,
      bullets: [
        { id: "b1", text: "one", skills: [] },
        { id: "b2", text: "two", skills: ["A", "B", "C"] },
        { id: "b3", text: "three", skills: [] },
      ],
    },
  ],
}

beforeEach(() => {
  vi.clearAllMocks()
})

describe("POST /api/cv-variants/[id]/pool", () => {
  it("stores the generated pool and quotas, and returns the variant", async () => {
    prisma.cvVariant.findUnique.mockResolvedValue({
      id: "v1",
      skillOrder: ["a", "b", "c"],
      experienceBulletIds: ["b1"],
    })
    loadProfileSnapshot.mockResolvedValue(snapshot)
    prisma.cvVariant.update.mockImplementation(({ data }) => ({
      id: "v1",
      ...data,
    }))

    const res = await poolPOST(post(), ctx("v1"))

    expect(prisma.cvVariant.update).toHaveBeenCalledWith({
      where: { id: "v1" },
      data: { poolBulletIds: ["b1", "b2"], bulletQuotas: { e1: 1 } },
    })
    expect(await res.json()).toMatchObject({ poolBulletIds: ["b1", "b2"] })
  })

  it("is 404 for a variant that does not exist, and writes nothing", async () => {
    prisma.cvVariant.findUnique.mockResolvedValue(null)
    const res = await poolPOST(post(), ctx("nope"))
    expect(res.status).toBe(404)
    expect(prisma.cvVariant.update).not.toHaveBeenCalled()
  })

  it("refuses a request from another site before touching the database", async () => {
    const res = await poolPOST(
      new Request("http://localhost/api", {
        method: "POST",
        headers: { host: "localhost", origin: "https://evil.example" },
      }),
      ctx("v1"),
    )
    expect(res.status).toBe(403)
    expect(prisma.cvVariant.findUnique).not.toHaveBeenCalled()
  })
})

describe("PUT /api/cv-variants/[id] with a pool and quotas", () => {
  it("accepts the pool, the bullet quotas and the skill quota", async () => {
    prisma.cvVariant.update.mockImplementation(({ data }) => data)
    await variantPUT(
      put({ poolBulletIds: ["b1"], bulletQuotas: { e1: 6 }, skillQuota: 12 }),
      ctx("v1"),
    )
    expect(prisma.cvVariant.update.mock.calls[0][0].data).toStrictEqual({
      poolBulletIds: ["b1"],
      bulletQuotas: { e1: 6 },
      skillQuota: 12,
    })
  })

  it.each([
    ["a negative quota", { bulletQuotas: { e1: -1 } }],
    ["a fractional quota", { bulletQuotas: { e1: 2.5 } }],
    ["a quota over 50", { bulletQuotas: { e1: 51 } }],
    ["a skill quota of 0", { skillQuota: 0 }],
    ["a skill quota over 60", { skillQuota: 61 }],
    ["a pool that is not a list", { poolBulletIds: "b1" }],
  ])("is 400 for %s", async (_name, body) => {
    const res = await variantPUT(put(body), ctx("v1"))
    expect(res.status).toBe(400)
    expect(prisma.cvVariant.update).not.toHaveBeenCalled()
  })
})
