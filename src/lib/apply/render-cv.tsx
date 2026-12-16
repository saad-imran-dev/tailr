import { mkdir, writeFile } from "node:fs/promises"
import path from "node:path"
import { renderToStaticMarkup } from "react-dom/server"
import { CVTemplate } from "../../templates/cv-template"
import { cvHtml, renderPdf } from "../pdf"
import type { TailoredCV } from "../types"

export async function renderCvPdf(opts: {
  cv: TailoredCV
  profile: {
    name: string
    email: string
    phone: string | null
    location: string | null
    githubUrl: string | null
    linkedinUrl: string | null
    portfolioUrl: string | null
  }
  outPath: string
}): Promise<void> {
  const markup = renderToStaticMarkup(
    <CVTemplate profile={opts.profile} tailored={opts.cv} />,
  )
  const pdf = await renderPdf(cvHtml(markup))
  await mkdir(path.dirname(opts.outPath), { recursive: true })
  await writeFile(opts.outPath, pdf)
}
