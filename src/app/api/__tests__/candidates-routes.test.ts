import type { Candidate } from "@/lib/candidates/draft"
import type { CandidatesFile } from "@/lib/candidates/store"
import { beforeEach, describe, expect, it, vi } from "vitest"

const { prisma, store } = vi.hoisted(() => {
  const store = {
    file: null as unknown,
    decided: [] as string[],
    readCandidates: vi.fn(),
    readState: vi.fn(),
    markDecided: vi.fn(),
  }
  const prisma = {
    experience: { findMany: vi.fn(), findUnique: vi.fn() },
    project: { findMany: vi.fn(), findUnique: vi.fn() },
    skill: { findMany: vi.fn() },
    experienceBullet: { create: vi.fn() },
    projectBullet: { create: vi.fn() },
  }
  return { prisma, store }
})
vi.mock("@/lib/prisma", () => ({ prisma }))
vi.mock("@/lib/candidates/store", () => ({
  readCandidates: store.readCandidates,
  readState: store.readState,
  markDecided: store.markDecided,
}))

import { POST as decidePOST } from "@/app/api/candidates/decide/route"
import { GET as candidatesGET } from "@/app/api/candidates/route"

const candidate = (id: string, over: Partial<Candidate> = {}): Candidate => ({
  id,
  theme: "Payments",
  text: "Built the billing API",
  skills: ["TypeScript"],
  sourceRefs: [],
  suggestedTarget: null,
  redacted: false,
  ...over,
})

const fileOf = (...candidates: Candidate[]): CandidatesFile => ({
  generatedAt: "2026-06-01T00:00:00.000Z",
  activityMetrics: [
    { label: "Stories completed", value: "525", source: "Shortcut" },
  ],
  candidates,
  warnings: [],
})

function post(body: unknown) {
  return new Request("http://localhost/api/candidates/decide", {
    method: "POST",
    body: typeof body === "string" ? body : JSON.stringify(body),
  })
}

const EXP = { kind: "experience" as const, id: "e1" }
const accept = (over: Record<string, unknown> = {}) => ({
  id: "c1",
  action: "accept",
  target: EXP,
  ...over,
})

beforeEach(() => {
  vi.clearAllMocks()
  store.file = fileOf(candidate("c1"), candidate("c2"))
  store.decided = []
  store.readCandidates.mockImplementation(async () => store.file)
  store.readState.mockImplementation(async () => ({
    decided: [...store.decided],
  }))
  store.markDecided.mockImplementation(async (id: string) => {
    store.decided.push(id)
    const f = store.file as CandidatesFile | null
    if (f)
      store.file = { ...f, candidates: f.candidates.filter((c) => c.id !== id) }
  })
  prisma.experience.findUnique.mockResolvedValue({
    id: "e1",
    _count: { bullets: 3 },
  })
  prisma.project.findUnique.mockResolvedValue({
    id: "p1",
    _count: { bullets: 0 },
  })
  prisma.skill.findMany.mockResolvedValue([])
  prisma.experienceBullet.create.mockImplementation(async ({ data }) => ({
    id: "b1",
    ...data,
  }))
  prisma.projectBullet.create.mockImplementation(async ({ data }) => ({
    id: "pb1",
    ...data,
  }))
})

const createdData = () => prisma.experienceBullet.create.mock.calls[0][0].data

describe("GET /api/candidates", () => {
  it("returns file null and the targets when nothing was generated", async () => {
    store.file = null
    prisma.experience.findMany.mockResolvedValue([
      { id: "e1", company: "Acme", role: "Engineer" },
    ])
    prisma.project.findMany.mockResolvedValue([{ id: "p1", name: "Tailr" }])
    const res = await candidatesGET(new Request("http://localhost/"))
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({
      file: null,
      targets: {
        experiences: [{ id: "e1", company: "Acme", role: "Engineer" }],
        projects: [{ id: "p1", name: "Tailr" }],
      },
    })
  })

  it("returns the file and ordered targets", async () => {
    prisma.experience.findMany.mockResolvedValue([])
    prisma.project.findMany.mockResolvedValue([])
    const res = await candidatesGET(new Request("http://localhost/"))
    const body = await res.json()
    expect(body.file.candidates.map((c: Candidate) => c.id)).toEqual([
      "c1",
      "c2",
    ])
    expect(prisma.experience.findMany).toHaveBeenCalledWith({
      orderBy: { order: "asc" },
      select: { id: true, company: true, role: true },
    })
    expect(prisma.project.findMany).toHaveBeenCalledWith({
      orderBy: { order: "asc" },
      select: { id: true, name: true },
    })
  })

  it("leaves out a candidate that is already in the decided list", async () => {
    store.decided.push("c2")
    prisma.experience.findMany.mockResolvedValue([])
    prisma.project.findMany.mockResolvedValue([])
    const body = await (
      await candidatesGET(new Request("http://localhost/"))
    ).json()
    expect(body.file.candidates.map((c: Candidate) => c.id)).toEqual(["c1"])
  })

  it("gives a fixed 500 message when the candidates file cannot be read", async () => {
    store.readCandidates.mockRejectedValue(
      new Error("/secret/path/candidates.json is not valid JSON"),
    )
    const res = await candidatesGET(new Request("http://localhost/"))
    expect(res.status).toBe(500)
    const text = await res.text()
    expect(text).not.toContain("/secret/path")
  })
})

