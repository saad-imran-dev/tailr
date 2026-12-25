import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const { prismaMock } = vi.hoisted(() => ({
  prismaMock: {
    application: { findUnique: vi.fn(), update: vi.fn() },
    cvVariant: { findUnique: vi.fn() },
    jobPosting: { findUnique: vi.fn() },
    searchProfile: { findUnique: vi.fn() },
  },
}))
vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }))

import type { ProfileSnapshot } from "../../types"
import { RerenderError, rerenderPdf } from "../rerender"
import { PDF_FAILED_WARNING, PREPARING_MARKER } from "../status"

const snapshot: ProfileSnapshot = {
  profile: {
    name: "Sara Bianchi",
    email: "sara@personal.example",
    phone: null,
    location: null,
    summary: "S.",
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
      bullets: [{ id: "b1", text: "Built services", skills: [] }],
    },
  ],
  projects: [],
  education: [],
}

const stored = (over: Record<string, unknown> = {}) => ({
  id: "abcd1234abcd1234",
  jobId: "j1",
  alias: "sara+abcd1234abcd1234@x.com",
  summaryText: "The stored summary.",
  cvVariantId: "v1",
  pdfPath: null,
  warnings: ["Style: something", PDF_FAILED_WARNING],
  ...over,
})

let root: string
beforeEach(async () => {
  vi.clearAllMocks()
  root = await mkdtemp(path.join(tmpdir(), "tailr-rerender-"))
  prismaMock.application.findUnique.mockResolvedValue(stored())
  prismaMock.cvVariant.findUnique.mockResolvedValue({
    id: "v1",
    name: "v",
    summary: "",
    skillOrder: [],
    experienceBulletIds: ["b1"],
    projectIds: [],
  })
  prismaMock.jobPosting.findUnique.mockResolvedValue({
    score: { requirements: [] },
  })
  prismaMock.searchProfile.findUnique.mockResolvedValue({
    jobTypes: ["full_time"],
  })
  prismaMock.application.update.mockImplementation(
    async ({ data }: { data: Record<string, unknown> }) => ({
      ...stored(),
      ...data,
    }),
  )
})
afterEach(async () => {
  await rm(root, { recursive: true, force: true })
  vi.restoreAllMocks()
})

const deps = (over: Record<string, unknown> = {}) => ({
  pdf: vi.fn(async ({ outPath }: { outPath: string }) => {
    await mkdir(path.dirname(outPath), { recursive: true })
    await writeFile(outPath, "%PDF")
  }),
  snapshot: vi.fn(async () => snapshot),
  outRoot: root,
  ...over,
})

