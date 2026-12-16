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
      profile: model(),
      skill: model(),
      experience: model(),
      project: model(),
      education: model(),
      experienceBullet: model(),
      projectBullet: model(),
    },
  }
})
vi.mock("@/lib/prisma", () => ({ prisma }))

import {
  DELETE as eduDELETE,
  PUT as eduPUT,
} from "@/app/api/education/[id]/route"
import { GET as eduGET, POST as eduPOST } from "@/app/api/education/route"
import {
  DELETE as expBulletDELETE,
  PUT as expBulletPUT,
} from "@/app/api/experience-bullets/[id]/route"
import { POST as expBulletPOST } from "@/app/api/experiences/[id]/bullets/route"
import {
  DELETE as expDELETE,
  PUT as expPUT,
} from "@/app/api/experiences/[id]/route"
import { GET as expGET, POST as expPOST } from "@/app/api/experiences/route"
import { GET as profileGET, PUT as profilePUT } from "@/app/api/profile/route"
import {
  DELETE as projBulletDELETE,
  PUT as projBulletPUT,
} from "@/app/api/project-bullets/[id]/route"
import { POST as projBulletPOST } from "@/app/api/projects/[id]/bullets/route"
import {
  DELETE as projDELETE,
  PUT as projPUT,
} from "@/app/api/projects/[id]/route"
import { GET as projGET, POST as projPOST } from "@/app/api/projects/route"
import {
  DELETE as skillDELETE,
  PUT as skillPUT,
} from "@/app/api/skills/[id]/route"
import { GET as skillsGET, POST as skillsPOST } from "@/app/api/skills/route"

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

describe("profile route", () => {
  it("GET returns the first profile", async () => {
    prisma.profile.findFirst.mockResolvedValue({ id: "p", name: "Ada" })
    const res = await profileGET(new Request("http://localhost/"))
    expect(await res.json()).toEqual({ id: "p", name: "Ada" })
  })

  it("PUT creates when no profile exists, coercing empty optionals to null", async () => {
    prisma.profile.findFirst.mockResolvedValue(null)
    prisma.profile.create.mockImplementation(({ data }) => ({
      id: "new",
      ...data,
    }))

    const res = await profilePUT(
      jsonRequest({ name: "Ada", email: "a@b.com", summary: "s" }),
    )
    expect(prisma.profile.create).toHaveBeenCalledOnce()
    expect(prisma.profile.update).not.toHaveBeenCalled()
    const data = prisma.profile.create.mock.calls[0][0].data
    expect(data).toMatchObject({
      name: "Ada",
      email: "a@b.com",
      phone: null,
      location: null,
      githubUrl: null,
    })
    expect((await res.json()).id).toBe("new")
  })

  it("PUT updates the existing profile by id", async () => {
    prisma.profile.findFirst.mockResolvedValue({ id: "existing" })
    prisma.profile.update.mockImplementation(({ data }) => data)

    await profilePUT(jsonRequest({ name: "Grace", email: "g@b.com" }))
    expect(prisma.profile.update).toHaveBeenCalledOnce()
    expect(prisma.profile.update.mock.calls[0][0].where).toEqual({
      id: "existing",
    })
  })

  it("PUT defaults missing name/email/summary to empty strings", async () => {
    prisma.profile.findFirst.mockResolvedValue(null)
    prisma.profile.create.mockImplementation(({ data }) => data)
    await profilePUT(jsonRequest({}))
    const data = prisma.profile.create.mock.calls[0][0].data
    expect(data.name).toBe("")
    expect(data.email).toBe("")
    expect(data.summary).toBe("")
  })
})

