import { describe, expect, it } from "vitest"
import { assertSeedable } from "../seed-guard"

describe("assertSeedable", () => {
  it("allows an empty database", () => {
    expect(() => assertSeedable(0, [])).not.toThrow()
  })

  it("refuses a non-empty database without --force", () => {
    expect(() => assertSeedable(3, [])).toThrow(/--force/)
  })

  it("allows a non-empty database with --force", () => {
    expect(() => assertSeedable(3, ["--force"])).not.toThrow()
  })
})
