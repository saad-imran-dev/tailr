import { readFile } from "node:fs/promises"
import type { TailoredCV } from "../types"
import type { Budget } from "./select"

// Chromium writes each page as its own "/Type /Page" object; "/Type /Pages" is
// the page tree, not a page.
export function pagesIn(pdf: Buffer): number {
  return (pdf.toString("latin1").match(/\/Type\s*\/Page(?![A-Za-z])/g) ?? [])
    .length
}

// Renders the CV at each level in turn, from the fullest to the tightest, and
// keeps the first that fits on one page. When none does, the tightest is what
// stays on disk. A single level is rendered once and not measured.
export async function renderFitted(args: {
  levels: (Budget | null)[]
  outPath: string
  build: (budget: Budget | null) => TailoredCV
  render: (opts: { cv: TailoredCV; outPath: string }) => Promise<void>
}): Promise<void> {
  const { levels, outPath, build, render } = args
  for (const [i, budget] of levels.entries()) {
    await render({ cv: build(budget), outPath })
    if (i === levels.length - 1) return
    if (pagesIn(await readFile(outPath)) <= 1) return
  }
}
