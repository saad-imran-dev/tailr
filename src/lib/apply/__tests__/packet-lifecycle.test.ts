import { mkdir, mkdtemp, readdir, rm, stat, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

type Row = {
  id: string
  jobId: string
  alias: string
  status: string
  summaryText: string
  coverLetterText: string
  answers: unknown
  pdfPath: string | null
  warnings: string[]
  createdAt: Date
  [key: string]: unknown
}

// An in-memory Application table with the unique indexes that matter (jobId and
// alias), a clock the tests move, and a delete that can be made to fail.
const { db, prismaMock } = vi.hoisted(() => {
  const db = {
    rows: new Map<string, Record<string, unknown>>(),
    clock: new Date("2026-12-16T10:00:00Z"),
    deleteFails: false,
    updateFails: false,
  }
  const find = (where: { id?: string; jobId?: string }) =>
    [...db.rows.values()].find((r) =>
      where.id ? r.id === where.id : r.jobId === where.jobId,
    ) ?? null
  const unique = () => Object.assign(new Error("unique"), { code: "P2002" })
  let counter = 0
  const prismaMock = {
    $queryRaw: vi.fn(async () => [{ n: BigInt(++counter) }]),
    application: {
      findUnique: vi.fn(
        async ({ where }: { where: { id?: string; jobId?: string } }) =>
          find(where),
      ),
      create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
        for (const r of db.rows.values()) {
          if (r.jobId === data.jobId || r.alias === data.alias) throw unique()
        }
        const row: Record<string, unknown> = {
          status: "prepared",
          summaryText: "",
          coverLetterText: "",
          answers: [],
          pdfPath: null,
          warnings: [],
          appliedAt: null,
          createdAt: new Date(db.clock),
          ...data,
        }
        db.rows.set(row.id as string, row)
        return row
      }),
      update: vi.fn(
        async ({
          where,
          data,
        }: { where: { id: string }; data: Record<string, unknown> }) => {
          if (db.updateFails) throw new Error("db down")
          const row = db.rows.get(where.id)
          if (!row) throw Object.assign(new Error("missing"), { code: "P2025" })
          Object.assign(row, data)
          return row
        },
      ),
      deleteMany: vi.fn(
        async ({
          where,
        }: {
          where: { id: string; warnings?: { has: string } }
        }) => {
          if (db.deleteFails) throw new Error("delete failed")
          const row = db.rows.get(where.id)
          const marked =
            !where.warnings ||
            (row?.warnings as string[] | undefined)?.includes(
              where.warnings.has,
            )
          if (!row || !marked) return { count: 0 }
          db.rows.delete(where.id)
          return { count: 1 }
        },
      ),
      delete: vi.fn(async ({ where }: { where: { id: string } }) => {
        if (db.deleteFails) throw new Error("delete failed")
        if (!db.rows.delete(where.id)) {
          throw Object.assign(new Error("missing"), { code: "P2025" })
        }
        return {}
      }),
    },
    jobPosting: { findUnique: vi.fn() },
    cvVariant: { findMany: vi.fn(), findUnique: vi.fn() },
    searchProfile: { findUnique: vi.fn() },
  }
  return { db, prismaMock }
})
vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }))

import type { ProfileSnapshot } from "../../types"
import {
  PREPARING_MARKER,
  STALE_AFTER_MS,
  isPreparing,
  prepareApplication,
} from "../packet"

const snapshot: ProfileSnapshot = {
  profile: {
    name: "Sara Bianchi",
    email: "sara@personal.example",
    phone: null,
    location: "Padova, Italy",
    summary: "Backend engineer.",
    githubUrl: null,
    linkedinUrl: null,
    portfolioUrl: null,
  },
  skills: [],
  experiences: [
    {
      id: "e1",
      company: "Aperture",
      role: "Engineer",
      location: null,
      startDate: "2025-01-07",
      endDate: null,
      bullets: [{ id: "b1", text: "Built services", skills: [], metric: null }],
    },
  ],
  projects: [],
  education: [],
}

const job = {
  id: "job1",
  company: "Acme",
  title: "Backend Engineer",
  description: "Acme builds payment tools.",
  searchProfileId: "sp1",
  score: {
    score: 4.2,
    requirements: [
      {
        text: "TypeScript",
        must: true,
        covered: true,
        bulletId: "b1",
        evidence: "Built services",
      },
    ],
  },
}

let root: string
const minutes = (n: number) => n * 60_000
const at = (ms: number) => () => new Date(db.clock.getTime() + ms)