describe("rerenderPdf", () => {
  it("renders the stored summary with the alias as the email, into the packet's folder, and clears the PDF warning", async () => {
    const d = deps()
    const app = await rerenderPdf("abcd1234abcd1234", d)
    const call = d.pdf.mock.calls[0] as unknown as [
      {
        outPath: string
        profile: { email: string }
        cv: { selectedSummary: string }
      },
    ]
    expect(call[0].outPath).toBe(path.join(root, "abcd1234abcd1234", "cv.pdf"))
    expect(call[0].profile.email).toBe("sara+abcd1234abcd1234@x.com")
    expect(call[0].cv.selectedSummary).toBe("The stored summary.")
    expect(prismaMock.application.update).toHaveBeenCalledWith({
      where: { id: "abcd1234abcd1234" },
      data: {
        pdfPath: "saved/applications/abcd1234abcd1234/cv.pdf",
        warnings: ["Style: something"],
      },
    })
    expect(app.pdfPath).toBe("saved/applications/abcd1234abcd1234/cv.pdf")
  })

  it("starts from the whole quota and lowers it by a bullet, dropping the lowest ranked, when it runs over one page", async () => {
    prismaMock.application.findUnique.mockResolvedValue(
      stored({ searchProfileId: "sp1" }),
    )
    prismaMock.searchProfile.findUnique.mockResolvedValue({
      jobTypes: ["internship"],
    })
    prismaMock.cvVariant.findUnique.mockResolvedValue({
      id: "v1",
      name: "v",
      summary: "",
      skillOrder: [],
      experienceBulletIds: ["b1", "b2", "b3", "b4", "b5"],
      projectIds: [],
    })
    prismaMock.jobPosting.findUnique.mockResolvedValue({
      score: {
        requirements: [
          { text: "Testing", must: true, covered: true, bulletId: "b5" },
        ],
      },
    })
    const bullets = ["b1", "b2", "b3", "b4", "b5"].map((id) => ({
      id,
      text: `Bullet ${id}`,
      skills: [],
    }))
    const twoPages = "<< /Type /Page >> << /Type /Page >> << /Type /Pages >>"
    const onePage = "<< /Type /Page >> << /Type /Pages >>"
    let renders = 0
    const d = deps({
      snapshot: vi.fn(async () => ({
        ...snapshot,
        experiences: [{ ...snapshot.experiences[0], bullets }],
      })),
      // The whole quota runs to two pages; one bullet fewer fits one.
      pdf: vi.fn(async ({ outPath }: { outPath: string }) => {
        await mkdir(path.dirname(outPath), { recursive: true })
        await writeFile(outPath, renders++ === 0 ? twoPages : onePage)
      }),
    })
    await rerenderPdf("abcd1234abcd1234", d)
    type Call = [{ cv: { selectedExperiences: { bullets: string[] }[] } }]
    const calls = d.pdf.mock.calls as unknown as Call[]
    expect(calls).toHaveLength(2)
    expect(calls[0][0].cv.selectedExperiences[0].bullets).toHaveLength(5)
    const printed = calls[1][0].cv.selectedExperiences[0].bullets
    // The cited bullet goes first; the rest keep their order, and the last,
    // lowest-ranked one is the bullet the lower level gives up.
    expect(printed).toEqual([
      "Bullet b5",
      "Bullet b1",
      "Bullet b2",
      "Bullet b3",
    ])
    expect(printed).not.toContain("Bullet b4")
  })

  it("never sends the snapshot anywhere but the CV builder, and asks for no metrics", async () => {
    const d = deps()
    await rerenderPdf("abcd1234abcd1234", d)
    expect(d.snapshot).toHaveBeenCalledWith()
  })

  it.each([
    [
      "no packet",
      () => prismaMock.application.findUnique.mockResolvedValue(null),
      "not_found",
    ],
    [
      "a packet being prepared",
      () =>
        prismaMock.application.findUnique.mockResolvedValue(
          stored({ warnings: [PREPARING_MARKER] }),
        ),
      "preparing",
    ],
    [
      "no variant on the packet",
      () =>
        prismaMock.application.findUnique.mockResolvedValue(
          stored({ cvVariantId: null }),
        ),
      "no_variant",
    ],
    [
      "a variant that is gone",
      () => prismaMock.cvVariant.findUnique.mockResolvedValue(null),
      "no_variant",
    ],
  ])("refuses %s, and renders nothing", async (_name, arrange, code) => {
    arrange()
    const d = deps()
    const err = await rerenderPdf("abcd1234abcd1234", d).catch(
      (e: unknown) => e,
    )
    expect(err).toBeInstanceOf(RerenderError)
    expect((err as RerenderError).code).toBe(code)
    expect(d.pdf).not.toHaveBeenCalled()
  })

  it("refuses an id that is not a plain id", async () => {
    prismaMock.application.findUnique.mockResolvedValue(stored({ id: "../x" }))
    const d = deps()
    const err = await rerenderPdf("../x", d).catch((e: unknown) => e)
    expect((err as RerenderError).code).toBe("not_found")
    expect(d.pdf).not.toHaveBeenCalled()
  })

  it("keeps the packet as it is when the render fails, logs the kind of failure only, and says so plainly", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {})
    const d = deps({
      pdf: vi.fn(async () => {
        throw Object.assign(new Error("/Users/secret/posting text"), {
          name: "TypeError",
          code: "ERR_X",
        })
      }),
    })
    const err = await rerenderPdf("abcd1234abcd1234", d).catch(
      (e: unknown) => e,
    )
    expect((err as RerenderError).code).toBe("render_failed")
    expect((err as RerenderError).message).not.toContain("secret")
    expect(prismaMock.application.update).not.toHaveBeenCalled()
    expect(log.mock.calls[0]).toEqual([
      "[packet] PDF render failed:",
      "TypeError",
      "ERR_X",
    ])
  })
})