describe("POST /api/candidates/decide: accept", () => {
  it("creates exactly one bullet with the edited text and metric, then marks it decided", async () => {
    const res = await decidePOST(
      post(accept({ text: "  Edited text  ", metric: "40% fewer errors" })),
    )
    expect(res.status).toBe(200)
    expect(prisma.experienceBullet.create).toHaveBeenCalledTimes(1)
    expect(createdData()).toMatchObject({
      experienceId: "e1",
      text: "Edited text",
      metric: "40% fewer errors",
      order: 3,
    })
    expect(store.markDecided).toHaveBeenCalledTimes(1)
    expect(store.markDecided).toHaveBeenCalledWith("c1")
    expect(
      prisma.experienceBullet.create.mock.invocationCallOrder[0],
    ).toBeLessThan(store.markDecided.mock.invocationCallOrder[0])
  })

  it("returns the created bullet", async () => {
    const res = await decidePOST(post(accept()))
    expect((await res.json()).bullet).toMatchObject({
      id: "b1",
      text: "Built the billing API",
    })
  })

  it("uses the candidate's own text when none is sent", async () => {
    await decidePOST(post(accept()))
    expect(createdData().text).toBe("Built the billing API")
  })

  it("puts the bullet after the parent's current bullets", async () => {
    prisma.experience.findUnique.mockResolvedValue({
      id: "e1",
      _count: { bullets: 7 },
    })
    await decidePOST(post(accept()))
    expect(createdData().order).toBe(7)
    expect(prisma.experience.findUnique).toHaveBeenCalledWith({
      where: { id: "e1" },
      select: { id: true, _count: { select: { bullets: true } } },
    })
  })

  it("creates a project bullet for a project target", async () => {
    await decidePOST(post(accept({ target: { kind: "project", id: "p1" } })))
    expect(prisma.projectBullet.create).toHaveBeenCalledTimes(1)
    expect(prisma.experienceBullet.create).not.toHaveBeenCalled()
    expect(prisma.projectBullet.create.mock.calls[0][0].data).toMatchObject({
      projectId: "p1",
      order: 0,
    })
    expect(store.markDecided).toHaveBeenCalledWith("c1")
  })

  it("accepting the same candidate twice creates exactly one bullet; the second is 409", async () => {
    expect((await decidePOST(post(accept()))).status).toBe(200)
    const second = await decidePOST(post(accept()))
    expect(second.status).toBe(409)
    expect(prisma.experienceBullet.create).toHaveBeenCalledTimes(1)
    expect(store.markDecided).toHaveBeenCalledTimes(1)
  })

  it("answers 409 for a candidate that is already in the decided list, without creating", async () => {
    store.decided.push("c1")
    const res = await decidePOST(post(accept()))
    expect(res.status).toBe(409)
    expect(prisma.experienceBullet.create).not.toHaveBeenCalled()
  })

  it("creates one bullet when the same accept arrives twice at once", async () => {
    const results = await Promise.all([
      decidePOST(post(accept())),
      decidePOST(post(accept())),
    ])
    expect(results.map((r) => r.status).sort()).toEqual([200, 409])
    expect(prisma.experienceBullet.create).toHaveBeenCalledTimes(1)
  })

  it("lets a different candidate be accepted while another is in flight", async () => {
    const results = await Promise.all([
      decidePOST(post(accept({ id: "c1" }))),
      decidePOST(post(accept({ id: "c2" }))),
    ])
    expect(results.map((r) => r.status)).toEqual([200, 200])
    expect(prisma.experienceBullet.create).toHaveBeenCalledTimes(2)
  })

  it("releases the in-flight guard after a failure so the user can retry", async () => {
    prisma.experienceBullet.create.mockRejectedValueOnce(new Error("db down"))
    expect((await decidePOST(post(accept()))).status).toBe(500)
    expect((await decidePOST(post(accept()))).status).toBe(200)
  })

  it("is 400 without a target, and creates and marks nothing", async () => {
    const res = await decidePOST(post({ id: "c1", action: "accept" }))
    expect(res.status).toBe(400)
    expect(prisma.experienceBullet.create).not.toHaveBeenCalled()
    expect(store.markDecided).not.toHaveBeenCalled()
  })

  it.each([
    { kind: "experience" },
    { id: "e1" },
    { kind: "education", id: "x" },
    { kind: "experience", id: "" },
    "e1",
  ])("is 400 for a malformed target %j", async (target) => {
    expect((await decidePOST(post(accept({ target })))).status).toBe(400)
    expect(prisma.experienceBullet.create).not.toHaveBeenCalled()
  })

  it.each(["", "   ", "\n\t"])("is 400 for empty text %j", async (text) => {
    const res = await decidePOST(post(accept({ text })))
    expect(res.status).toBe(400)
    expect(prisma.experienceBullet.create).not.toHaveBeenCalled()
    expect(store.markDecided).not.toHaveBeenCalled()
  })

  it("is 404 for a target that does not exist and leaves the candidate undecided", async () => {
    prisma.experience.findUnique.mockResolvedValue(null)
    const res = await decidePOST(post(accept()))
    expect(res.status).toBe(404)
    expect(prisma.experienceBullet.create).not.toHaveBeenCalled()
    expect(store.markDecided).not.toHaveBeenCalled()
  })

  it("is 500 and leaves the candidate undecided when the bullet cannot be created", async () => {
    prisma.experienceBullet.create.mockRejectedValue(
      new Error("connection lost to postgres://u:p@h/db"),
    )
    const res = await decidePOST(post(accept()))
    expect(res.status).toBe(500)
    const text = await res.text()
    expect(text).not.toContain("postgres://")
    expect(JSON.parse(text).bulletCreated).toBe(false)
    expect(store.markDecided).not.toHaveBeenCalled()
  })

  it("says so when the bullet was created but the decision could not be saved", async () => {
    store.markDecided.mockRejectedValue(new Error("disk full"))
    const res = await decidePOST(post(accept()))
    expect(res.status).toBe(500)
    const body = await res.json()
    expect(body.error).toMatch(/bullet was created/)
    // the page follows this field, not the wording
    expect(body.bulletCreated).toBe(true)
    expect(prisma.experienceBullet.create).toHaveBeenCalledTimes(1)
  })
})