beforeEach(async () => {
  vi.clearAllMocks()
  db.rows.clear()
  db.clock = new Date("2026-12-16T10:00:00Z")
  db.deleteFails = false
  db.updateFails = false
  root = await mkdtemp(path.join(tmpdir(), "tailr-life-"))
  prismaMock.jobPosting.findUnique.mockResolvedValue(job)
  prismaMock.searchProfile.findUnique.mockResolvedValue({
    id: "sp1",
    cvVariantIds: [],
  })
  prismaMock.cvVariant.findMany.mockResolvedValue([
    {
      id: "v1",
      name: "v1",
      summary: "Variant summary.",
      skillOrder: [],
      experienceBulletIds: ["b1"],
      projectIds: [],
    },
  ])
})
afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

let nextId = 0
const deps = (over: Record<string, unknown> = {}) => ({
  write: vi.fn(async () => ({ text: "A summary.", usedFallback: false })),
  letter: vi.fn(async () => ({ text: "A letter.", warnings: [] as string[] })),
  motivation: vi.fn(async () => null),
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
  now: () => new Date(db.clock),
  newId: () => `id${String(++nextId).padStart(14, "0")}`,
  ...over,
})

const exists = (p: string) =>
  stat(p).then(
    () => true,
    () => false,
  )

describe("the marker", () => {
  it("creates the row with the marker, and the final update replaces it", async () => {
    const d = deps()
    const app = await prepareApplication("job1", {}, d)
    expect(
      prismaMock.application.create.mock.calls[0][0].data.warnings,
    ).toEqual([PREPARING_MARKER])
    expect(app.warnings).toEqual([])
    expect(isPreparing(app)).toBe(false)
  })

  it("keeps the marker out of a packet that has warnings", async () => {
    const app = await prepareApplication(
      "job1",
      {},
      deps({
        letter: vi.fn(async () => ({ text: "x", warnings: ["Style problem"] })),
      }),
    )
    expect(app.warnings).toEqual(["Style: Style problem"])
    expect(isPreparing(app)).toBe(false)
  })

  it("a row that is being written is marked while the writers run", async () => {
    let seen: string[] = []
    const d = deps({
      write: vi.fn(async () => {
        seen = [...(db.rows.values().next().value?.warnings as string[])]
        return { text: "S", usedFallback: false }
      }),
    })
    await prepareApplication("job1", {}, d)
    expect(seen).toEqual([PREPARING_MARKER])
  })
})

describe("a row that is being prepared", () => {
  const marked = (ageMs: number, id = "oldmarker0000001") => {
    db.rows.set(id, {
      id,
      jobId: "job1",
      alias: `sara+${id}@x.com`,
      status: "prepared",
      summaryText: "",
      coverLetterText: "",
      answers: [],
      pdfPath: null,
      warnings: [PREPARING_MARKER],
      createdAt: new Date(db.clock.getTime() - ageMs),
    })
  }

  it("is returned as it is when it is fresh, and nothing is written again", async () => {
    marked(minutes(1))
    const d = deps()
    const app = await prepareApplication("job1", {}, d)
    expect(isPreparing(app)).toBe(true)
    expect(app.id).toBe("oldmarker0000001")
    expect(d.write).not.toHaveBeenCalled()
    expect(prismaMock.application.deleteMany).not.toHaveBeenCalled()
    expect(prismaMock.application.create).not.toHaveBeenCalled()
  })

  it("is not stale at exactly five minutes, and is one second after", async () => {
    expect(STALE_AFTER_MS).toBe(minutes(5))
    marked(STALE_AFTER_MS)
    expect(isPreparing(await prepareApplication("job1", {}, deps()))).toBe(true)
    db.rows.clear()
    marked(STALE_AFTER_MS + 1000)
    const d = deps()
    const app = await prepareApplication("job1", {}, d)
    expect(isPreparing(app)).toBe(false)
    expect(d.write).toHaveBeenCalledTimes(1)
  })

  it("is deleted with its folder and prepared again when it is stale", async () => {
    marked(minutes(6))
    const stale = path.join(root, "oldmarker0000001")
    await mkdir(stale, { recursive: true })
    await writeFile(path.join(stale, "cv.pdf"), "half a pdf")
    const d = deps()
    const app = await prepareApplication("job1", {}, d)
    expect(prismaMock.application.deleteMany).toHaveBeenCalledWith({
      where: { id: "oldmarker0000001", warnings: { has: PREPARING_MARKER } },
    })
    expect(await exists(stale)).toBe(false)
    expect(app.id).not.toBe("oldmarker0000001")
    expect(app.summaryText).toBe("A summary.")
    expect(db.rows.size).toBe(1)
    expect(d.write).toHaveBeenCalledTimes(1)
  })

  it("a finished packet is returned whatever its age", async () => {
    db.rows.set("finished00000001", {
      id: "finished00000001",
      jobId: "job1",
      alias: "sara+finished00000001@x.com",
      status: "prepared",
      summaryText: "Done.",
      coverLetterText: "Done.",
      answers: [],
      pdfPath: "saved/applications/finished00000001/cv.pdf",
      warnings: ["Style: something"],
      createdAt: new Date(db.clock.getTime() - 30 * 24 * 3_600_000),
    })
    const d = deps()
    const app = await prepareApplication("job1", {}, d)
    expect(app.id).toBe("finished00000001")
    expect(d.write).not.toHaveBeenCalled()
    expect(prismaMock.application.deleteMany).not.toHaveBeenCalled()
  })

  it("does not touch a folder when the stale row's id is not a plain id", async () => {
    marked(minutes(9), "../outside")
    const outside = path.join(root, "..", "outside")
    await mkdir(outside, { recursive: true })
    const d = deps()
    await prepareApplication("job1", {}, d)
    expect(await exists(outside)).toBe(true)
    await rm(outside, { recursive: true, force: true })
  })

  it("stops with the error when a stale row cannot be deleted, instead of looping", async () => {
    marked(minutes(6))
    db.deleteFails = true
    await expect(prepareApplication("job1", {}, deps())).rejects.toThrow(
      "delete failed",
    )
    expect(prismaMock.application.create).not.toHaveBeenCalled()
  })
})

