import { realpath } from "node:fs/promises"
import path from "node:path"
import { PACKET_ID_SHAPE } from "./status"

// Packets live in saved/applications/<application id>/ under the folder Tailr
// was started from.
export const packetsRoot = (cwd: string = process.cwd()) =>
  path.join(cwd, "saved", "applications")

// The packet's PDF, or null. pdfPath comes from the database, so it is not
// trusted: the file is served only when the stored path is exactly the packet's
// own cv.pdf, and the real file (links followed) is that file in that folder
// under the packets root. A path that climbs out, points into another packet or
// goes through a link to somewhere else gets nothing.
export async function resolvePacketPdf(
  application: { id: string; pdfPath: string | null },
  opts: { root?: string; cwd?: string } = {},
): Promise<string | null> {
  const cwd = opts.cwd ?? process.cwd()
  const root = path.resolve(opts.root ?? packetsRoot(cwd))
  if (!application.pdfPath || !PACKET_ID_SHAPE.test(application.id)) return null

  const expected = path.join(root, application.id, "cv.pdf")
  if (path.resolve(cwd, application.pdfPath) !== expected) return null

  try {
    const realRoot = await realpath(root)
    const realDir = await realpath(path.dirname(expected))
    const realFile = await realpath(expected)
    const inFolder =
      path.dirname(realDir) === realRoot &&
      path.basename(realDir) === application.id
    const isTheFile =
      path.dirname(realFile) === realDir && path.basename(realFile) === "cv.pdf"
    return inFolder && isTheFile ? realFile : null
  } catch {
    return null
  }
}
