import { mkdir, writeFile } from "node:fs/promises"
import path from "node:path"
import { NextResponse } from "next/server"
import puppeteer from "puppeteer"

export const runtime = "nodejs"
export const maxDuration = 60

function slugify(s: string) {
  return s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
}

function cvHtml(inner: string) {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>CV</title>
<style>
  @page { size: A4; margin: 0; }
  html, body { margin: 0; padding: 0; background: #fff; }
</style>
</head>
<body>${inner}</body>
</html>
`
}

async function renderPdf(html: string): Promise<Uint8Array> {
  const browser = await puppeteer.launch({
    headless: true,
    args: ["--no-sandbox"],
  })
  try {
    const page = await browser.newPage()
    await page.setContent(html, { waitUntil: "load" })
    return await page.pdf({
      format: "a4",
      printBackground: true,
      margin: { top: "0", right: "0", bottom: "0", left: "0" },
    })
  } finally {
    await browser.close()
  }
}

export async function POST(req: Request) {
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
    console.error("[/api/save]", err)
    return NextResponse.json({ error: message }, { status: 500 })
  }
}
