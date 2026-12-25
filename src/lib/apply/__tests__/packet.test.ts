import { mkdtemp, readFile, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const { prismaMock } = vi.hoisted(() => {
  const model = () => ({
    findUnique: vi.fn(),
    findMany: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
    delete: vi.fn(),
  })
  return {
    prismaMock: {
      application: model(),
      jobPosting: model(),
      cvVariant: model(),
      searchProfile: model(),
      $queryRaw: vi.fn(),
    },
  }
})
vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }))

import type { ProfileSnapshot } from "../../types"
import {
  PacketError,
  aliasFor,
  buildAnswers,
  pickVariant,
  prepareApplication,
} from "../packet"
import { PACKET_ID_SHAPE } from "../status"

const NOW = new Date("2026-12-16T00:00:00Z")

const snapshot: ProfileSnapshot = {
  profile: {
    name: "Sara Bianchi",
    email: "sara@personal.example",
    phone: "+39 333 0000000",
    location: "Padova, Italy",
    summary: "Backend engineer focused on NestJS and TypeScript.",
    githubUrl: "https://github.com/sara",
    linkedinUrl: "https://linkedin.com/in/sara",
    portfolioUrl: null,
  },
  skills: [
    {
      id: "s1",
      name: "TypeScript",
      category: "Languages",
      proficiency: 5,
      yearsExperience: 3,
      notes: null,
    },
  ],
  experiences: [
    {
      id: "e1",
      company: "Aperture",
      role: "Engineer",
      location: "Remote",
      startDate: "2025-01-07",
      endDate: null,
      bullets: [
        { id: "b1", text: "Built NestJS services", skills: [], metric: null },
        { id: "b2", text: "Designed schemas", skills: [], metric: null },
      ],
    },
  ],
  projects: [],
  education: [
    {
      id: "d1",
      institution: "FAST NUCES",
      degree: "Bachelor of Science",
      field: "Computer Science",
      country: "Pakistan",
      startDate: "2019-09-01",
      endDate: "2023-06-30",
    },
    {
      id: "d2",
      institution: "University of Padova",
      degree: "Master of Science",
      field: "Computer Engineering",
      country: "Italy",
      startDate: "2024-10-01",
      endDate: null,
    },
  ],
}

const sp = {
  id: "sp1",
  availabilityAnswer: "Available from February",
  workRightsAuthorized: "No, I need a visa",
  workRightsNeedsSponsorship: "Yes",
  salaryAnswer: null as string | null,
  salaryFloor: 40000 as number | null,
  cvVariantIds: [] as string[],
}

const variant = (
  id: string,
  bullets: string[],
  over: Record<string, unknown> = {},
) => ({
  id,
  name: id,
  summary: `${id} summary`,
  skillOrder: [],
  experienceBulletIds: bullets,
  projectIds: [],
  ...over,
})

const job = {
  id: "job1",
  company: "Acme",
  title: "Backend Engineer",
  description: "Acme builds payment tools. You will write TypeScript services.",
  url: "https://acme.example/jobs/1",
  searchProfileId: "sp1",
  score: {
    score: 4.2,
    requirements: [
      {
        text: "TypeScript",
        must: true,
        covered: true,
        bulletId: "b1",
        evidence: "Built NestJS services",
      },
      {
        text: "Kafka",
        must: true,
        covered: false,
        bulletId: null,
        evidence: null,
      },
      {
        text: "Docker",
        must: false,
        covered: true,
        bulletId: "b2",
        evidence: "Designed schemas",
      },
    ],
  },
}

let root: string
beforeEach(async () => {
  vi.clearAllMocks()
  root = await mkdtemp(path.join(tmpdir(), "tailr-packet-"))
  prismaMock.application.findUnique.mockResolvedValue(null)
  prismaMock.jobPosting.findUnique.mockResolvedValue(job)
  prismaMock.searchProfile.findUnique.mockResolvedValue(sp)
  prismaMock.cvVariant.findMany.mockResolvedValue([
    variant("v1", ["b1"]),
    variant("v2", ["b2"]),
  ])
  prismaMock.cvVariant.findUnique.mockResolvedValue(null)
  let created: Record<string, unknown> = {}
  prismaMock.application.create.mockImplementation(
    async ({ data }: { data: Record<string, unknown> }) => {
      created = {
        ...data,
        status: "prepared",
        summaryText: "",
        coverLetterText: "",
        answers: [],
        pdfPath: null,
        warnings: [],
      }
      return created
    },
  )
  prismaMock.application.update.mockImplementation(
    async ({ data }: { data: Record<string, unknown> }) => ({
      ...created,
      ...data,
    }),
  )
})
afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

