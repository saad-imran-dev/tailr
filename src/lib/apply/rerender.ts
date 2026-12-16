import path from "node:path"
import type { Application } from "@prisma/client"
import { prisma } from "../prisma"
import { loadProfileSnapshot } from "../profile-snapshot"
import { cvFromVariant } from "./cv"
import type { renderCvPdf } from "./render-cv"
import { PACKET_ID_SHAPE, PDF_FAILED_WARNING, isPreparing } from "./status"

export type RerenderErrorCode =
  | "not_found"
  | "preparing"
  | "no_variant"
  | "no_profile"
  | "render_failed"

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

// Makes the CV PDF of a packet again (the first one failed, for instance on an
// old Node or from the wrong folder). Everything comes from what is stored: the
// summary text, the variant and the alias; the texts are not written again and
// nothing is sent anywhere. The snapshot is the plain one (no metrics, no
// languages): it only builds the CV.
export async function rerenderPdf(
  id: string,
  deps: {
    pdf?: typeof renderCvPdf
    snapshot?: typeof loadProfileSnapshot
    outRoot?: string
  } = {},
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
  const snapshot = await (deps.snapshot ?? loadProfileSnapshot)()
  if (!snapshot.profile) {
    throw new RerenderError("no_profile", "There is no profile yet")
  }

  const outPath = path.join(
    deps.outRoot ?? path.join(process.cwd(), PACKETS_DIR),
    application.id,
    "cv.pdf",
  )
  try {
    const render = deps.pdf ?? (await import("./render-cv")).renderCvPdf
    await render({
      cv: cvFromVariant(variant, snapshot, application.summaryText),
      profile: { ...snapshot.profile, email: application.alias },
      outPath,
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
