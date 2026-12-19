import { guardRequest } from "@/lib/guard-request"
import { importLinkedIn } from "@/lib/linkedin/import"
import { parseLinkedInZip } from "@/lib/linkedin/parse"
import { NextResponse } from "next/server"

const MAX_UPLOAD_BYTES = 50 * 1024 * 1024

const bad = (error: string) => NextResponse.json({ error }, { status: 400 })

export async function POST(req: Request) {
  const refused = guardRequest(req)
  if (refused) return refused
  let form: FormData
  try {
    form = await req.formData()
  } catch {
    return bad("Send the LinkedIn export as multipart form data")
  }

  const file = form.get("file")
  if (!(file instanceof Blob) || file.size === 0) {
    return bad("A LinkedIn export ZIP is required in the 'file' field")
  }
  if (file.size > MAX_UPLOAD_BYTES) return bad("The ZIP file is too large")

  // Parser errors are about the upload (not a ZIP, wrong ZIP, bad CSV) and
  // never contain row content, so they are safe to show.
  let parsed: Awaited<ReturnType<typeof parseLinkedInZip>>
  try {
    parsed = await parseLinkedInZip(Buffer.from(await file.arrayBuffer()))
  } catch (err) {
    return bad(
      err instanceof Error ? err.message : "Could not read the ZIP file",
    )
  }

  return NextResponse.json(await importLinkedIn(parsed))
}