describe("POST /api/candidates/decide: metric", () => {
  it.each([
    ["40% fewer errors", "40% fewer errors"],
    ["  40%  ", "40%"],
    ["", null],
    ["   ", null],
    [null, null],
    [undefined, null],
  ])("stores metric %j as %j", async (metric, expected) => {
    await decidePOST(post(accept({ metric })))
    expect(createdData().metric).toBe(expected)
  })

  it.each([40, true, ["x"], { a: 1 }])(
    "is 400 for a non-string metric %j",
    async (metric) => {
      const res = await decidePOST(post(accept({ metric })))
      expect(res.status).toBe(400)
      expect(prisma.experienceBullet.create).not.toHaveBeenCalled()
    },
  )
})

describe("POST /api/candidates/decide: skills", () => {
  const skills = () => createdData().skills.connectOrCreate

  it("creates a new skill with the default level via connectOrCreate on name", async () => {
    await decidePOST(post(accept({ skills: ["Go"] })))
    expect(skills()).toEqual([
      {
        where: { name: "Go" },
        create: {
          name: "Go",
          category: "Other",
          proficiency: 2,
          yearsExperience: 0,
        },
      },
    ])
  })

  it("reuses an existing skill whose name differs only by case or spacing", async () => {
    prisma.skill.findMany.mockResolvedValue([
      { name: "TypeScript" },
      { name: "PostgreSQL" },
    ])
    await decidePOST(
      post(accept({ skills: ["typescript", " POSTGRESQL ", "Rust"] })),
    )
    expect(
      skills().map((s: { where: { name: string } }) => s.where.name),
    ).toEqual(["TypeScript", "PostgreSQL", "Rust"])
    expect(skills()[0].create.name).toBe("TypeScript")
  })

  it("never asks the database to create a case-variant duplicate", async () => {
    prisma.skill.findMany.mockResolvedValue([{ name: "Go" }])
    await decidePOST(post(accept({ skills: ["GO", "go"] })))
    expect(skills()).toHaveLength(1)
    expect(skills()[0].where.name).toBe("Go")
  })

  it("drops blanks and repeats, keeping the first spelling", async () => {
    await decidePOST(
      post(accept({ skills: ["Rust", "", "  ", "rust", "RUST", "Go"] })),
    )
    expect(
      skills().map((s: { where: { name: string } }) => s.where.name),
    ).toEqual(["Rust", "Go"])
  })

  it("connects nothing when there are no skills, or none are sent", async () => {
    await decidePOST(post(accept({ skills: [] })))
    expect(skills()).toEqual([])
    prisma.experienceBullet.create.mockClear()
    store.decided.length = 0
    store.file = fileOf(candidate("c1"))
    await decidePOST(post(accept()))
    expect(skills()).toEqual([])
  })

  it.each([
    ["Go"],
    [[1, 2]],
    [[["x"]]],
    [{ a: 1 }],
    [
      Array(21)
        .fill("x")
        .map((_, i) => `s${i}`),
    ],
    [["x".repeat(81)]],
  ])("is 400 for invalid skills %j", async (value) => {
    const res = await decidePOST(post(accept({ skills: value })))
    expect(res.status).toBe(400)
    expect(prisma.experienceBullet.create).not.toHaveBeenCalled()
  })

  it("retries once when a concurrent request created the skill first (duplicate key)", async () => {
    prisma.experienceBullet.create
      .mockRejectedValueOnce({ code: "P2002" })
      .mockImplementation(async ({ data }) => ({ id: "b1", ...data }))
    prisma.skill.findMany
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([{ name: "Go" }])
    const res = await decidePOST(post(accept({ skills: ["go"] })))
    expect(res.status).toBe(200)
    expect(prisma.experienceBullet.create).toHaveBeenCalledTimes(2)
    expect(
      prisma.experienceBullet.create.mock.calls[1][0].data.skills
        .connectOrCreate[0].where.name,
    ).toBe("Go")
    expect(store.markDecided).toHaveBeenCalledTimes(1)
  })

  it("gives up with a 500 after a second duplicate-key failure", async () => {
    prisma.experienceBullet.create.mockRejectedValue({ code: "P2002" })
    const res = await decidePOST(post(accept({ skills: ["go"] })))
    expect(res.status).toBe(500)
    expect(prisma.experienceBullet.create).toHaveBeenCalledTimes(2)
    expect(store.markDecided).not.toHaveBeenCalled()
  })
})