describe("skills routes", () => {
  it("GET lists skills ordered by category then name", async () => {
    prisma.skill.findMany.mockResolvedValue([{ id: "s1" }])
    await skillsGET(new Request("http://localhost/"))
    expect(prisma.skill.findMany).toHaveBeenCalledWith({
      orderBy: [{ category: "asc" }, { name: "asc" }],
    })
  })

  it("POST coerces numeric fields and nulls empty notes", async () => {
    prisma.skill.create.mockImplementation(({ data }) => data)
    await skillsPOST(
      jsonRequest({
        name: "TS",
        category: "Lang",
        proficiency: "5",
        yearsExperience: "6.5",
        notes: "",
      }),
    )
    const data = prisma.skill.create.mock.calls[0][0].data
    expect(data.proficiency).toBe(5)
    expect(data.yearsExperience).toBe(6.5)
    expect(data.notes).toBeNull()
  })

  it("PUT updates a skill by id with coerced numbers", async () => {
    prisma.skill.update.mockImplementation(({ data }) => data)
    await skillPUT(
      jsonRequest({
        name: "Go",
        category: "Lang",
        proficiency: "4",
        yearsExperience: "2",
        notes: "x",
      }),
      ctx("s9"),
    )
    expect(prisma.skill.update.mock.calls[0][0].where).toEqual({ id: "s9" })
    expect(prisma.skill.update.mock.calls[0][0].data.proficiency).toBe(4)
  })

  it("DELETE removes a skill by id and returns ok", async () => {
    prisma.skill.delete.mockResolvedValue({})
    const res = await skillDELETE(jsonRequest({}), ctx("s9"))
    expect(prisma.skill.delete).toHaveBeenCalledWith({ where: { id: "s9" } })
    expect(await res.json()).toEqual({ ok: true })
  })
})

describe("education routes", () => {
  it("GET lists education ordered by order", async () => {
    prisma.education.findMany.mockResolvedValue([])
    await eduGET(new Request("http://localhost/"))
    expect(prisma.education.findMany).toHaveBeenCalledWith({
      orderBy: { order: "asc" },
    })
  })

  it("POST converts dates, nulls empty optionals, defaults order to 0", async () => {
    prisma.education.create.mockImplementation(({ data }) => data)
    await eduPOST(
      jsonRequest({
        institution: "Uni",
        degree: "BSc",
        field: "",
        country: "",
        startDate: "2015-09-01",
      }),
    )
    const data = prisma.education.create.mock.calls[0][0].data
    expect(data.startDate).toBeInstanceOf(Date)
    expect(data.startDate.toISOString().slice(0, 10)).toBe("2015-09-01")
    expect(data.endDate).toBeNull()
    expect(data.field).toBeNull()
    expect(data.country).toBeNull()
    expect(data.order).toBe(0)
  })

  it("POST keeps a provided endDate and order", async () => {
    prisma.education.create.mockImplementation(({ data }) => data)
    await eduPOST(
      jsonRequest({
        institution: "Uni",
        degree: "BSc",
        startDate: "2015-09-01",
        endDate: "2019-06-01",
        order: 3,
      }),
    )
    const data = prisma.education.create.mock.calls[0][0].data
    expect(data.endDate.toISOString().slice(0, 10)).toBe("2019-06-01")
    expect(data.order).toBe(3)
  })

  it("PUT updates education by id", async () => {
    prisma.education.update.mockImplementation(({ data }) => data)
    await eduPUT(
      jsonRequest({
        institution: "Uni",
        degree: "BSc",
        startDate: "2015-09-01",
      }),
      ctx("ed1"),
    )
    expect(prisma.education.update.mock.calls[0][0].where).toEqual({
      id: "ed1",
    })
  })

  it("DELETE removes education by id", async () => {
    prisma.education.delete.mockResolvedValue({})
    const res = await eduDELETE(jsonRequest({}), ctx("ed1"))
    expect(prisma.education.delete).toHaveBeenCalledWith({
      where: { id: "ed1" },
    })
    expect(await res.json()).toEqual({ ok: true })
  })
})

