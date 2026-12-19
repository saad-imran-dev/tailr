import JSZip from "jszip"
import { beforeEach, describe, expect, it, vi } from "vitest"

type Row = Record<string, unknown>

const { prisma, db } = vi.hoisted(() => {
  const db = {
    experience: [] as Row[],
    education: [] as Row[],
    skill: [] as Row[],
    certification: [] as Row[],
    language: [] as Row[],
  }
  const model = (rows: Row[]) => ({
    findMany: vi.fn(async () => rows),
    create: vi.fn(async ({ data }: { data: Row }) => {
      rows.push(data)
      return data
    }),
  })
  const prisma = {
    experience: model(db.experience),
    education: model(db.education),
    skill: model(db.skill),
    certification: model(db.certification),
    language: model(db.language),
    profile: { findFirst: vi.fn(async () => null), update: vi.fn() },
  }
  return { prisma, db }
})
vi.mock("@/lib/prisma", () => ({ prisma }))

import { POST } from "@/app/api/import/linkedin/route"

async function zipBuffer(files: Record<string, string>): Promise<Buffer> {
  const zip = new JSZip()
  for (const [name, content] of Object.entries(files)) zip.file(name, content)
  return zip.generateAsync({ type: "nodebuffer" })
}

// Copies into a plain ArrayBuffer so the Blob typing accepts it.
const asBlob = (buf: Buffer) => new Blob([new Uint8Array(buf)])

function upload(file: Blob | string | null, name = "export.zip") {
  const form = new FormData()
  if (file instanceof Blob) form.append("file", file, name)
  else if (file !== null) form.append("file", file)
  return new Request("http://localhost/api/import/linkedin", {
    method: "POST",
    body: form,
  })
}

beforeEach(() => {
  vi.clearAllMocks()
  for (const rows of Object.values(db)) rows.length = 0
})

describe("POST /api/import/linkedin", () => {
  it("returns 400 when no file is sent", async () => {
    const res = await POST(upload(null))
    expect(res.status).toBe(400)
    expect((await res.json()).error).toMatch(/file/i)
  })

  it("returns 400 when the field is text, not a file", async () => {
    const res = await POST(upload("hello"))
    expect(res.status).toBe(400)
  })

  it("returns 400 when the body is not multipart form data", async () => {
    const req = new Request("http://localhost/api/import/linkedin", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    })
    expect((await POST(req)).status).toBe(400)
  })

  it("returns 400 for a file that is not a ZIP and touches nothing", async () => {
    const res = await POST(upload(new Blob(["definitely not a zip"])))
    expect(res.status).toBe(400)
    expect((await res.json()).error).toMatch(/zip/i)
    expect(prisma.experience.create).not.toHaveBeenCalled()
  })

  it("returns 400 for a ZIP that is not a LinkedIn export", async () => {
    const buf = await zipBuffer({ "notes.txt": "hi" })
    const res = await POST(upload(asBlob(buf)))
    expect(res.status).toBe(400)
    expect((await res.json()).error).toMatch(/LinkedIn/)
  })

  it("returns 400 for an empty file", async () => {
    expect((await POST(upload(new Blob([])))).status).toBe(400)
  })

  it("imports a valid ZIP and returns the summary", async () => {
    const buf = await zipBuffer({
      "Positions.csv":
        'Company Name,Title,Description,Location,Started On,Finished On\nAcme,Engineer,"Built it\nShipped it",Milan,Jan 2022,\n',
      "Skills.csv": "Name\nGo\nRust\n",
      "Education.csv":
        "School Name,Degree Name,Start Date,End Date\nPolimi,BSc,,2018\n",
    })
    const res = await POST(upload(asBlob(buf)))
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({
      experiences: { created: 1, skipped: 0 },
      education: { created: 0, skipped: 1 },
      skills: { created: 2, skipped: 0 },
      certifications: { created: 0, skipped: 0 },
      languages: { created: 0, skipped: 0 },
    })
  })

  it("is idempotent across two uploads of the same ZIP", async () => {
    const buf = await zipBuffer({ "Skills.csv": "Name\nGo\n" })
    await POST(upload(asBlob(buf)))
    const second = await (await POST(upload(asBlob(buf)))).json()
    expect(second.skills).toEqual({ created: 0, skipped: 1 })
    expect(prisma.skill.create).toHaveBeenCalledTimes(1)
  })
})
