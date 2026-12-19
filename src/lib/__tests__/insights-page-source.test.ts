import { readFileSync } from "node:fs"
import { describe, expect, it } from "vitest"

// The insights page shows numbers and the names the owner gave (CV variants,
// search profiles): plain text only, one route, no markup from a string.
const page = readFileSync("src/app/insights/page.tsx", "utf8")

describe("the insights page source", () => {
  it("renders text only", () => {
    expect(page).not.toMatch(
      /dangerouslySetInnerHTML|innerHTML|outerHTML|insertAdjacentHTML|document\.write/,
    )
    expect(page).not.toMatch(
      /\beval\s*\(|new Function|<script|<iframe|<img|window\.open/,
    )
  })

  it("reads one route and nothing else, and stores and prints nothing", () => {
    const urls = [...page.matchAll(/fetch\(\s*["`]([^"`?]*)/g)].map((m) => m[1])
    expect(urls).toEqual(["/api/insights"])
    expect(page).not.toMatch(
      /console\.|localStorage|sessionStorage|document\.cookie|process\.env/,
    )
  })

  it("takes every number from the view model, with its denominator: no percentage is computed here", () => {
    expect(page).toMatch(/rowView/)
    expect(page).not.toMatch(/\* ?100|toFixed|Math\.round/)
    expect(page).not.toMatch(/%\s*<|\{[^}]*\}%/)
  })

  it("explains what a reply is, and says what counts as having happened", () => {
    expect(page).toMatch(/automatic acknowledgement/i)
    expect(page).toMatch(/accepted/i)
    expect(page).toMatch(/not enough data|fewer than\s+20/i)
  })

  it("has an empty state and an error state, with no raw error text", () => {
    expect(page).toMatch(/No applications/)
    expect(page).toMatch(/Could not load/)
    expect(page).not.toMatch(/\.message|String\(err/)
  })
})
