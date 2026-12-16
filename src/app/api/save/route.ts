import { mkdir, writeFile } from "node:fs/promises"
import path from "node:path"
import { guardRequest } from "@/lib/guard-request"
import { cvHtml, renderPdf } from "@/lib/pdf"
import { errorLabel } from "@/lib/safe-error"
import { NextResponse } from "next/server"

export const runtime = "nodejs"
export const maxDuration = 60

function slugify(s: string) {
  return s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
}

export async function POST(req: Request) {
  const refused = guardRequest(req)
  if (refused) return refused
  try {
    const body = await req.json()
    const company = (body?.company ?? "").toString().trim()
    const jobTitle = (body?.jobTitle ?? "").toString().trim()
    const cvMarkup = (body?.cvHtml ?? "").toString()
    const coverLetter = (body?.coverLetter ?? "").toString()

    if (!cvMarkup.trim()) {
      return NextResponse.json({ error: "cvHtml is required" }, { status: 400 })
    }

    const date = new Date().toISOString().slice(0, 10)
    const slug =
      [slugify(company), slugify(jobTitle), date].filter(Boolean).join("-") ||
      `cv-${date}`

    const dir = path.join(process.cwd(), "saved")
    await mkdir(dir, { recursive: true })

    const pdf = await renderPdf(cvHtml(cvMarkup))
    await writeFile(path.join(dir, `${slug}.pdf`), pdf)
    if (coverLetter.trim()) {
      await writeFile(path.join(dir, `${slug}.txt`), coverLetter, "utf8")
    }

    return NextResponse.json({
      savedTo: dir,
      cv: `${slug}.pdf`,
      coverLetter: coverLetter.trim() ? `${slug}.txt` : null,
    })
  } catch (err) {
    const message = err instanceof Error ? err.message : "Unknown error"
    console.error("[/api/save]", errorLabel(err))
    return NextResponse.json({ error: message }, { status: 500 })
  }
}
