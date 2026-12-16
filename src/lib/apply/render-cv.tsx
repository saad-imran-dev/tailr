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

// What is missing in the environment, with a text that says what to do. The
// code is what the server log shows (the text is for the person who reads the
// error; a log line must not carry messages, which can hold paths).
export class RenderEnvironmentError extends Error {
  code: "NODE_TOO_OLD" | "REACT_DOM_NOT_FOUND"

  constructor(code: RenderEnvironmentError["code"], message: string) {
    super(message)
    this.name = "RenderEnvironmentError"
    this.code = code
  }
}

// The renderer is resolved from the process working directory (the folder with
// package.json and node_modules): start Tailr from the repository root.
function loadRenderer(): Renderer {
  if (typeof process.getBuiltinModule !== "function") {
    throw new RenderEnvironmentError(
      "NODE_TOO_OLD",
      `Tailr needs Node 22.3 or newer to render PDFs; you are running ${process.version}`,
    )
  }
  const nodeRequire = process
    .getBuiltinModule("node:module")
    .createRequire(path.join(process.cwd(), "package.json"))
  try {
    return nodeRequire("react-dom/server") as Renderer
  } catch {
    throw new RenderEnvironmentError(
      "REACT_DOM_NOT_FOUND",
      "Tailr could not load react-dom/server: start it from the repository root, the folder that has node_modules (a standalone or Docker build must include node_modules/react-dom)",
    )
  }
}

const renderToStaticMarkup = (element: React.ReactElement) =>
  loadRenderer().renderToStaticMarkup(element)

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
