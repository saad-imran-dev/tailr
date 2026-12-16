import { readFile } from "node:fs/promises"
import { resolvePacketPdf } from "@/lib/apply/files"
import { isPreparing } from "@/lib/apply/status"
import { guardRequest } from "@/lib/guard-request"
import { prisma } from "@/lib/prisma"
import { NextResponse } from "next/server"

export const dynamic = "force-dynamic"
export const runtime = "nodejs"

const notFound = () =>
  NextResponse.json({ error: "No PDF for this application" }, { status: 404 })

// The packet's PDF. The path in the database is checked against the packet's
// own folder before anything is read (see resolvePacketPdf), and the answer is
// a PDF, shown inline and never sniffed as anything else.
export async function GET(
  _req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const refused = guardRequest(_req)
  if (refused) return refused
  const { id } = await params
  const application = await prisma.application.findUnique({ where: { id } })
  if (!application || isPreparing(application) || !application.pdfPath) {
    return notFound()
  }
  const file = await resolvePacketPdf({
    id: application.id,
    pdfPath: application.pdfPath,
  })
  if (!file) return notFound()
  let bytes: Buffer
  try {
    bytes = await readFile(file)
  } catch {
    return notFound()
  }
  return new Response(new Uint8Array(bytes), {
    headers: {
      "Content-Type": "application/pdf",
      "Content-Disposition": `inline; filename="cv-${application.id}.pdf"`,
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": "private, no-store",
    },
  })
}
