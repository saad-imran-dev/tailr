import { beforeEach, describe, expect, it, vi } from "vitest"

const { prisma } = vi.hoisted(() => {
  const model = () => ({
    findFirst: vi.fn(),
    findMany: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
    delete: vi.fn(),
  })
  return {
    prisma: {
      cvVariant: model(),
      skill: model(),
      experienceBullet: model(),
      project: model(),
      profile: model(),
    },
  }
})
vi.mock("@/lib/prisma", () => ({ prisma }))

import {
  DELETE as variantDELETE,
  PUT as variantPUT,
} from "@/app/api/cv-variants/[id]/route"
import {
  GET as variantsGET,
  POST as variantsPOST,
} from "@/app/api/cv-variants/route"

function jsonRequest(body: unknown) {
  return new Request("http://localhost/api", {
    method: "POST",
    body: JSON.stringify(body),
  })
}

const ctx = (id: string) => ({ params: Promise.resolve({ id }) })

beforeEach(() => {
  vi.clearAllMocks()
})

describe("cv-variants collection route", () => {
  it("GET lists variants ordered by name", async () => {
    prisma.cvVariant.findMany.mockResolvedValue([{ id: "v1" }])
    const res = await variantsGET(new Request("http://localhost/"))
    expect(prisma.cvVariant.findMany).toHaveBeenCalledWith({
      orderBy: { name: "asc" },
    })
    expect(await res.json()).toEqual([{ id: "v1" }])
  })

  it("POST creates a variant with all defaults filled", async () => {
    prisma.profile.findFirst.mockResolvedValue({ summary: "Backend dev" })
    prisma.skill.findMany.mockResolvedValue([{ name: "Go" }, { name: "TS" }])
    prisma.experienceBullet.findMany.mockResolvedValue([{ id: "eb1" }])
    prisma.project.findMany.mockResolvedValue([{ id: "p1" }, { id: "p2" }])
    prisma.cvVariant.create.mockImplementation(({ data }) => data)

    const res = await variantsPOST(jsonRequest({ name: "Backend" }))

    expect(prisma.skill.findMany).toHaveBeenCalledWith({
      orderBy: [{ category: "asc" }, { name: "asc" }],
      select: { name: true },
    })
    expect(prisma.cvVariant.create).toHaveBeenCalledWith({
      data: {
        name: "Backend",
        summary: "Backend dev",
        skillOrder: ["Go", "TS"],
        experienceBulletIds: ["eb1"],
        projectIds: ["p1", "p2"],
      },
    })
    expect((await res.json()).name).toBe("Backend")
  })

  it("POST defaults the summary to an empty string when there is no profile", async () => {
    prisma.profile.findFirst.mockResolvedValue(null)
    prisma.skill.findMany.mockResolvedValue([])
    prisma.experienceBullet.findMany.mockResolvedValue([])
    prisma.project.findMany.mockResolvedValue([])
    prisma.cvVariant.create.mockImplementation(({ data }) => data)
    await variantsPOST(jsonRequest({ name: "Empty" }))
    expect(prisma.cvVariant.create.mock.calls[0][0].data.summary).toBe("")
  })

  it("POST returns 409 for a duplicate name (P2002)", async () => {
    prisma.profile.findFirst.mockResolvedValue(null)
    prisma.skill.findMany.mockResolvedValue([])
    prisma.experienceBullet.findMany.mockResolvedValue([])
    prisma.project.findMany.mockResolvedValue([])
    prisma.cvVariant.create.mockRejectedValue({ code: "P2002" })
    const res = await variantsPOST(jsonRequest({ name: "Backend" }))
    expect(res.status).toBe(409)
  })

  it("POST returns 400 for an empty name", async () => {
    const res = await variantsPOST(jsonRequest({ name: "  " }))
    expect(res.status).toBe(400)
    expect(prisma.cvVariant.create).not.toHaveBeenCalled()
  })
})

describe("cv-variants [id] route", () => {
  it("PUT replaces only the given fields", async () => {
    prisma.cvVariant.update.mockImplementation(({ data }) => data)
    await variantPUT(jsonRequest({ skillOrder: ["Go", "TS"] }), ctx("v1"))
    const call = prisma.cvVariant.update.mock.calls[0][0]
    expect(call.where).toEqual({ id: "v1" })
    expect(call.data).toStrictEqual({ skillOrder: ["Go", "TS"] })
  })

  it("PUT returns 400 for an invalid body", async () => {
    const res = await variantPUT(jsonRequest({ projectIds: "p1" }), ctx("v1"))
    expect(res.status).toBe(400)
    expect(prisma.cvVariant.update).not.toHaveBeenCalled()
  })

  it("PUT returns 409 for a duplicate name", async () => {
    prisma.cvVariant.update.mockRejectedValue({ code: "P2002" })
    const res = await variantPUT(jsonRequest({ name: "Dup" }), ctx("v1"))
    expect(res.status).toBe(409)
  })

  it("DELETE removes a variant by id", async () => {
    prisma.cvVariant.delete.mockResolvedValue({})
    const res = await variantDELETE(jsonRequest({}), ctx("v1"))
    expect(prisma.cvVariant.delete).toHaveBeenCalledWith({
      where: { id: "v1" },
    })
    expect(await res.json()).toEqual({ ok: true })
  })
})
