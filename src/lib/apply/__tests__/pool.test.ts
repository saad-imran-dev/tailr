import { describe, expect, it } from "vitest"
import type { ProfileSnapshot } from "../../types"
import { generatePool } from "../pool"

const bullet = (id: string, skills: string[] = []) => ({
  id,
  text: `Bullet ${id}`,
  skills,
})

const role = (id: string, bullets: ReturnType<typeof bullet>[]) => ({
  id,
  company: `Company ${id}`,
  role: "Engineer",
  location: null,
  startDate: "2024-01-01",
  endDate: null,
  bullets,
})

const snapshot = (experiences: ReturnType<typeof role>[]): ProfileSnapshot => ({
  profile: null,
  skills: [],
  experiences,
  projects: [],
  education: [],
})

const variant = {
  skillOrder: ["TypeScript", "NestJS", "Cypress", "AWS"],
  experienceBulletIds: ["a1", "a2"],
}

describe("generatePool", () => {
  it("adds the bullets that carry at least three of the variant's skills", () => {
    const snap = snapshot([
      role("e1", [
        bullet("a1"),
        bullet("a2"),
        bullet("a3", ["TypeScript", "NestJS", "Cypress"]),
        bullet("a4", ["TypeScript", "NestJS"]),
        bullet("a5", ["Python", "Go", "Rust"]),
      ]),
    ])
    expect(generatePool(variant, snap).poolBulletIds).toEqual([
      "a1",
      "a2",
      "a3",
    ])
  })

  it("matches skills without regard to case and counts each skill once per bullet", () => {
    const snap = snapshot([
      role("e1", [
        bullet("a1"),
        bullet("a2"),
        bullet("a3", ["typescript", "NESTJS", "cypress"]),
        bullet("a4", ["TypeScript", "TypeScript", "TypeScript"]),
      ]),
    ])
    const pool = generatePool(variant, snap).poolBulletIds
    expect(pool).toContain("a3")
    expect(pool).not.toContain("a4")
  })

  it("always keeps the default selection, in stored order", () => {
    const snap = snapshot([
      role("e1", [
        bullet("a0", ["TypeScript", "NestJS", "AWS"]),
        bullet("a1"),
        bullet("a2"),
      ]),
    ])
    expect(generatePool(variant, snap).poolBulletIds).toEqual([
      "a0",
      "a1",
      "a2",
    ])
  })

  it("sets each shown role's quota to the size of its default selection", () => {
    const snap = snapshot([
      role("e1", [bullet("a1"), bullet("a2"), bullet("a3")]),
      role("e2", [bullet("b1")]),
    ])
    const out = generatePool(
      { ...variant, experienceBulletIds: ["a1", "a2", "b1"] },
      snap,
    )
    expect(out.bulletQuotas).toEqual({ e1: 2, e2: 1 })
  })

  it("leaves out a role the variant does not show, even if its bullets fit the theme", () => {
    const snap = snapshot([
      role("e1", [bullet("a1"), bullet("a2")]),
      role("e2", [bullet("b1", ["TypeScript", "NestJS", "AWS"])]),
    ])
    const out = generatePool(variant, snap)
    expect(out.poolBulletIds).toEqual(["a1", "a2"])
    expect(out.bulletQuotas).toEqual({ e1: 2 })
  })

  it("gives a role at most 25 candidates, the best fits first, and never drops a default", () => {
    const many = Array.from({ length: 40 }, (_, i) =>
      bullet(
        `x${i}`,
        i < 20
          ? ["TypeScript", "NestJS", "Cypress", "AWS"]
          : ["TypeScript", "NestJS", "Cypress"],
      ),
    )
    const snap = snapshot([role("e1", [bullet("a1"), bullet("a2"), ...many])])
    const pool = generatePool(variant, snap).poolBulletIds
    expect(pool).toHaveLength(25)
    expect(pool).toContain("a1")
    expect(pool).toContain("a2")
    // The 23 extras are the 20 four-skill bullets and the first three of the rest.
    expect(pool).toContain("x19")
    expect(pool).toContain("x22")
    expect(pool).not.toContain("x23")
  })

  it("is empty for a variant that selects nothing", () => {
    const snap = snapshot([
      role("e1", [bullet("a1", ["TypeScript", "NestJS", "AWS"])]),
    ])
    expect(generatePool({ ...variant, experienceBulletIds: [] }, snap)).toEqual(
      {
        poolBulletIds: [],
        bulletQuotas: {},
      },
    )
  })
})
