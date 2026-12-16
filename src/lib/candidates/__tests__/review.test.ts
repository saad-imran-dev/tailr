import { describe, expect, it } from "vitest"
import { parseSkillsField, suggestTarget } from "../review"

const targets = {
  experiences: [
    { id: "e1", company: "Acme Payments Ltd", role: "Engineer" },
    { id: "e2", company: "Globex", role: "Intern" },
  ],
  projects: [
    { id: "p1", name: "Tailr" },
    { id: "p2", name: "Note G" },
  ],
}

describe("suggestTarget", () => {
  it("matches an experience company by case-insensitive substring", () => {
    expect(
      suggestTarget({ kind: "experience", hint: "acme payments" }, targets),
    ).toEqual({
      kind: "experience",
      id: "e1",
    })
    expect(
      suggestTarget({ kind: "experience", hint: "GLOBEX" }, targets),
    ).toEqual({
      kind: "experience",
      id: "e2",
    })
  })

  it("matches a project name by case-insensitive substring", () => {
    expect(suggestTarget({ kind: "project", hint: "tailr" }, targets)).toEqual({
      kind: "project",
      id: "p1",
    })
    expect(suggestTarget({ kind: "project", hint: "NOTE" }, targets)).toEqual({
      kind: "project",
      id: "p2",
    })
  })

  it("looks in the suggested kind first, then the other", () => {
    const both = {
      experiences: [{ id: "e1", company: "Tailr Inc", role: "x" }],
      projects: [{ id: "p1", name: "Tailr" }],
    }
    expect(suggestTarget({ kind: "project", hint: "tailr" }, both)?.kind).toBe(
      "project",
    )
    expect(
      suggestTarget({ kind: "experience", hint: "tailr" }, both)?.kind,
    ).toBe("experience")
    expect(suggestTarget({ kind: "project", hint: "globex" }, targets)).toEqual(
      {
        kind: "experience",
        id: "e2",
      },
    )
  })

  it("takes the first match", () => {
    const dup = {
      experiences: [
        { id: "a", company: "Foo", role: "x" },
        { id: "b", company: "Foo Bar", role: "y" },
      ],
      projects: [],
    }
    expect(suggestTarget({ kind: "experience", hint: "foo" }, dup)?.id).toBe(
      "a",
    )
  })

  it("returns null with no match, no suggestion or a blank hint", () => {
    expect(
      suggestTarget({ kind: "experience", hint: "Initech" }, targets),
    ).toBeNull()
    expect(suggestTarget(null, targets)).toBeNull()
    expect(suggestTarget({ kind: "project", hint: "" }, targets)).toBeNull()
    expect(suggestTarget({ kind: "project", hint: "   " }, targets)).toBeNull()
  })

  it("does not match the other way round (company inside the hint)", () => {
    expect(
      suggestTarget(
        { kind: "experience", hint: "Acme Payments Ltd and more" },
        targets,
      ),
    ).toBeNull()
  })

  it("handles empty target lists", () => {
    expect(
      suggestTarget(
        { kind: "project", hint: "x" },
        { experiences: [], projects: [] },
      ),
    ).toBeNull()
  })
})

describe("parseSkillsField", () => {
  it("splits on commas, trims and drops empties", () => {
    expect(parseSkillsField("Go, Rust ,, TypeScript ,")).toEqual([
      "Go",
      "Rust",
      "TypeScript",
    ])
  })

  it("keeps spaces inside a skill name", () => {
    expect(parseSkillsField("Node.js, machine learning ")).toEqual([
      "Node.js",
      "machine learning",
    ])
  })

  it("de-duplicates case-insensitively keeping the first spelling", () => {
    expect(parseSkillsField("Go, go, GO, Rust")).toEqual(["Go", "Rust"])
  })

  it("is empty for blank input", () => {
    expect(parseSkillsField("")).toEqual([])
    expect(parseSkillsField(" , , ")).toEqual([])
  })
})