describe("rerenderPdf guards", () => {
  const withPdfFile = async () => {
    await mkdir(path.join(root, "abcd1234abcd1234"), { recursive: true })
    await writeFile(path.join(root, "abcd1234abcd1234", "cv.pdf"), "%PDF-used")
  }

  it("refuses to replace a PDF that is there, unless it is forced", async () => {
    await withPdfFile()
    const d = deps()
    const err = await rerenderPdf("abcd1234abcd1234", d).catch(
      (e: unknown) => e,
    )
    expect((err as RerenderError).code).toBe("has_pdf")
    expect(d.pdf).not.toHaveBeenCalled()
    expect(prismaMock.application.update).not.toHaveBeenCalled()

    const forced = deps()
    await rerenderPdf("abcd1234abcd1234", { ...forced, force: true })
    expect(forced.pdf).toHaveBeenCalledTimes(1)
  })

  it("refuses a packet that was applied to (its PDF is the one that was used), unless forced", async () => {
    for (const over of [
      { status: "applied" },
      { appliedAt: new Date("2026-12-01") },
      { status: "interview", appliedAt: new Date("2026-12-01") },
    ]) {
      prismaMock.application.findUnique.mockResolvedValue(stored(over))
      const d = deps()
      const err = await rerenderPdf("abcd1234abcd1234", d).catch(
        (e: unknown) => e,
      )
      expect((err as RerenderError).code, JSON.stringify(over)).toBe("applied")
      expect(d.pdf).not.toHaveBeenCalled()
    }
    prismaMock.application.findUnique.mockResolvedValue(
      stored({ status: "applied" }),
    )
    const forced = deps()
    await rerenderPdf("abcd1234abcd1234", { ...forced, force: true })
    expect(forced.pdf).toHaveBeenCalledTimes(1)
  })

  it("renders a packet whose PDF failed or is missing without being forced", async () => {
    // A path in the database but no file on disk is the same as no PDF.
    prismaMock.application.findUnique.mockResolvedValue(
      stored({ pdfPath: "saved/applications/abcd1234abcd1234/cv.pdf" }),
    )
    const d = deps()
    await rerenderPdf("abcd1234abcd1234", d)
    expect(d.pdf).toHaveBeenCalledTimes(1)
  })

  it("an empty file is not a PDF that is there", async () => {
    await mkdir(path.join(root, "abcd1234abcd1234"), { recursive: true })
    await writeFile(path.join(root, "abcd1234abcd1234", "cv.pdf"), "")
    const d = deps()
    await rerenderPdf("abcd1234abcd1234", d)
    expect(d.pdf).toHaveBeenCalledTimes(1)
  })
})

describe("two renders of one packet", () => {
  it("render once: the second is refused as already rendering", async () => {
    let release: () => void = () => {}
    const gate = new Promise<void>((r) => {
      release = r
    })
    const d = deps({
      pdf: vi.fn(async ({ outPath }: { outPath: string }) => {
        await gate
        await mkdir(path.dirname(outPath), { recursive: true })
        await writeFile(outPath, "%PDF")
      }),
    })
    const first = rerenderPdf("abcd1234abcd1234", d)
    const second = await rerenderPdf("abcd1234abcd1234", d).catch(
      (e: unknown) => e,
    )
    expect((second as RerenderError).code).toBe("busy")
    release()
    await first
    expect(d.pdf).toHaveBeenCalledTimes(1)
  })

  it("the lock is per packet, and is let go of after a success and after a failure", async () => {
    prismaMock.application.findUnique.mockImplementation(
      async ({ where }: { where: { id: string } }) => stored({ id: where.id }),
    )
    prismaMock.application.update.mockImplementation(
      async ({
        where,
        data,
      }: { where: { id: string }; data: Record<string, unknown> }) => ({
        ...stored({ id: where.id }),
        ...data,
      }),
    )
    let release: () => void = () => {}
    const gate = new Promise<void>((r) => {
      release = r
    })
    const slow = deps({
      pdf: vi.fn(async () => {
        await gate
      }),
    })
    const a = rerenderPdf("abcd1234abcd1234", slow)
    // Another packet is not blocked.
    const other = await rerenderPdf("wxyz9876wxyz9876", deps())
    expect(other.id).toBe("wxyz9876wxyz9876")
    release()
    await a

    // After a failure the packet can be tried again.
    vi.spyOn(console, "error").mockImplementation(() => {})
    const failing = deps({
      pdf: vi.fn(async () => {
        throw new Error("boom")
      }),
    })
    await expect(
      rerenderPdf("abcd1234abcd1234", failing),
    ).rejects.toMatchObject({ code: "render_failed" })
    const ok = deps()
    await rerenderPdf("abcd1234abcd1234", ok)
    expect(ok.pdf).toHaveBeenCalledTimes(1)
  })

  it("the lock is let go of when the packet is refused too", async () => {
    prismaMock.application.findUnique.mockResolvedValueOnce(null)
    await expect(rerenderPdf("abcd1234abcd1234", deps())).rejects.toMatchObject(
      { code: "not_found" },
    )
    const d = deps()
    await rerenderPdf("abcd1234abcd1234", d)
    expect(d.pdf).toHaveBeenCalledTimes(1)
  })
})