const deps = (over: Record<string, unknown> = {}) => ({
  write: vi.fn(async () => ({
    text: "Backend engineer. Built NestJS services.",
    usedFallback: false,
  })),
  letter: vi.fn(async () => ({
    text: "Dear Acme, a letter.",
    warnings: [] as string[],
  })),
  motivation: vi.fn(
    async () => "Acme builds payment tools. That fits my work.",
  ),
  pdf: vi.fn(async () => undefined),
  snapshot: vi.fn(async () => snapshot),
  // A blocklist that is a decision: none to list.
  ingestConfig: () => ({
    blockedClientNames: [] as string[],
    orgCompanies: {},
    currentCompany: null,
    githubAccounts: [],
  }),
  env: { APPLICATION_MAILBOX: "sara@x.com" } as Record<
    string,
    string | undefined
  >,
  outRoot: root,
  now: () => NOW,
  newId: () => "abc123def4567890",
  ...over,
})

describe("aliasFor", () => {
  it("puts the application id after a plus in the mailbox", () => {
    expect(aliasFor("saad@x.com", "abc123")).toBe("saad+abc123@x.com")
  })

  it("refuses a mailbox that already has a plus, or no address", () => {
    expect(() => aliasFor("saad+jobs@x.com", "abc")).toThrow(/plus|\+/i)
    expect(() => aliasFor("not-an-address", "abc")).toThrow()
    expect(() => aliasFor("a@b@c.com", "abc")).toThrow()
    expect(() => aliasFor("saad@x.com", "")).toThrow()
  })
})