describe("experiences routes", () => {
  it("GET includes ordered bullets with skills", async () => {
    prisma.experience.findMany.mockResolvedValue([])
    await expGET(new Request("http://localhost/"))
    expect(prisma.experience.findMany).toHaveBeenCalledWith({
      orderBy: { order: "asc" },
      include: {
        bullets: { orderBy: { order: "asc" }, include: { skills: true } },
      },
    })
  })

  it("POST converts startDate, nulls empty location, null endDate", async () => {
    prisma.experience.create.mockImplementation(({ data }) => data)
    await expPOST(
      jsonRequest({
        company: "Co",
        role: "Eng",
        location: "",
        startDate: "2020-01-01",
      }),
    )
    const data = prisma.experience.create.mock.calls[0][0].data
    expect(data.startDate).toBeInstanceOf(Date)
    expect(data.location).toBeNull()
    expect(data.endDate).toBeNull()
    expect(data.order).toBe(0)
  })

  it("PUT updates an experience by id", async () => {
    prisma.experience.update.mockImplementation(({ data }) => data)
    await expPUT(
      jsonRequest({ company: "Co", role: "Eng", startDate: "2020-01-01" }),
      ctx("e1"),
    )
    expect(prisma.experience.update.mock.calls[0][0].where).toEqual({
      id: "e1",
    })
  })

  it("DELETE removes an experience by id", async () => {
    prisma.experience.delete.mockResolvedValue({})
    const res = await expDELETE(jsonRequest({}), ctx("e1"))
    expect(prisma.experience.delete).toHaveBeenCalledWith({
      where: { id: "e1" },
    })
    expect(await res.json()).toEqual({ ok: true })
  })
})

describe("projects routes", () => {
  it("GET includes ordered bullets with skills", async () => {
    prisma.project.findMany.mockResolvedValue([])
    await projGET(new Request("http://localhost/"))
    expect(prisma.project.findMany).toHaveBeenCalledWith({
      orderBy: { order: "asc" },
      include: {
        bullets: { orderBy: { order: "asc" }, include: { skills: true } },
      },
    })
  })

  it("POST nulls empty link and defaults order", async () => {
    prisma.project.create.mockImplementation(({ data }) => data)
    await projPOST(
      jsonRequest({ name: "P", description: "d", techUsed: "TS", link: "" }),
    )
    const data = prisma.project.create.mock.calls[0][0].data
    expect(data.link).toBeNull()
    expect(data.order).toBe(0)
  })

  it("PUT updates a project by id", async () => {
    prisma.project.update.mockImplementation(({ data }) => data)
    await projPUT(
      jsonRequest({ name: "P", description: "d", techUsed: "TS" }),
      ctx("p1"),
    )
    expect(prisma.project.update.mock.calls[0][0].where).toEqual({ id: "p1" })
  })

  it("DELETE removes a project by id", async () => {
    prisma.project.delete.mockResolvedValue({})
    const res = await projDELETE(jsonRequest({}), ctx("p1"))
    expect(prisma.project.delete).toHaveBeenCalledWith({ where: { id: "p1" } })
    expect(await res.json()).toEqual({ ok: true })
  })
})

describe("experience bullets routes", () => {
  it("POST connects provided skillIds and sets experienceId from params", async () => {
    prisma.experienceBullet.create.mockImplementation(({ data }) => data)
    await expBulletPOST(
      jsonRequest({ text: "Did things", order: 2, skillIds: ["s1", "s2"] }),
      ctx("e1"),
    )
    const data = prisma.experienceBullet.create.mock.calls[0][0].data
    expect(data.experienceId).toBe("e1")
    expect(data.order).toBe(2)
    expect(data.skills).toEqual({ connect: [{ id: "s1" }, { id: "s2" }] })
  })

  it("POST defaults skillIds to an empty connect list when not an array", async () => {
    prisma.experienceBullet.create.mockImplementation(({ data }) => data)
    await expBulletPOST(jsonRequest({ text: "x" }), ctx("e1"))
    const data = prisma.experienceBullet.create.mock.calls[0][0].data
    expect(data.skills).toEqual({ connect: [] })
    expect(data.order).toBe(0)
  })

  it("PUT uses set (not connect) to replace skills", async () => {
    prisma.experienceBullet.update.mockImplementation(({ data }) => data)
    await expBulletPUT(jsonRequest({ text: "y", skillIds: ["s3"] }), ctx("b1"))
    const call = prisma.experienceBullet.update.mock.calls[0][0]
    expect(call.where).toEqual({ id: "b1" })
    expect(call.data.skills).toEqual({ set: [{ id: "s3" }] })
  })

  it("DELETE removes an experience bullet by id", async () => {
    prisma.experienceBullet.delete.mockResolvedValue({})
    const res = await expBulletDELETE(jsonRequest({}), ctx("b1"))
    expect(prisma.experienceBullet.delete).toHaveBeenCalledWith({
      where: { id: "b1" },
    })
    expect(await res.json()).toEqual({ ok: true })
  })
})

