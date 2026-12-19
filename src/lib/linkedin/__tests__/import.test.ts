import { beforeEach, describe, expect, it, vi } from "vitest"

type Row = Record<string, unknown>

const { prisma, db } = vi.hoisted(() => {
  const db = {
    experience: [] as Row[],
    education: [] as Row[],
    skill: [] as Row[],
    certification: [] as Row[],
    language: [] as Row[],
    profile: [] as Row[],
  }
  const model = (rows: Row[]) => ({
    findMany: vi.fn(async () => rows),
    create: vi.fn(async ({ data }: { data: Row }) => {
      rows.push(data)
      return data
    }),
    update: vi.fn(),
  })
  const prisma = {
    experience: model(db.experience),
    experienceBullet: { create: vi.fn(), update: vi.fn() },
    education: model(db.education),
    skill: model(db.skill),
    certification: model(db.certification),
    language: model(db.language),
    profile: {
      findFirst: vi.fn(async () => db.profile[0] ?? null),
      update: vi.fn(async ({ data }: { data: Row }) => {
        Object.assign(db.profile[0], data)
        return db.profile[0]
      }),
      create: vi.fn(),
    },
  }
  return { prisma, db }
})
vi.mock("@/lib/prisma", () => ({ prisma }))

import { importLinkedIn } from "../import"
import type { ParsedLinkedIn } from "../parse"

const utc = (y: number, m = 0, d = 1) => new Date(Date.UTC(y, m, d))

function parsed(over: Partial<ParsedLinkedIn> = {}): ParsedLinkedIn {
  return {
    summary: null,
    location: null,
    positions: [],
    education: [],
    skills: [],
    certifications: [],
    languages: [],
    ...over,
  }
}

const position = (over: Partial<ParsedLinkedIn["positions"][number]> = {}) => ({
  company: "Acme",
  role: "Engineer",
  location: "Milan",
  startDate: utc(2022, 0),
  endDate: null,
  description: null,
  ...over,
})

beforeEach(() => {
  vi.clearAllMocks()
  for (const rows of Object.values(db)) rows.length = 0
})

describe("importLinkedIn experiences", () => {
  it("creates an experience with one bullet per description line", async () => {
    const out = await importLinkedIn(
      parsed({
        positions: [
          position({
            description:
              "• Built the API\n- Cut latency\n* Mentored two juniors\n\n   \n-5% error rate\nPlain line\r\nLast",
          }),
        ],
      }),
    )
    expect(out.experiences).toEqual({ created: 1, skipped: 0 })
    const data = prisma.experience.create.mock.calls[0][0].data as Row
    expect(data).toMatchObject({
      company: "Acme",
      role: "Engineer",
      location: "Milan",
      startDate: utc(2022, 0),
      endDate: null,
      order: 0,
    })
    const bullets = (
      data.bullets as { create: { text: string; order: number }[] }
    ).create
    expect(bullets.map((b) => b.text)).toEqual([
      "Built the API",
      "Cut latency",
      "Mentored two juniors",
      "-5% error rate",
      "Plain line",
      "Last",
    ])
    expect(bullets.map((b) => b.order)).toEqual([0, 1, 2, 3, 4, 5])
  })

  it("creates an experience without bullets when there is no description", async () => {
    await importLinkedIn(parsed({ positions: [position()] }))
    const data = prisma.experience.create.mock.calls[0][0].data as Row
    expect((data.bullets as { create: unknown[] }).create).toEqual([])
  })

  it("uses the position's index in the file as its order, skipped ones included", async () => {
    db.experience.push({
      company: "Acme",
      role: "Engineer",
      startDate: utc(2022, 0),
    })
    await importLinkedIn(
      parsed({
        positions: [
          position(),
          position({ company: "Beta" }),
          position({ company: "Gamma" }),
        ],
      }),
    )
    const orders = prisma.experience.create.mock.calls.map(
      (c) => (c[0].data as Row).order,
    )
    expect(orders).toEqual([1, 2])
  })

  it("skips a position that is already present, ignoring case, spacing and the day", async () => {
    db.experience.push({
      company: "  ACME ",
      role: "engineer",
      startDate: utc(2022, 0, 15),
    })
    const out = await importLinkedIn(parsed({ positions: [position()] }))
    expect(out.experiences).toEqual({ created: 0, skipped: 1 })
    expect(prisma.experience.create).not.toHaveBeenCalled()
  })

  it("does not match a different role, company or start month", async () => {
    db.experience.push({
      company: "Acme",
      role: "Engineer",
      startDate: utc(2022, 0),
    })
    const out = await importLinkedIn(
      parsed({
        positions: [
          position({ role: "Senior Engineer" }),
          position({ company: "Other" }),
          position({ startDate: utc(2022, 1) }),
        ],
      }),
    )
    expect(out.experiences).toEqual({ created: 3, skipped: 0 })
  })

  it("never edits an existing experience or adds bullets to it", async () => {
    db.experience.push({
      company: "Acme",
      role: "Engineer",
      startDate: utc(2022, 0),
      bullets: [],
    })
    await importLinkedIn(
      parsed({ positions: [position({ description: "New bullet\nAnother" })] }),
    )
    expect(prisma.experience.update).not.toHaveBeenCalled()
    expect(prisma.experienceBullet.create).not.toHaveBeenCalled()
    expect(prisma.experienceBullet.update).not.toHaveBeenCalled()
    expect(prisma.experience.create).not.toHaveBeenCalled()
  })

  it("skips a repeat of the same position within one file", async () => {
    const out = await importLinkedIn(
      parsed({ positions: [position(), position({ company: "acme" })] }),
    )
    expect(out.experiences).toEqual({ created: 1, skipped: 1 })
  })
})