describe("buildAnswers", () => {
  const args = (over: Record<string, unknown> = {}) => ({
    profile: snapshot.profile as NonNullable<ProfileSnapshot["profile"]>,
    snapshot,
    alias: "sara+abc@x.com",
    sp,
    motivation: null as string | null,
    now: NOW,
    ...over,
  })
  const byKey = (items: ReturnType<typeof buildAnswers>) =>
    Object.fromEntries(items.map((i) => [i.key, i]))

  it("uses the alias as the email and the profile for the contact items", () => {
    const a = byKey(buildAnswers(args()))
    expect(a.email.value).toBe("sara+abc@x.com")
    expect(a.name.value).toBe("Sara Bianchi")
    expect(a.phone.value).toBe("+39 333 0000000")
    expect(a.location.value).toBe("Padova, Italy")
    expect(a.linkedin.value).toBe("https://linkedin.com/in/sara")
    expect(a.github.value).toBe("https://github.com/sara")
    expect(a.portfolio).toBeUndefined()
    expect(
      Object.values(a).every((i) => !i.value.includes("sara@personal.example")),
    ).toBe(true)
  })

  it("gives the work-rights items the search profile's literal answers", () => {
    const a = byKey(buildAnswers(args()))
    expect(a.work_authorization).toMatchObject({
      kind: "work_rights",
      value: "No, I need a visa",
    })
    expect(a.sponsorship).toMatchObject({ kind: "work_rights", value: "Yes" })
    expect(a.availability).toMatchObject({
      kind: "factual",
      value: "Available from February",
    })
  })

  it("computes the years of experience to one decimal from the dates", () => {
    const a = byKey(buildAnswers(args()))
    expect(a.years_experience.value).toBe("1.9")
    expect(a.years_experience.kind).toBe("factual")
  })

  it("names the highest education, not the latest start", () => {
    const a = byKey(buildAnswers(args()))
    expect(a.education.value).toContain("Master of Science")
    expect(a.education.value).toContain("University of Padova")
  })

  it("has an EEO item that declines to self-identify", () => {
    const a = byKey(buildAnswers(args()))
    expect(a.eeo.kind).toBe("eeo")
    expect(a.eeo.value).toBe("Decline to self-identify")
    expect(a.eeo.label).toMatch(/Gender.*ethnicity.*veteran.*disability/)
  })

  it("uses the salary answer, else a line from the floor, else nothing", () => {
    expect(
      byKey(buildAnswers(args({ sp: { ...sp, salaryAnswer: "45k to 50k" } })))
        .salary,
    ).toMatchObject({
      kind: "salary",
      value: "45k to 50k",
    })
    expect(byKey(buildAnswers(args())).salary.value).toContain("40000")
    // No currency is stored: the label says so, and a written answer needs no note.
    expect(byKey(buildAnswers(args())).salary.label).toMatch(
      /no currency is stored/,
    )
    expect(
      byKey(buildAnswers(args({ sp: { ...sp, salaryAnswer: "45k EUR" } })))
        .salary.label,
    ).toBe("Expected salary")
    expect(
      byKey(
        buildAnswers(
          args({ sp: { ...sp, salaryAnswer: null, salaryFloor: null } }),
        ),
      ).salary,
    ).toBeUndefined()
  })

  it("omits items whose source value is empty", () => {
    const empty = {
      ...sp,
      availabilityAnswer: "  ",
      workRightsAuthorized: null,
      workRightsNeedsSponsorship: "",
    }
    const a = byKey(buildAnswers(args({ sp: empty })))
    expect(a.availability).toBeUndefined()
    expect(a.work_authorization).toBeUndefined()
    expect(a.sponsorship).toBeUndefined()
    const noPhone = byKey(
      buildAnswers(
        args({
          profile: {
            ...(snapshot.profile as object),
            phone: null,
            githubUrl: "",
          },
        }),
      ),
    )
    expect(noPhone.phone).toBeUndefined()
    expect(noPhone.github).toBeUndefined()
  })

  it("adds the motivation as a labelled draft only when there is one", () => {
    expect(byKey(buildAnswers(args())).motivation).toBeUndefined()
    const a = byKey(buildAnswers(args({ motivation: "Acme fits my work." })))
    expect(a.motivation).toMatchObject({
      kind: "draft",
      value: "Acme fits my work.",
    })
    expect(a.motivation.label).toBe(
      "Why this company? (DRAFT: review before using)",
    )
  })
})

describe("pickVariant", () => {
  const v = (id: string, bullets: string[]) => variant(id, bullets)
  it("picks the variant that contains the most matched bullets", () => {
    const reqs = [
      { bulletId: "b1" },
      { bulletId: "b2" },
      { bulletId: "b3" },
      { bulletId: null },
    ]
    expect(
      pickVariant([v("a", ["b1"]), v("b", ["b2", "b3", "b9"])], reqs),
    ).toBe("b")
  })
  it("gives a tie to the first, and null when there are no variants", () => {
    expect(
      pickVariant([v("a", ["b1"]), v("b", ["b1"])], [{ bulletId: "b1" }]),
    ).toBe("a")
    expect(pickVariant([v("a", []), v("b", [])], [])).toBe("a")
    expect(pickVariant([], [{ bulletId: "b1" }])).toBeNull()
  })
})

