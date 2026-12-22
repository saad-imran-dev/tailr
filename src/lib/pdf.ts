import puppeteer from "puppeteer"

export function cvHtml(inner: string) {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>CV</title>
<style>
  @page { size: A4; margin: 14mm 16mm; }
  html, body { margin: 0; padding: 0; background: #fff; }
  /* The page margin comes from @page, so every page has one; the
     template's own padding would only give the first page a top margin. */
  .cv-doc { padding: 0 !important; max-width: none !important; }
  /* A heading never ends a page, a short section moves whole to the next page,
     and a job, a project or a bullet is never cut in two. */
  .cv-doc h2 { break-after: avoid; }
  .cv-doc section[data-section="summary"],
  .cv-doc section[data-section="education"],
  .cv-doc section[data-section="skills"] { break-inside: avoid; }
  .cv-doc section > div, .cv-doc li { break-inside: avoid; }
</style>
</head>
<body>${inner}</body>
</html>
`
}

export async function renderPdf(html: string): Promise<Uint8Array> {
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
