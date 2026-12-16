import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const { prismaMock } = vi.hoisted(() => ({
  prismaMock: {
    application: { findUnique: vi.fn(), update: vi.fn() },
    cvVariant: { findUnique: vi.fn() },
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