describe("pickVariant: breaking a tie", () => {
  const v = (
    id: string,
    bullets: string[],
    extra: { poolBulletIds?: string[]; skillOrder?: string[] } = {},
  ) => ({ ...variant(id, bullets), ...extra })

  it("goes by the bullets in the pool when the defaults tie", () => {
    const reqs = [{ bulletId: "b1" }, { bulletId: "b5" }]
    expect(
      pickVariant(
        [v("a", ["b1"]), v("b", ["b1"], { poolBulletIds: ["b5"] })],
        reqs,
      ),
    ).toBe("b")
  })

  it("counts a must-have in the pool for more than a nice-to-have", () => {
    const reqs = [
      { bulletId: "b5", must: false },
      { bulletId: "b6", must: false },
      { bulletId: "b7", must: true },
    ]
    expect(
      pickVariant(
        [
          v("a", [], { poolBulletIds: ["b5", "b6"] }),
          v("b", [], { poolBulletIds: ["b7"] }),
        ],
        reqs,
      ),
    ).toBe("b")
  })

  it("goes by the skills the requirements name when the pool ties too", () => {
    const reqs = [
      { bulletId: null, text: "Experience with AWS and Docker", must: true },
    ]
    expect(
      pickVariant(
        [
          v("a", [], { skillOrder: ["Python"] }),
          v("b", [], { skillOrder: ["AWS", "Docker"] }),
        ],
        reqs,
      ),
    ).toBe("b")
  })

  it("matches a skill whole, not inside another word", () => {
    const reqs = [{ bulletId: null, text: "We use sqlite", must: true }]
    expect(
      pickVariant(
        [
          v("a", [], { skillOrder: ["Go"] }),
          v("b", [], { skillOrder: ["SQL"] }),
        ],
        reqs,
      ),
    ).toBe("a")
  })

  it("lets the default bullets decide first, whatever the pool and skills say", () => {
    const reqs = [
      { bulletId: "b1", text: "AWS", must: true },
      { bulletId: "b5", text: "AWS", must: true },
    ]
    expect(
      pickVariant(
        [
          v("a", ["b1"]),
          v("b", [], { poolBulletIds: ["b1", "b5"], skillOrder: ["AWS"] }),
        ],
        reqs,
      ),
    ).toBe("a")
  })

  it("still gives a full tie to the first variant given", () => {
    const reqs = [{ bulletId: null, text: "Kubernetes", must: true }]
    expect(pickVariant([v("a", []), v("b", [])], reqs)).toBe("a")
  })
})

describe("the packet number", () => {
  it("is the next number of the database counter, and the alias carries it", async () => {
    prismaMock.$queryRaw.mockResolvedValue([{ n: 7n }])
    const app = await prepareApplication("job1", {}, deps({ newId: undefined }))
    expect(app.id).toBe("7")
    expect(app.alias).toBe("sara+7@x.com")
    expect(prismaMock.application.create.mock.calls[0][0].data.id).toBe("7")
  })

  it("accepts a short number as an id and still refuses anything that is not plain", () => {
    for (const ok of ["1", "42", "abc123def4567890"])
      expect(PACKET_ID_SHAPE.test(ok), ok).toBe(true)
    for (const bad of ["", "../1", "A1", "1/2", "1 ", "9".repeat(33)])
      expect(PACKET_ID_SHAPE.test(bad), bad).toBe(false)
  })
})

