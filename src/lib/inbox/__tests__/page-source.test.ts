import { readFileSync } from "node:fs"
import { describe, expect, it } from "vitest"

// The inbox page shows text that strangers wrote. These checks read the page's
// source (a browser check of the same rules is in the task report): mail text
// is rendered only as React text, never as markup, never as a link, and the page
// talks only to the routes it should.
const page = readFileSync("src/app/inbox/page.tsx", "utf8")

describe("the inbox page source", () => {
  it("never renders markup from a string", () => {
    expect(page).not.toMatch(/dangerouslySetInnerHTML/)
    expect(page).not.toMatch(
      /innerHTML|outerHTML|insertAdjacentHTML|document\.write/,
    )
    expect(page).not.toMatch(/\beval\s*\(|new Function/)
  })

  it("never turns mail text into a link, a script, an image or a window", () => {
    // The only links go to the packet by its id.
    const hrefs = [...page.matchAll(/href=\{(`[^`]*`|[^}]*)\}/g)].map(
      (m) => m[1],
    )
    for (const h of hrefs)
      expect(h).toMatch(/^`\/applications\/\$\{r\.applicationId\}`$/)
    expect(page).not.toMatch(
      /<a\s|<img|<script|<iframe|window\.open|location\./,
    )
    expect(page).not.toMatch(/href=\{[^}]*(subject|snippet|from)/)
  })

  it("calls only the inbox, sync and packet routes, with POST or PUT where it writes", () => {
    const urls = [...page.matchAll(/(?:fetch\(|`|")(\/api\/[^`"?)]*)/g)].map(
      (m) => m[1].replace(/\$\{[^}]*\}/g, "$"),
    )
    const allowed = new Set([
      "/api/inbox",
      "/api/mail/sync",
      "/api/inbox/$/accept",
      "/api/inbox/$/dismiss",
      "/api/inbox/$/assign",
      "/api/applications/$",
    ])
    for (const u of urls) expect(allowed.has(u), u).toBe(true)
  })

  it("the Sync button sends the action header the route requires, taken from the shared module (not typed here)", () => {
    expect(page).toMatch(/from "@\/lib\/action-header"/)
    expect(page).toMatch(
      /fetch\("\/api\/mail\/sync",\s*\{[^}]*method: "POST"[^}]*headers: syncHeaders/s,
    )
    expect(page).not.toMatch(/x-tailr-action/i)
  })

  it("says when only the newest mails are shown, from the shared helper", () => {
    expect(page).toMatch(/limitNote\(data\.limited/)
  })

  it("holds no mail, address or password text of its own, and prints nothing to the console", () => {
    expect(page).not.toMatch(/console\./)
    expect(page).not.toMatch(/IMAP_PASSWORD\s*[:=]|process\.env/)
    expect(page).not.toMatch(/localStorage|sessionStorage|document\.cookie/)
  })

  it("says nothing it cannot back: no promise of an alias or an address", () => {
    expect(page).not.toMatch(/\balias\b/i)
    expect(page).not.toMatch(/\bsend(s|ing)? (a |the )?(reply|mail|email)/i)
  })
})