describe("POST /api/candidates/decide: reject, unknown ids and bad bodies", () => {
  it("reject only marks the candidate decided", async () => {
    const res = await decidePOST(post({ id: "c1", action: "reject" }))
    expect(res.status).toBe(200)
    expect(store.markDecided).toHaveBeenCalledWith("c1")
    expect(prisma.experienceBullet.create).not.toHaveBeenCalled()
    expect(prisma.projectBullet.create).not.toHaveBeenCalled()
    expect(prisma.experience.findUnique).not.toHaveBeenCalled()
    expect(prisma.skill.findMany).not.toHaveBeenCalled()
  })

  it("reject ignores edited fields, even invalid-looking text", async () => {
    const res = await decidePOST(
      post({ id: "c1", action: "reject", text: "", metric: null }),
    )
    expect(res.status).toBe(200)
    expect(store.markDecided).toHaveBeenCalledWith("c1")
  })

  it("rejecting twice answers 409 the second time", async () => {
    await decidePOST(post({ id: "c1", action: "reject" }))
    expect(
      (await decidePOST(post({ id: "c1", action: "reject" }))).status,
    ).toBe(409)
    expect(store.markDecided).toHaveBeenCalledTimes(1)
  })

  it("is 404 for an unknown id, for accept and for reject", async () => {
    expect((await decidePOST(post(accept({ id: "nope" })))).status).toBe(404)
    expect(
      (await decidePOST(post({ id: "nope", action: "reject" }))).status,
    ).toBe(404)
    expect(store.markDecided).not.toHaveBeenCalled()
    expect(prisma.experienceBullet.create).not.toHaveBeenCalled()
  })

  it("is 404 when nothing was generated", async () => {
    store.file = null
    expect((await decidePOST(post(accept()))).status).toBe(404)
  })

  it("answers 409 before 404: a decided id that has left the file is 'already decided'", async () => {
    store.file = fileOf(candidate("c2"))
    store.decided.push("c1")
    expect((await decidePOST(post(accept()))).status).toBe(409)
  })

  it.each([
    ["not json", "{ nope"],
    ["an array", "[]"],
    ["no id", JSON.stringify({ action: "reject" })],
    ["an empty id", JSON.stringify({ id: "", action: "reject" })],
    ["no action", JSON.stringify({ id: "c1" })],
    ["a bad action", JSON.stringify({ id: "c1", action: "delete" })],
    ["a numeric id", JSON.stringify({ id: 5, action: "reject" })],
  ])("is 400 for %s", async (_label, body) => {
    const res = await decidePOST(post(body))
    expect(res.status).toBe(400)
    expect(store.markDecided).not.toHaveBeenCalled()
  })

  it("reads the candidates file and the decided state only through the store", async () => {
    await decidePOST(post({ id: "c1", action: "reject" }))
    expect(store.readState).toHaveBeenCalled()
    expect(store.readCandidates).toHaveBeenCalled()
  })
})