describe("importLinkedIn education", () => {
  it("counts a row without a start date as skipped and creates the others", async () => {
    const out = await importLinkedIn(
      parsed({
        education: [
          {
            institution: "Polimi",
            degree: "BSc",
            startDate: null,
            endDate: utc(2018),
          },
          {
            institution: "UniMi",
            degree: "MSc",
            startDate: utc(2018),
            endDate: utc(2020),
          },
        ],
      }),
    )
    expect(out.education).toEqual({ created: 1, skipped: 1 })
    expect(prisma.education.create).toHaveBeenCalledTimes(1)
    expect(prisma.education.create.mock.calls[0][0].data).toMatchObject({
      institution: "UniMi",
      degree: "MSc",
      startDate: utc(2018),
      endDate: utc(2020),
      order: 1,
    })
  })

  it("skips an institution and degree that already exist, ignoring case and spacing", async () => {
    db.education.push({
      institution: "Polimi ",
      degree: "bsc",
      startDate: utc(2014),
    })
    const out = await importLinkedIn(
      parsed({
        education: [
          {
            institution: "POLIMI",
            degree: " BSc",
            startDate: utc(2014),
            endDate: null,
          },
        ],
      }),
    )
    expect(out.education).toEqual({ created: 0, skipped: 1 })
  })
})

describe("importLinkedIn skills, certifications and languages", () => {
  it("creates skills with the default level and skips existing names case-insensitively", async () => {
    db.skill.push({ name: "TypeScript" })
    const out = await importLinkedIn(
      parsed({ skills: ["typescript", "Go", "GO"] }),
    )
    expect(out.skills).toEqual({ created: 1, skipped: 2 })
    expect(prisma.skill.create).toHaveBeenCalledWith({
      data: {
        name: "Go",
        category: "Other",
        proficiency: 2,
        yearsExperience: 0,
      },
    })
  })

  it("treats a duplicate-key error on a skill as skipped", async () => {
    prisma.skill.create.mockRejectedValueOnce({ code: "P2002" })
    const out = await importLinkedIn(parsed({ skills: ["Go", "Rust"] }))
    expect(out.skills).toEqual({ created: 1, skipped: 1 })
  })

  it("rethrows other database errors", async () => {
    prisma.skill.create.mockRejectedValueOnce(new Error("db down"))
    await expect(importLinkedIn(parsed({ skills: ["Go"] }))).rejects.toThrow(
      "db down",
    )
  })

  it("matches certifications by name and issuer", async () => {
    db.certification.push({ name: "AWS SAA", issuer: "Amazon" })
    const out = await importLinkedIn(
      parsed({
        certifications: [
          { name: " aws saa", issuer: "AMAZON ", date: utc(2023), url: null },
          { name: "AWS SAA", issuer: "Other Body", date: null, url: null },
          { name: "GCP", issuer: null, date: null, url: "https://x.example" },
          { name: "gcp", issuer: null, date: null, url: null },
        ],
      }),
    )
    expect(out.certifications).toEqual({ created: 2, skipped: 2 })
    expect(
      prisma.certification.create.mock.calls.map(
        (c) => (c[0].data as Row).name,
      ),
    ).toEqual(["AWS SAA", "GCP"])
  })

  it("matches languages by name", async () => {
    db.language.push({ name: "English" })
    const out = await importLinkedIn(
      parsed({
        languages: [
          { name: "english", proficiency: "Native" },
          { name: "Italian", proficiency: null },
        ],
      }),
    )
    expect(out.languages).toEqual({ created: 1, skipped: 1 })
    expect(prisma.language.create).toHaveBeenCalledWith({
      data: { name: "Italian", proficiency: null },
    })
  })
})

