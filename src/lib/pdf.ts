import puppeteer from "puppeteer"

export function cvHtml(inner: string) {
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