describe("two calls at once", () => {
  it("prepare once: the second gets the row that is being prepared, and nothing is written twice", async () => {
    let release: () => void = () => {}
    const gate = new Promise<void>((r) => {
      release = r
    })
    const d = deps({
      write: vi.fn(async () => {
        await gate
        return { text: "A summary.", usedFallback: false }
      }),
    })
    const first = prepareApplication("job1", {}, d)
    // Let the first call create its row before the second one starts.
    await vi.waitFor(() => expect(db.rows.size).toBe(1))
    const second = await prepareApplication("job1", {}, d)
    expect(isPreparing(second)).toBe(true)
    release()
    const done = await first
    expect(isPreparing(done)).toBe(false)
    expect(second.id).toBe(done.id)
    expect(d.write).toHaveBeenCalledTimes(1)
    expect(d.letter).toHaveBeenCalledTimes(1)
    expect(db.rows.size).toBe(1)
  })

  it("two calls in the same instant make one row", async () => {
    const d = deps({ newId: undefined })
    const [a, b] = await Promise.all([
      prepareApplication("job1", {}, d),
      prepareApplication("job1", {}, d),
    ])
    expect(a.id).toBe(b.id)
    expect(db.rows.size).toBe(1)
    expect(d.write).toHaveBeenCalledTimes(1)
    expect([a, b].filter((x) => isPreparing(x)).length).toBeLessThanOrEqual(1)
  })
})

describe("a failure while preparing", () => {
  it("a writer that throws removes the row and its folder, and the error comes out", async () => {
    const d = deps({
      letter: vi.fn(async () => {
        throw new Error("writer broke")
      }),
    })
    await expect(prepareApplication("job1", {}, d)).rejects.toThrow(
      "writer broke",
    )
    expect(db.rows.size).toBe(0)
    expect(await readdir(root)).toEqual([])
  })

  it("the final update failing removes the folder with the PDF and the letter", async () => {
    db.updateFails = true
    const d = deps({
      pdf: vi.fn(async ({ outPath }: { outPath: string }) => {
        await mkdir(path.dirname(outPath), { recursive: true })
        await writeFile(outPath, "%PDF")
      }),
    })
    await expect(prepareApplication("job1", {}, d)).rejects.toThrow("db down")
    expect(await readdir(root)).toEqual([])
    expect(db.rows.size).toBe(0)
  })

  it("a crash that leaves the row (even the delete failed) is redone once it is stale", async () => {
    db.deleteFails = true
    const failing = deps({
      write: vi.fn(async () => {
        throw new Error("writer broke")
      }),
    })
    await expect(prepareApplication("job1", {}, failing)).rejects.toThrow(
      "writer broke",
    )
    // The row is still there, marked.
    expect(db.rows.size).toBe(1)
    const left = [...db.rows.values()][0] as Row
    expect(left.warnings).toEqual([PREPARING_MARKER])

    db.deleteFails = false
    const soon = await prepareApplication(
      "job1",
      {},
      deps({ now: at(minutes(2)) }),
    )
    expect(isPreparing(soon)).toBe(true)
    expect(soon.id).toBe(left.id)

    const later = await prepareApplication(
      "job1",
      {},
      deps({ now: at(minutes(6)) }),
    )
    expect(isPreparing(later)).toBe(false)
    expect(later.id).not.toBe(left.id)
    expect(later.summaryText).toBe("A summary.")
    expect(db.rows.size).toBe(1)
  })
})