describe("importLinkedIn profile", () => {
  it("does not overwrite a non-empty summary or location", async () => {
    db.profile.push({ id: "p", summary: "Mine", location: "Rome" })
    await importLinkedIn(parsed({ summary: "LinkedIn", location: "Milan" }))
    expect(prisma.profile.update).not.toHaveBeenCalled()
    expect(db.profile[0]).toMatchObject({ summary: "Mine", location: "Rome" })
  })

  it("fills an empty summary", async () => {
    db.profile.push({ id: "p", summary: "", location: "Rome" })
    await importLinkedIn(parsed({ summary: "LinkedIn", location: "Milan" }))
    expect(prisma.profile.update).toHaveBeenCalledWith({
      where: { id: "p" },
      data: { summary: "LinkedIn" },
    })
  })

  it("fills a null or whitespace-only location and summary", async () => {
    db.profile.push({ id: "p", summary: "   ", location: null })
    await importLinkedIn(parsed({ summary: "LinkedIn", location: "Milan" }))
    expect(prisma.profile.update).toHaveBeenCalledWith({
      where: { id: "p" },
      data: { summary: "LinkedIn", location: "Milan" },
    })
  })

  it("does nothing when LinkedIn has no summary or location", async () => {
    db.profile.push({ id: "p", summary: "", location: null })
    await importLinkedIn(parsed())
    expect(prisma.profile.update).not.toHaveBeenCalled()
  })

  it("does not create a profile when none exists", async () => {
    await importLinkedIn(parsed({ summary: "LinkedIn", location: "Milan" }))
    expect(prisma.profile.create).not.toHaveBeenCalled()
    expect(prisma.profile.update).not.toHaveBeenCalled()
  })
})

describe("importLinkedIn idempotence", () => {
  it("creates nothing the second time with the same data", async () => {
    const data = parsed({
      summary: "S",
      location: "L",
      positions: [
        position({ description: "One\nTwo" }),
        position({ company: "Beta", startDate: utc(2020) }),
      ],
      education: [
        {
          institution: "Polimi",
          degree: "BSc",
          startDate: utc(2014),
          endDate: utc(2018),
        },
        {
          institution: "NoDate",
          degree: "MSc",
          startDate: null,
          endDate: null,
        },
      ],
      skills: ["Go", "Rust"],
      certifications: [
        { name: "AWS", issuer: "Amazon", date: null, url: null },
      ],
      languages: [{ name: "English", proficiency: null }],
    })
    db.profile.push({ id: "p", summary: "", location: null })

    const first = await importLinkedIn(data)
    expect(first).toEqual({
      experiences: { created: 2, skipped: 0 },
      education: { created: 1, skipped: 1 },
      skills: { created: 2, skipped: 0 },
      certifications: { created: 1, skipped: 0 },
      languages: { created: 1, skipped: 0 },
    })

    vi.clearAllMocks()
    const second = await importLinkedIn(data)
    expect(second).toEqual({
      experiences: { created: 0, skipped: 2 },
      education: { created: 0, skipped: 2 },
      skills: { created: 0, skipped: 2 },
      certifications: { created: 0, skipped: 1 },
      languages: { created: 0, skipped: 1 },
    })
    for (const model of [
      prisma.experience,
      prisma.education,
      prisma.skill,
      prisma.certification,
      prisma.language,
    ]) {
      expect(model.create).not.toHaveBeenCalled()
    }
    expect(prisma.profile.update).not.toHaveBeenCalled()
  })
})
