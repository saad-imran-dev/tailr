import { stat } from "node:fs/promises"
import path from "node:path"
import type { Application } from "@prisma/client"
import { prisma } from "../prisma"
import { loadProfileSnapshot } from "../profile-snapshot"
import { renderFitted } from "./fit"
import { requirementsOf } from "./packet"
import type { renderCvPdf } from "./render-cv"
import { cvForJob, levelsFor } from "./select"
import { PACKET_ID_SHAPE, PDF_FAILED_WARNING, isPreparing } from "./status"

export type RerenderErrorCode =
  | "not_found"
  | "preparing"
  | "no_variant"
  | "no_profile"
  | "render_failed"
  // Not done, because it would replace something worth keeping (a PDF that is
  // there, or the one that was used for an application): forcing it is the
  // owner's decision.
  | "has_pdf"
  | "applied"
  // Another request is making this packet's PDF right now.
  | "busy"

// A failure with a plain message for the person who clicked: never the text of
// the error that caused it.
export class RerenderError extends Error {
  code: RerenderErrorCode

  constructor(code: RerenderErrorCode, message: string) {
    super(message)
    this.name = "RerenderError"
    this.code = code
  }
}

const PACKETS_DIR = path.join("saved", "applications")

// One render per packet at a time, across requests of this server (the state
// sits on globalThis so every route bundle sees the same set).
const g = globalThis as { __tailrRendering?: Set<string> }
const rendering = () => {
  g.__tailrRendering ??= new Set()
  return g.__tailrRendering
}

// Makes the CV PDF of a packet again (the first one failed, for instance on an
// old Node or from the wrong folder). Everything comes from what is stored: the
// summary text, the variant and the alias; the texts are not written again and
// nothing is sent anywhere. The snapshot is the plain one (no metrics, no
// languages): it only builds the CV.
//
// It refuses to replace a PDF that is there, or the PDF of a packet that was
// applied to (that one is the file that was used), unless force is set; and it
// refuses a second render of the same packet while one is running.
export async function rerenderPdf(
  id: string,
  deps: {
    pdf?: typeof renderCvPdf
    snapshot?: typeof loadProfileSnapshot
    outRoot?: string
    force?: boolean
  } = {},
): Promise<Application> {
  const running = rendering()
  if (running.has(id)) {
    throw new RerenderError(
      "busy",
      "The PDF of this packet is already being made: wait for it to finish",
    )
  }
  running.add(id)
  try {
    return await render(id, deps)
  } finally {
    running.delete(id)
  }
}

async function render(
  id: string,
  deps: {
    pdf?: typeof renderCvPdf
    snapshot?: typeof loadProfileSnapshot
    outRoot?: string
    force?: boolean
  },
): Promise<Application> {
  const application = await prisma.application.findUnique({ where: { id } })
  if (!application || !PACKET_ID_SHAPE.test(application.id)) {
    throw new RerenderError("not_found", "That application does not exist")
  }
  if (isPreparing(application)) {
    throw new RerenderError(
      "preparing",
      "This packet is still being prepared: try again in a moment",
    )
  }
  const outPath = path.join(
    deps.outRoot ?? path.join(process.cwd(), PACKETS_DIR),
    application.id,
    "cv.pdf",
  )
  if (!deps.force) {
    if (application.status === "applied" || application.appliedAt) {
      throw new RerenderError(
        "applied",
        "This packet was applied to, so its PDF is the one that was used. It is kept unless you ask for a new one",
      )
    }
    // A file with something in it. A path in the database with no file is the
    // same as no PDF.
    const existing = await stat(outPath).catch(() => null)
    if (existing?.isFile() && existing.size > 0) {
      throw new RerenderError(
        "has_pdf",
        "This packet already has a PDF. It is kept unless you ask for a new one",
      )
    }
  }
  const variant = application.cvVariantId
    ? await prisma.cvVariant.findUnique({
        where: { id: application.cvVariantId },
      })
    : null
  if (!variant) {
    throw new RerenderError(
      "no_variant",
      "The CV variant of this packet no longer exists",
    )
  }
  // What the posting asks for decides which of the variant's items are printed.
  const job = await prisma.jobPosting.findUnique({
    where: { id: application.jobId },
    include: { score: true },
  })
  const searchProfile = application.searchProfileId
    ? await prisma.searchProfile.findUnique({
        where: { id: application.searchProfileId },
      })
    : null
  const snapshot = await (deps.snapshot ?? loadProfileSnapshot)()
  if (!snapshot.profile) {
    throw new RerenderError("no_profile", "There is no profile yet")
  }

  try {
    const profile = snapshot.profile
    const render = deps.pdf ?? (await import("./render-cv")).renderCvPdf
    await renderFitted({
      levels: levelsFor(searchProfile?.jobTypes),
      outPath,
      build: (budget) =>
        cvForJob(
          variant,
          snapshot,
          application.summaryText,
          requirementsOf(job?.score?.requirements),
          budget,
        ),
      render: ({ cv, outPath }) =>
        render({
          cv,
          profile: { ...profile, email: application.alias },
          outPath,
        }),
    })
  } catch (err) {
    // Only the kind of failure goes to the log: the message can carry paths or
    // posting text.
    const e = err as { name?: unknown; code?: unknown } | null
    console.error(
      "[packet] PDF render failed:",
      typeof e?.name === "string" ? e.name : "unknown",
      typeof e?.code === "string" ? e.code : "none",
    )
    throw new RerenderError(
      "render_failed",
      "The PDF could not be rendered. The server log says what kind of failure it was",
    )
  }

  return prisma.application.update({
    where: { id: application.id },
    data: {
      pdfPath: path.posix.join(
        PACKETS_DIR.replace(/\\/g, "/"),
        application.id,
        "cv.pdf",
      ),
      warnings: application.warnings.filter((w) => w !== PDF_FAILED_WARNING),
    },
  })
}
