import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { packetsRoot, resolvePacketPdf } from "../files"

const ID = "abcd1234abcd1234"
let base: string
let root: string

beforeEach(async () => {
  base = await mkdtemp(path.join(tmpdir(), "tailr-files-"))
  root = path.join(base, "saved", "applications")
  await mkdir(path.join(root, ID), { recursive: true })
  await writeFile(path.join(root, ID, "cv.pdf"), "%PDF-ok")
})
afterEach(async () => {
  await rm(base, { recursive: true, force: true })
})

// pdfPath as the packet stores it: relative to the working directory.
const stored = (id = ID) => path.posix.join("saved/applications", id, "cv.pdf")
const resolve = (app: { id: string; pdfPath: string | null }) =>
  resolvePacketPdf(app, { root, cwd: base })

describe("packetsRoot", () => {
  it("is saved/applications under the working directory", () => {
    expect(packetsRoot("/x/y")).toBe(path.join("/x/y", "saved", "applications"))
  })
})

describe("resolvePacketPdf", () => {
  it("returns the file of the packet's own folder", async () => {
    const found = await resolve({ id: ID, pdfPath: stored() })
    expect(found).toMatch(/cv\.pdf$/)
    expect(found).toContain(ID)
  })

  it("has nothing when there is no path or no file", async () => {
    expect(await resolve({ id: ID, pdfPath: null })).toBeNull()
    await rm(path.join(root, ID, "cv.pdf"))
    expect(await resolve({ id: ID, pdfPath: stored() })).toBeNull()
  })

  it.each([
    ["a path that climbs out", "saved/applications/../../outside.pdf"],
    ["an absolute path", "/etc/passwd"],
    ["another packet's folder", "saved/applications/zzzz9999zzzz9999/cv.pdf"],
    ["another file name in the folder", `saved/applications/${ID}/secret.txt`],
    [
      "a path through the folder",
      `saved/applications/${ID}/../zzzz9999zzzz9999/cv.pdf`,
    ],
    [
      "the folder with a trailing part",
      `saved/applications/${ID}/cv.pdf/../../..`,
    ],
    ["an empty path", ""],
  ])("refuses %s", async (_name, pdfPath) => {
    await mkdir(path.join(root, "zzzz9999zzzz9999"), { recursive: true })
    await writeFile(path.join(root, "zzzz9999zzzz9999", "cv.pdf"), "other")
    await writeFile(path.join(root, ID, "secret.txt"), "secret")
    await writeFile(path.join(base, "outside.pdf"), "outside")
    expect(await resolve({ id: ID, pdfPath })).toBeNull()
  })

  it("refuses an id that is not a plain id, even with a matching file", async () => {
    await mkdir(path.join(root, "..", "evil"), { recursive: true })
    await writeFile(path.join(root, "..", "evil", "cv.pdf"), "evil")
    expect(
      await resolve({
        id: "../evil",
        pdfPath: "saved/applications/../evil/cv.pdf",
      }),
    ).toBeNull()
    expect(
      await resolve({ id: "A/B", pdfPath: "saved/applications/A/B/cv.pdf" }),
    ).toBeNull()
  })

  it("refuses a PDF that is a link to a file outside the folder", async () => {
    await writeFile(path.join(base, "outside.pdf"), "outside")
    await rm(path.join(root, ID, "cv.pdf"))
    await symlink(path.join(base, "outside.pdf"), path.join(root, ID, "cv.pdf"))
    expect(await resolve({ id: ID, pdfPath: stored() })).toBeNull()
  })

  it("refuses a packet folder that is a link to somewhere else", async () => {
    const other = path.join(base, "elsewhere")
    await mkdir(other, { recursive: true })
    await writeFile(path.join(other, "cv.pdf"), "elsewhere")
    await rm(path.join(root, ID), { recursive: true })
    await symlink(other, path.join(root, ID))
    expect(await resolve({ id: ID, pdfPath: stored() })).toBeNull()
  })
})