describe("the writers run together", () => {
  it("starts the summary, the letter and the motivation before any of them has finished", async () => {
    const started: string[] = []
    const gate: { open: () => void } = { open: () => {} }
    const wait = new Promise<void>((r) => {
      gate.open = r
    })
    const d = deps({
      write: vi.fn(async () => {
        started.push("summary")
        await wait
        return { text: "S", usedFallback: false }
      }),
      letter: vi.fn(async () => {
        started.push("letter")
        await wait
        return { text: "L", warnings: [] as string[] }
      }),
      motivation: vi.fn(async () => {
        started.push("motivation")
        await wait
        return "M"
      }),
    })
    const done = prepareApplication("job1", {}, d)
    await vi.waitFor(() =>
      expect(started.sort()).toEqual(["letter", "motivation", "summary"]),
    )
    gate.open()
    const app = await done
    expect(app.summaryText).toBe("S")
    expect(app.coverLetterText).toBe("L")
  })
})

describe("the fallback warning", () => {
  it("is the literal text, with the reason as its own entry", async () => {
    const d = deps({
      write: vi.fn(async () => ({
        text: "VARIANT",
        usedFallback: true,
        reason: "model_error",
      })),
    })
    const app = await prepareApplication("job1", {}, d)
    expect(app.warnings).toContain("Summary used the variant fallback")
    expect(app.warnings).toContain("Summary fallback reason: model_error")
    expect(
      app.warnings.some((w) =>
        w.startsWith("Summary used the variant fallback ("),
      ),
    ).toBe(false)
  })
})