describe("prepareApplication", () => {
  it("writes the packet and records it on the application", async () => {
    const d = deps()
    const app = await prepareApplication("job1", {}, d)
    expect(app.id).toBe("abc123def4567890")
    expect(app.alias).toBe("sara+abc123def4567890@x.com")
    expect(d.write).toHaveBeenCalledTimes(1)
    expect(d.letter).toHaveBeenCalledTimes(1)
    expect(d.motivation).toHaveBeenCalledTimes(1)

    const created = prismaMock.application.create.mock.calls[0][0].data
    expect(created).toMatchObject({
      id: "abc123def4567890",
      jobId: "job1",
      alias: "sara+abc123def4567890@x.com",
      searchProfileId: "sp1",
      cvVariantId: "v1",
      score: 4.2,
    })
    const update = prismaMock.application.update.mock.calls[0][0]
    expect(update.where).toEqual({ id: "abc123def4567890" })
    expect(update.data.summaryText).toBe(
      "Backend engineer. Built NestJS services.",
    )
    expect(update.data.coverLetterText).toBe("Dear Acme, a letter.")
    expect(update.data.pdfPath).toBe(
      "saved/applications/abc123def4567890/cv.pdf",
    )
    expect(update.data.warnings).toEqual([])
    expect(update.data.answers.map((a: { key: string }) => a.key)).toContain(
      "motivation",
    )
  })

  it("writes the cover letter next to the CV, in a folder named by the application id", async () => {
    await prepareApplication("job1", {}, deps())
    expect(
      await readFile(
        path.join(root, "abc123def4567890", "cover-letter.txt"),
        "utf8",
      ),
    ).toBe("Dear Acme, a letter.")
  })

  it("renders the PDF with the alias as the email, to a path built from the id only", async () => {
    const hostile = {
      ...job,
      company: "../../etc",
      title: "../x",
      id: "../../evil",
    }
    prismaMock.jobPosting.findUnique.mockResolvedValue(hostile)
    const d = deps()
    await prepareApplication("../../evil", {}, d)
    const call = d.pdf.mock.calls[0] as unknown as [
      {
        outPath: string
        profile: { email: string; name: string }
        cv: { selectedSummary: string }
      },
    ]
    expect(call[0].profile.email).toBe("sara+abc123def4567890@x.com")
    expect(call[0].profile.name).toBe("Sara Bianchi")
    expect(call[0].outPath).toBe(path.join(root, "abc123def4567890", "cv.pdf"))
    expect(call[0].cv.selectedSummary).toBe(
      "Backend engineer. Built NestJS services.",
    )
  })

  it("refuses a generated id that is not a plain id", async () => {
    await expect(
      prepareApplication("job1", {}, deps({ newId: () => "../escape" })),
    ).rejects.toBeInstanceOf(PacketError)
    expect(prismaMock.application.create).not.toHaveBeenCalled()
  })

  it("returns the existing application without writing anything again", async () => {
    const existing = {
      id: "old",
      jobId: "job1",
      alias: "a",
      warnings: [],
      createdAt: new Date("2026-01-01"),
    }
    prismaMock.application.findUnique.mockResolvedValue(existing)
    const d = deps()
    const app = await prepareApplication("job1", {}, d)
    expect(app).toBe(existing)
    expect(d.write).not.toHaveBeenCalled()
    expect(d.letter).not.toHaveBeenCalled()
    expect(d.pdf).not.toHaveBeenCalled()
    expect(prismaMock.application.create).not.toHaveBeenCalled()
  })

  it("preparing twice calls the writers once and returns the same application", async () => {
    const d = deps()
    let stored: Record<string, unknown> | null = null
    prismaMock.application.findUnique.mockImplementation(async () => stored)
    prismaMock.application.update.mockImplementation(
      async ({
        where,
        data,
      }: { where: { id: string }; data: Record<string, unknown> }) => {
        stored = {
          id: where.id,
          jobId: "job1",
          createdAt: new Date(),
          ...data,
        }
        return stored
      },
    )
    const first = await prepareApplication("job1", {}, d)
    const second = await prepareApplication("job1", {}, d)
    expect(second).toEqual(first)
    expect(d.write).toHaveBeenCalledTimes(1)
    expect(d.letter).toHaveBeenCalledTimes(1)
    expect(prismaMock.application.create).toHaveBeenCalledTimes(1)
  })

  it("when another request creates the row first, returns that one and writes nothing", async () => {
    const winner = { id: "winner", jobId: "job1" }
    prismaMock.application.findUnique
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(winner)
    prismaMock.application.create.mockRejectedValue(
      Object.assign(new Error("unique"), { code: "P2002" }),
    )
    const d = deps()
    expect(await prepareApplication("job1", {}, d)).toBe(winner)
    expect(d.write).not.toHaveBeenCalled()
    expect(prismaMock.application.update).not.toHaveBeenCalled()
  })

  it("throws an error naming APPLICATION_MAILBOX when it is unset, and creates nothing", async () => {
    for (const env of [
      {},
      { APPLICATION_MAILBOX: "" },
      { APPLICATION_MAILBOX: "  " },
    ]) {
      await expect(
        prepareApplication("job1", {}, deps({ env })),
      ).rejects.toThrow(/APPLICATION_MAILBOX/)
    }
    expect(prismaMock.application.create).not.toHaveBeenCalled()
  })

  it("throws a PacketError with a code for a missing job, score, profile and variant", async () => {
    const code = async (d: ReturnType<typeof deps>) =>
      prepareApplication("job1", {}, d).then(
        () => "none",
        (e: unknown) => (e as PacketError).code,
      )
    prismaMock.jobPosting.findUnique.mockResolvedValue(null)
    expect(await code(deps())).toBe("no_job")
    prismaMock.jobPosting.findUnique.mockResolvedValue({ ...job, score: null })
    expect(await code(deps())).toBe("no_score")
    prismaMock.jobPosting.findUnique.mockResolvedValue(job)
    expect(
      await code(
        deps({ snapshot: vi.fn(async () => ({ ...snapshot, profile: null })) }),
      ),
    ).toBe("no_profile")
    prismaMock.cvVariant.findMany.mockResolvedValue([])
    expect(await code(deps())).toBe("no_variant")
    expect(prismaMock.application.create).not.toHaveBeenCalled()
  })

  it("loads the snapshot with languages and metrics, and passes it to the writers only", async () => {
    const d = deps()
    await prepareApplication("job1", {}, d)
    expect(d.snapshot).toHaveBeenCalledWith({
      includeLanguages: true,
      includeMetrics: true,
    })
    expect((d.write.mock.calls[0] as unknown[])[1]).toEqual(snapshot)
    expect((d.letter.mock.calls[0] as unknown[])[1]).toEqual(snapshot)
    expect((d.motivation.mock.calls[0] as unknown[])[1]).toEqual(snapshot)
  })

  it("gives the writers the posting and the covered requirements with their evidence", async () => {
    const d = deps()
    await prepareApplication("job1", {}, d)
    const input = (
      d.write.mock.calls[0] as unknown as [Record<string, unknown>]
    )[0]
    expect(input).toMatchObject({
      company: "Acme",
      title: "Backend Engineer",
      description: job.description,
      variantSummary: "v1 summary",
    })
    expect(input.pairs).toEqual([
      { requirement: "TypeScript", evidence: "Built NestJS services" },
      { requirement: "Docker", evidence: "Designed schemas" },
    ])
  })

  it("uses the given variant, else the best of the search profile's, else the best of all", async () => {
    prismaMock.cvVariant.findUnique.mockResolvedValue(variant("pick", []))
    await prepareApplication("job1", { cvVariantId: "pick" }, deps())
    expect(
      prismaMock.application.create.mock.calls[0][0].data.cvVariantId,
    ).toBe("pick")

    vi.clearAllMocks()
    prismaMock.application.findUnique.mockResolvedValue(null)
    prismaMock.jobPosting.findUnique.mockResolvedValue(job)
    prismaMock.application.create.mockImplementation(
      async ({ data }: { data: Record<string, unknown> }) => data,
    )
    prismaMock.application.update.mockImplementation(
      async ({ data }: { data: Record<string, unknown> }) => data,
    )
    prismaMock.searchProfile.findUnique.mockResolvedValue({
      ...sp,
      cvVariantIds: ["v2", "v3"],
    })
    prismaMock.cvVariant.findMany.mockImplementation(
      async (args?: { where?: { id?: { in: string[] } } }) =>
        args?.where?.id
          ? [variant("v2", ["b2"]), variant("v3", [])]
          : [variant("v1", ["b1"]), variant("v2", ["b2"])],
    )
    await prepareApplication("job1", {}, deps())
    expect(
      prismaMock.application.create.mock.calls[0][0].data.cvVariantId,
    ).toBe("v2")
  })

  it("asks for the search profile's variants in name order, so a tie always goes to the same one", async () => {
    prismaMock.searchProfile.findUnique.mockResolvedValue({
      ...sp,
      cvVariantIds: ["v2", "v3"],
    })
    prismaMock.cvVariant.findMany.mockResolvedValue([
      variant("v2", []),
      variant("v3", []),
    ])
    await prepareApplication("job1", {}, deps())
    expect(prismaMock.cvVariant.findMany).toHaveBeenCalledWith({
      where: { id: { in: ["v2", "v3"] } },
      orderBy: { name: "asc" },
    })
  })

  it("asks for all variants in name order when the search profile names none", async () => {
    prismaMock.searchProfile.findUnique.mockResolvedValue({
      ...sp,
      cvVariantIds: [],
    })
    prismaMock.cvVariant.findMany.mockResolvedValue([variant("v1", [])])
    await prepareApplication("job1", {}, deps())
    expect(prismaMock.cvVariant.findMany).toHaveBeenCalledWith({
      orderBy: { name: "asc" },
    })
  })

  it("rejects a variant id that does not exist", async () => {
    prismaMock.cvVariant.findUnique.mockResolvedValue(null)
    const err = await prepareApplication(
      "job1",
      { cvVariantId: "nope" },
      deps(),
    ).catch((e: unknown) => e)
    expect((err as PacketError).code).toBe("no_variant")
    expect(prismaMock.application.create).not.toHaveBeenCalled()
  })

  describe("warnings and fallbacks", () => {
    it("puts the cover letter's issues in warnings, the ones about the profile first", async () => {
      const d = deps({
        letter: vi.fn(async () => ({
          text: "A letter",
          warnings: [
            "The letter has 80 words; it must have 120 to 250 words",
            'The number "73%" is not in the profile',
            'Contains the banned phrase "passionate"',
          ],
        })),
      })
      await prepareApplication("job1", {}, d)
      const warnings = prismaMock.application.update.mock.calls[0][0].data
        .warnings as string[]
      expect(warnings).toEqual([
        'Check against your profile: The number "73%" is not in the profile',
        "Style: The letter has 80 words; it must have 120 to 250 words",
        'Style: Contains the banned phrase "passionate"',
      ])
    })

    it("records the summary fallback and its reason", async () => {
      const d = deps({
        write: vi.fn(async () => ({
          text: "VARIANT",
          usedFallback: true,
          reason: "checks_failed",
        })),
      })
      await prepareApplication("job1", {}, d)
      const data = prismaMock.application.update.mock.calls[0][0].data
      expect(data.summaryText).toBe("v1 summary")
      expect(data.warnings).toContain("Summary used the variant fallback")
    })

    it("records a model failure of every writer without any error text", async () => {
      const d = deps({
        write: vi.fn(async () => ({
          text: "VARIANT",
          usedFallback: true,
          reason: "model_error",
        })),
        letter: vi.fn(async () => ({
          text: "",
          warnings: ["The cover letter could not be written: the model failed"],
          reason: "model_error",
        })),
        motivation: vi.fn(async () => null),
      })
      await prepareApplication("job1", {}, d)
      const data = prismaMock.application.update.mock.calls[0][0].data
      expect(data.warnings).toContain("Summary used the variant fallback")
      expect(data.warnings).toContain(
        "Cover letter was not written (model_error)",
      )
      expect(data.coverLetterText).toBe("")
      expect(data.answers.map((a: { key: string }) => a.key)).not.toContain(
        "motivation",
      )
    })

    it("keeps the packet and warns when the PDF cannot be rendered, without the error text", async () => {
      const d = deps({
        pdf: vi.fn(async () => {
          throw new Error("/Users/secret/path chrome crashed")
        }),
      })
      await prepareApplication("job1", {}, d)
      const data = prismaMock.application.update.mock.calls[0][0].data
      expect(data.pdfPath).toBeNull()
      expect(data.warnings).toContain("The CV PDF could not be rendered")
      expect(JSON.stringify(data)).not.toContain("secret")
      expect(prismaMock.application.delete).not.toHaveBeenCalled()
    })

    it("removes the half-made row when something unexpected fails, so a retry starts clean", async () => {
      prismaMock.application.update.mockRejectedValue(new Error("db down"))
      await expect(prepareApplication("job1", {}, deps())).rejects.toThrow(
        "db down",
      )
      expect(prismaMock.application.delete).toHaveBeenCalledWith({
        where: { id: "abc123def4567890" },
      })
    })
  })
})

describe("what the module may touch", () => {
  it("does not import the Gemini path, and sends nothing anywhere", async () => {
    const source = (await import("node:fs")).readFileSync(
      "src/lib/apply/packet.ts",
      "utf8",
    )
    for (const forbidden of [
      "tailoring",
      "@google/genai",
      "fetch(",
      "nodemailer",
      "imapflow",
    ]) {
      expect(source, forbidden).not.toContain(forbidden)
    }
    // The Gemini cover letter module (the file name cover-letter.txt is fine).
    expect(source).not.toMatch(/from ["'][^"']*\/cover-letter["']/)
    // No value import of the JSX renderer (a type import is erased): scripts can import this module.
    expect(source).not.toMatch(
      /^import (?!type)[^\n]*from ["']\.\/render-cv["']/m,
    )
    expect(source).toContain('import("./render-cv")')
  })
})
