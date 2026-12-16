import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  writeFile as realWrite,
} from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("node:fs/promises", async (importOriginal) => {
  const real = await importOriginal<typeof import("node:fs/promises")>()
  return {
    ...real,
    writeFile: vi.fn(real.writeFile),
    rename: vi.fn(real.rename),
  }
})

import { rename, writeFile } from "node:fs/promises"
import {
  type CandidatesFile,
  markDecided,
  readCandidates,
  readState,
  writeCandidates,
} from "../store"

const candidate = (id: string) => ({
  id,
  theme: "T",
  text: `text ${id}`,
  skills: ["Go"],
  sourceRefs: [
    { type: "pr" as const, ref: "o/r#1", url: "https://github.com/o/r/pull/1" },
  ],
  suggestedTarget: { kind: "project" as const, hint: "r" },
  redacted: false,
})

const file = (...ids: string[]): CandidatesFile => ({
  generatedAt: "2026-06-01T00:00:00.000Z",
  activityMetrics: [
    { label: "Stories completed", value: "1", source: "Shortcut" },
  ],
  candidates: ids.map(candidate),
  warnings: [],
})

let dir: string
let paths: { candidates: string; state: string }

beforeEach(async () => {
  vi.clearAllMocks()
  dir = await mkdtemp(join(tmpdir(), "cand-"))
  paths = {
    candidates: join(dir, "saved", "candidates.json"),
    state: join(dir, "saved", "state.json"),
  }
})

describe("writeCandidates", () => {
  it("writes a temp file in the same folder, then renames it over the target", async () => {
    await writeCandidates(file("a"), paths.candidates)

    const written = vi.mocked(writeFile).mock.calls[0][0] as string
    const renamed = vi.mocked(rename).mock.calls[0]
    expect(written).not.toBe(paths.candidates)
    expect(written.endsWith(".tmp")).toBe(true)
    expect(join(written, "..")).toBe(join(paths.candidates, ".."))
    expect(renamed).toEqual([written, paths.candidates])
    expect(vi.mocked(writeFile).mock.invocationCallOrder[0]).toBeLessThan(
      vi.mocked(rename).mock.invocationCallOrder[0],
    )
  })

  it("leaves no .tmp file and a final file that parses", async () => {
    await writeCandidates(file("a", "b"), paths.candidates)
    expect(await readdir(join(dir, "saved"))).toEqual(["candidates.json"])
    expect(JSON.parse(await readFile(paths.candidates, "utf8"))).toEqual(
      file("a", "b"),
    )
  })

  it("replaces an existing file whole", async () => {
    await writeCandidates(file("a"), paths.candidates)
    await writeCandidates(file("b"), paths.candidates)
    expect(
      (await readCandidates(paths.candidates))?.candidates.map((c) => c.id),
    ).toEqual(["b"])
    expect(await readdir(join(dir, "saved"))).toEqual(["candidates.json"])
  })

  it("keeps the old file and removes the temp file when the rename fails", async () => {
    await writeCandidates(file("old"), paths.candidates)
    vi.mocked(rename).mockRejectedValueOnce(new Error("disk full"))
    await expect(
      writeCandidates(file("new"), paths.candidates),
    ).rejects.toThrow("disk full")
    expect(await readdir(join(dir, "saved"))).toEqual(["candidates.json"])
    expect((await readCandidates(paths.candidates))?.candidates[0].id).toBe(
      "old",
    )
  })

  it("keeps the old file when the write itself fails", async () => {
    await writeCandidates(file("old"), paths.candidates)
    vi.mocked(writeFile).mockRejectedValueOnce(new Error("no space"))
    await expect(
      writeCandidates(file("new"), paths.candidates),
    ).rejects.toThrow("no space")
    expect(await readdir(join(dir, "saved"))).toEqual(["candidates.json"])
    expect((await readCandidates(paths.candidates))?.candidates[0].id).toBe(
      "old",
    )
  })
})

describe("readCandidates and readState", () => {
  it("return null and an empty list when the files are missing", async () => {
    expect(await readCandidates(paths.candidates)).toBeNull()
    expect(await readState(paths.state)).toEqual({ decided: [] })
  })

  it("throw on damaged files instead of treating them as empty", async () => {
    await mkdir(join(dir, "saved"))
    await realWrite(paths.candidates, "{ nope")
    await realWrite(paths.state, JSON.stringify({ decided: "x" }))
    await expect(readCandidates(paths.candidates)).rejects.toThrow(
      /not valid JSON/,
    )
    await expect(readState(paths.state)).rejects.toThrow(/expected shape/)
  })

  it("round-trips a file", async () => {
    await writeCandidates(file("a"), paths.candidates)
    expect(await readCandidates(paths.candidates)).toEqual(file("a"))
  })
})

describe("markDecided", () => {
  it("records the id and removes the candidate from the file", async () => {
    await writeCandidates(file("a", "b"), paths.candidates)
    await markDecided("a", paths)
    expect(
      (await readCandidates(paths.candidates))?.candidates.map((c) => c.id),
    ).toEqual(["b"])
    expect(await readState(paths.state)).toEqual({ decided: ["a"] })
  })

  it("does not record the same id twice", async () => {
    await writeCandidates(file("a"), paths.candidates)
    await markDecided("a", paths)
    await markDecided("a", paths)
    expect(await readState(paths.state)).toEqual({ decided: ["a"] })
  })

  it("works when there is no candidates file", async () => {
    await markDecided("z", paths)
    expect(await readState(paths.state)).toEqual({ decided: ["z"] })
    expect(await readCandidates(paths.candidates)).toBeNull()
  })

  it("keeps every decision when called several times at once", async () => {
    await writeCandidates(file("a", "b", "c", "d"), paths.candidates)
    await Promise.all(["a", "b", "c"].map((id) => markDecided(id, paths)))
    expect((await readState(paths.state)).decided.sort()).toEqual([
      "a",
      "b",
      "c",
    ])
    expect(
      (await readCandidates(paths.candidates))?.candidates.map((c) => c.id),
    ).toEqual(["d"])
  })

  it("leaves no temp files behind", async () => {
    await writeCandidates(file("a"), paths.candidates)
    await markDecided("a", paths)
    expect((await readdir(join(dir, "saved"))).sort()).toEqual([
      "candidates.json",
      "state.json",
    ])
  })
})