describe("a slow call and the redo of its stale row", () => {
  const stuckRow = (id: string) => ({
    id,
    jobId: "job1",
    alias: `sara+${id}@x.com`,
    status: "prepared",
    summaryText: "",
    coverLetterText: "",
    answers: [],
    pdfPath: null,
    warnings: [PREPARING_MARKER],
    createdAt: new Date(db.clock.getTime() - minutes(6)),
  })

  it("a slow call that finishes after the redo started fails safely and cleans only its own folder", async () => {
    // The slow call (A) is still running and its row is six minutes old.
    let releaseA: () => void = () => {}
    const gateA = new Promise<void>((r) => {
      releaseA = r
    })
    const slow = deps({
      newId: () => "slowrunid0000001",
      now: at(0),
      write: vi.fn(async () => {
        await gateA
        return { text: "SLOW SUMMARY", usedFallback: false }
      }),
      pdf: vi.fn(async ({ outPath }: { outPath: string }) => {
        await mkdir(path.dirname(outPath), { recursive: true })
        await writeFile(outPath, "slow pdf")
      }),
    })
    const a = prepareApplication("job1", {}, slow)
    a.catch(() => {})
    await vi.waitFor(() => expect(db.rows.size).toBe(1))

    // Six minutes later a second call finds the stale marker and redoes it.
    const redo = deps({
      newId: () => "redorunid0000002",
      now: at(minutes(6)),
      write: vi.fn(async () => ({ text: "REDO SUMMARY", usedFallback: false })),
      pdf: vi.fn(async ({ outPath }: { outPath: string }) => {
        await mkdir(path.dirname(outPath), { recursive: true })
        await writeFile(outPath, "redo pdf")
      }),
    })
    const b = await prepareApplication("job1", {}, redo)
    expect(b.id).toBe("redorunid0000002")
    expect(b.summaryText).toBe("REDO SUMMARY")

    // Now the slow call finishes: its row is gone, so its final update fails.
    releaseA()
    await expect(a).rejects.toBeTruthy()

    expect(db.rows.size).toBe(1)
    const survivor = db.rows.get("redorunid0000002") as Row
    expect(survivor.summaryText).toBe("REDO SUMMARY")
    expect(survivor.warnings).toEqual([])
    expect(await exists(path.join(root, "slowrunid0000001"))).toBe(false)
    expect(await exists(path.join(root, "redorunid0000002", "cv.pdf"))).toBe(
      true,
    )
  })

  it("a slow call that finishes between the stale read and the discard keeps its packet, and that packet is returned", async () => {
    db.rows.set("slowrunid0000001", stuckRow("slowrunid0000001"))
    const folder = path.join(root, "slowrunid0000001")
    await mkdir(folder, { recursive: true })
    await writeFile(path.join(folder, "cv.pdf"), "finished pdf")

    // The moment the redo asks to delete the row, the slow call has just
    // finished: its final update replaced the marker.
    const real = prismaMock.application.deleteMany.getMockImplementation()
    prismaMock.application.deleteMany.mockImplementationOnce(async (args) => {
      const row = db.rows.get("slowrunid0000001") as Row
      Object.assign(row, { summaryText: "FINISHED", warnings: [] })
      return (real as (a: unknown) => Promise<{ count: number }>)(args)
    })
    const d = deps()
    const app = await prepareApplication("job1", {}, d)

    expect(app.id).toBe("slowrunid0000001")
    expect(app.summaryText).toBe("FINISHED")
    expect(isPreparing(app)).toBe(false)
    expect(db.rows.size).toBe(1)
    expect(await exists(path.join(folder, "cv.pdf"))).toBe(true)
    expect(d.write).not.toHaveBeenCalled()
    expect(prismaMock.application.create).not.toHaveBeenCalled()
  })

  it("only a row that still has the marker is deleted", async () => {
    db.rows.set("slowrunid0000001", stuckRow("slowrunid0000001"))
    await prepareApplication("job1", {}, deps())
    expect(prismaMock.application.deleteMany).toHaveBeenCalledWith({
      where: { id: "slowrunid0000001", warnings: { has: PREPARING_MARKER } },
    })
  })
})

describe("when the PDF cannot be rendered because of the environment", () => {
  const realGetBuiltinModule = process.getBuiltinModule

  afterEach(() => {
    process.getBuiltinModule = realGetBuiltinModule
    vi.restoreAllMocks()
  })

  it("an old Node: the packet is still made, the warning is recorded, and the log has the error's name and code only", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {})
    // Node older than 22.3 has no process.getBuiltinModule.
    ;(process as unknown as { getBuiltinModule: unknown }).getBuiltinModule =
      undefined

    // The real renderer (no pdf injected): its failure is the thing under test.
    const app = await prepareApplication("job1", {}, deps({ pdf: undefined }))

    expect(app.pdfPath).toBeNull()
    expect(app.warnings).toContain("The CV PDF could not be rendered")
    expect(app.summaryText).toBe("A summary.")
    expect(app.coverLetterText).toBe("A letter.")
    expect(isPreparing(app)).toBe(false)

    expect(log).toHaveBeenCalledTimes(1)
    const logged = log.mock.calls[0]
    expect(logged[0]).toBe("[packet] PDF render failed:")
    expect(logged[1]).toBe("RenderEnvironmentError")
    expect(logged[2]).toBe("NODE_TOO_OLD")
    // Never the message, which can carry paths or posting text.
    expect(JSON.stringify(logged)).not.toContain("22.3")
    expect(logged).toHaveLength(3)
  })

  it("any other failure of the renderer is logged the same way, without its message", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {})
    const pdf = vi.fn(async () => {
      throw Object.assign(new TypeError("/Users/secret/posting text failed"), {
        code: "ERR_X",
      })
    })
    const app = await prepareApplication("job1", {}, deps({ pdf }))
    expect(app.warnings).toContain("The CV PDF could not be rendered")
    expect(log.mock.calls[0]).toEqual([
      "[packet] PDF render failed:",
      "TypeError",
      "ERR_X",
    ])
    expect(JSON.stringify(log.mock.calls)).not.toContain("secret")
  })

  it("an error with no code or name is logged as none and unknown", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {})
    const pdf = vi.fn(async () => {
      throw "a string"
    })
    await prepareApplication("job1", {}, deps({ pdf }))
    expect(log.mock.calls[0]).toEqual([
      "[packet] PDF render failed:",
      "unknown",
      "none",
    ])
  })
})
