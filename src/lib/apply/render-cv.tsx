import { mkdir, writeFile } from "node:fs/promises"
import path from "node:path"
import { CVTemplate } from "../../templates/cv-template"
import { cvHtml, renderPdf } from "../pdf"
import type { TailoredCV } from "../types"

// react-dom/server is loaded with Node's own require, at the moment it is
// needed, and not imported. Next's compiler refuses a static import of it in
// anything a route handler or a page reaches ("You're importing a component that
// imports react-dom/server"), and under its server-component conditions every
// react-dom/server entry is a stub that throws. The real module is the one in
// node_modules, which is the same React build Next bundles (a test pins that).
// The loader comes from process.getBuiltinModule, not from an import: webpack
// rewrites a createRequire() call into its own require, which brings the stub
// back.
type Renderer = {
  renderToStaticMarkup: (element: React.ReactElement) => string
}
const nodeRequire = process
  .getBuiltinModule("node:module")
  .createRequire(path.join(process.cwd(), "package.json"))
const renderToStaticMarkup = (element: React.ReactElement) =>
  (nodeRequire("react-dom/server") as Renderer).renderToStaticMarkup(element)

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