describe("project bullets routes", () => {
  it("POST connects provided skillIds and sets projectId from params", async () => {
    prisma.projectBullet.create.mockImplementation(({ data }) => data)
    await projBulletPOST(
      jsonRequest({ text: "Built", skillIds: ["s1"] }),
      ctx("p1"),
    )
    const data = prisma.projectBullet.create.mock.calls[0][0].data
    expect(data.projectId).toBe("p1")
    expect(data.skills).toEqual({ connect: [{ id: "s1" }] })
  })

  it("PUT uses set to replace skills", async () => {
    prisma.projectBullet.update.mockImplementation(({ data }) => data)
    await projBulletPUT(jsonRequest({ text: "z", skillIds: [] }), ctx("pb1"))
    const call = prisma.projectBullet.update.mock.calls[0][0]
    expect(call.where).toEqual({ id: "pb1" })
    expect(call.data.skills).toEqual({ set: [] })
  })

  it("DELETE removes a project bullet by id", async () => {
    prisma.projectBullet.delete.mockResolvedValue({})
    const res = await projBulletDELETE(jsonRequest({}), ctx("pb1"))
    expect(prisma.projectBullet.delete).toHaveBeenCalledWith({
      where: { id: "pb1" },
    })
    expect(await res.json()).toEqual({ ok: true })
  })
})

describe("bullet metric", () => {
  it("experience bullet POST passes metric into create", async () => {
    prisma.experienceBullet.create.mockImplementation(({ data }) => data)
    await expBulletPOST(
      jsonRequest({ text: "x", metric: "40% fewer errors" }),
      ctx("e1"),
    )
    const data = prisma.experienceBullet.create.mock.calls[0][0].data
    expect(data.metric).toBe("40% fewer errors")
  })

  it("project bullet POST passes metric into create", async () => {
    prisma.projectBullet.create.mockImplementation(({ data }) => data)
    await projBulletPOST(
      jsonRequest({ text: "x", metric: "40% fewer errors" }),
      ctx("p1"),
    )
    const data = prisma.projectBullet.create.mock.calls[0][0].data
    expect(data.metric).toBe("40% fewer errors")
  })

  it("experience bullet PUT passes metric null and undefined through", async () => {
    prisma.experienceBullet.update.mockImplementation(({ data }) => data)
    await expBulletPUT(jsonRequest({ text: "y", metric: null }), ctx("b1"))
    await expBulletPUT(jsonRequest({ text: "y" }), ctx("b1"))
    const calls = prisma.experienceBullet.update.mock.calls
    expect(calls[0][0].data.metric).toBeNull()
    expect(calls[1][0].data.metric).toBeUndefined()
    expect("metric" in calls[1][0].data).toBe(true)
  })

  it("project bullet PUT passes metric null and undefined through", async () => {
    prisma.projectBullet.update.mockImplementation(({ data }) => data)
    await projBulletPUT(jsonRequest({ text: "z", metric: null }), ctx("pb1"))
    await projBulletPUT(jsonRequest({ text: "z" }), ctx("pb1"))
    const calls = prisma.projectBullet.update.mock.calls
    expect(calls[0][0].data.metric).toBeNull()
    expect(calls[1][0].data.metric).toBeUndefined()
    expect("metric" in calls[1][0].data).toBe(true)
  })

  it("POST without metric passes metric undefined", async () => {
    prisma.experienceBullet.create.mockImplementation(({ data }) => data)
    await expBulletPOST(jsonRequest({ text: "x" }), ctx("e1"))
    const data = prisma.experienceBullet.create.mock.calls[0][0].data
    expect(data.metric).toBeUndefined()
    expect("metric" in data).toBe(true)
  })
})
