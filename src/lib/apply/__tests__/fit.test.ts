import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import type { TailoredCV } from "../../types"
import { pagesIn, renderFitted } from "../fit"
import { type Budget, LEVELS, ONE_PAGE, levelsFor } from "../select"

const fakePdf = (pages: number) =>
  Array.from({ length: pages }, () => "<< /Type /Page /Parent 1 0 R >>")
    .concat("<< /Type /Pages /Count 9 >>")
    .join("\n")

let dir: string
beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "tailr-fit-"))
})
afterEach(async () => {
  await rm(dir, { recursive: true, force: true })
})

describe("pagesIn", () => {
  it("counts pages and not the page tree", () => {
    expect(pagesIn(Buffer.from(fakePdf(2)))).toBe(2)
    expect(pagesIn(Buffer.from(fakePdf(1)))).toBe(1)
  })
})

describe("levelsFor", () => {
  it("steps down from the one-page budget, and is one unlimited step for full-time", () => {
    expect(levelsFor(["internship"])[0]).toEqual(ONE_PAGE)
    expect(levelsFor(["internship"])).toEqual(LEVELS)
    expect(levelsFor(["full_time"])).toEqual([null])
  })
})

describe("renderFitted", () => {
  const run = async (
    pagesPerLevel: number[],
    levels: (Budget | null)[] = LEVELS,
  ) => {
    const out = path.join(dir, "cv.pdf")
    const tried: number[] = []
    await renderFitted({
      levels,
      outPath: out,
      build: (b) =>
        ({ selectedSummary: String(levels.indexOf(b)) }) as TailoredCV,
      render: async ({ cv }) => {
        const level = Number(cv.selectedSummary)
        tried.push(level)
        await writeFile(out, fakePdf(pagesPerLevel[level] ?? 1))
      },
    })
    return { tried, final: pagesIn(await readFile(out)) }
  }

  it("stops at the first level that fits one page", async () => {
    expect(await run([2, 2, 1, 1, 1])).toEqual({ tried: [0, 1, 2], final: 1 })
  })

  it("renders once when the first level already fits", async () => {
    expect((await run([1, 1, 1, 1, 1])).tried).toEqual([0])
  })

  it("ends on the tightest level when nothing fits, and keeps that file", async () => {
    const r = await run(LEVELS.map(() => 3))
    expect(r.tried).toEqual(LEVELS.map((_, i) => i))
    expect(r.final).toBe(3)
  })

  it("renders once and does not count pages when there is a single level", async () => {
    expect((await run([5], [null])).tried).toEqual([0])
  })
})
