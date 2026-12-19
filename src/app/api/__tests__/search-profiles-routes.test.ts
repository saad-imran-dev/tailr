import { beforeEach, describe, expect, it, vi } from "vitest"

const { prisma } = vi.hoisted(() => ({
  prisma: {
    searchProfile: {
      findMany: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
      delete: vi.fn(),
    },
  },
}))
vi.mock("@/lib/prisma", () => ({ prisma }))

import {
  DELETE as profileDELETE,
  PUT as profilePUT,
} from "@/app/api/search-profiles/[id]/route"
import {
  GET as profilesGET,
  POST as profilesPOST,
} from "@/app/api/search-profiles/route"
import { POST as startersPOST } from "@/app/api/search-profiles/starters/route"
import { STARTER_PROFILES } from "@/lib/search-profiles"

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

describe("search-profiles collection route", () => {
  it("GET lists profiles ordered by name", async () => {
    prisma.searchProfile.findMany.mockResolvedValue([{ id: "s1" }])
    const res = await profilesGET(new Request("http://localhost/"))
    expect(prisma.searchProfile.findMany).toHaveBeenCalledWith({
      orderBy: { name: "asc" },
    })
    expect(await res.json()).toEqual([{ id: "s1" }])
  })

  it("POST creates a validated profile", async () => {
    prisma.searchProfile.create.mockImplementation(({ data }) => data)
    const res = await profilesPOST(
      jsonRequest({ name: "a", jobTypes: ["internship"], minScore: 4 }),
    )
    const data = prisma.searchProfile.create.mock.calls[0][0].data
    expect(data.name).toBe("a")
    expect(data.minScore).toBe(4)
    expect(data.languages).toEqual(["en"])
    expect((await res.json()).name).toBe("a")
  })

  it("POST returns 400 for invalid input", async () => {
    const res = await profilesPOST(jsonRequest({ name: "a", minScore: 6 }))
    expect(res.status).toBe(400)
    expect(prisma.searchProfile.create).not.toHaveBeenCalled()
  })

  it("POST returns 409 for a duplicate name", async () => {
    prisma.searchProfile.create.mockRejectedValue({ code: "P2002" })
    const res = await profilesPOST(jsonRequest({ name: "a" }))
    expect(res.status).toBe(409)
  })
})

describe("search-profiles [id] route", () => {
  it("PUT updates only the given fields", async () => {
    prisma.searchProfile.update.mockImplementation(({ data }) => data)
    await profilePUT(jsonRequest({ enabled: false }), ctx("s1"))
    const call = prisma.searchProfile.update.mock.calls[0][0]
    expect(call.where).toEqual({ id: "s1" })
    expect(call.data).toStrictEqual({ enabled: false })
  })

  it("PUT returns 400 for invalid input", async () => {
    const res = await profilePUT(jsonRequest({ languages: ["it"] }), ctx("s1"))
    expect(res.status).toBe(400)
  })

  it("PUT returns 409 for a duplicate name", async () => {
    prisma.searchProfile.update.mockRejectedValue({ code: "P2002" })
    const res = await profilePUT(jsonRequest({ name: "dup" }), ctx("s1"))
    expect(res.status).toBe(409)
  })

  it("DELETE removes by id", async () => {
    prisma.searchProfile.delete.mockResolvedValue({})
    const res = await profileDELETE(jsonRequest({}), ctx("s1"))
    expect(prisma.searchProfile.delete).toHaveBeenCalledWith({
      where: { id: "s1" },
    })
    expect(await res.json()).toEqual({ ok: true })
  })
})

describe("starters route", () => {
  it("creates each starter once across two calls", async () => {
    const store: string[] = []
    prisma.searchProfile.findMany.mockImplementation(async () =>
      store.map((name) => ({ name })),
    )
    prisma.searchProfile.create.mockImplementation(async ({ data }) => {
      store.push(data.name)
      return data
    })

    const first = await (
      await startersPOST(new Request("http://localhost/"))
    ).json()
    const second = await (
      await startersPOST(new Request("http://localhost/"))
    ).json()

    expect(first.created).toEqual(STARTER_PROFILES.map((p) => p.name))
    expect(second.created).toEqual([])
    expect(prisma.searchProfile.create).toHaveBeenCalledTimes(
      STARTER_PROFILES.length,
    )
  })
})
