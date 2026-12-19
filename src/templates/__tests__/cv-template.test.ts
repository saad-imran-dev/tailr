import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"
import type { TailoredCV } from "../../lib/types"
import { CVTemplate } from "../cv-template"

const cv = (link: string | null): TailoredCV => ({
  selectedSummary: "S",
  selectedSkills: [],
  selectedExperiences: [],
  selectedProjects: [
    { name: "Proj", description: "d", techUsed: "t", link, bullets: [] },
  ],
  selectedEducation: [],
  matchedKeywords: [],
  missingKeywords: [],
})

const header = (over: Record<string, string | null> = {}) => ({
  name: "Ada",
  email: "ada@example.com",
  phone: null,
  location: null,
  githubUrl: null,
  linkedinUrl: null,
  portfolioUrl: null,
  ...over,
})

const html = (profile: ReturnType<typeof header>, link: string | null = null) =>
  renderToStaticMarkup(
    createElement(CVTemplate, { profile, tailored: cv(link) }),
  )

describe("CVTemplate links", () => {
  it("makes http, https and mailto links", () => {
    const out = html(
      header({
        githubUrl: "https://github.com/ada",
        linkedinUrl: "HTTP://linkedin.com/in/ada",
        portfolioUrl: "mailto:ada@example.com",
      }),
      "https://example.com/p",
    )
    expect(out).toContain('href="https://github.com/ada"')
    expect(out).toContain('href="HTTP://linkedin.com/in/ada"')
    expect(out).toContain('href="mailto:ada@example.com"')
    expect(out).toContain('href="https://example.com/p"')
  })

  it.each([
    "javascript:alert(1)",
    " JaVaScRiPt:alert(1)",
    "data:text/html,<b>x</b>",
    "file:///etc/passwd",
    "ftp://example.com/x",
    "github.com/ada",
    "//example.com",
  ])("prints %s as plain text, with no link", (bad) => {
    const out = html(
      header({ githubUrl: bad, linkedinUrl: bad, portfolioUrl: bad }),
      bad,
    )
    expect(out).not.toContain("<a ")
    expect(out).not.toContain("href=")
    // The labels and the project link text are still there.
    expect(out).toContain("GitHub")
    expect(out).toContain("LinkedIn")
    expect(out).toContain("Portfolio")
  })

  it("keeps the project name and shows a bad project link as text", () => {
    const out = html(header(), "javascript:alert(1)")
    expect(out).toContain("Proj")
    expect(out).toContain("javascript:alert(1)")
    expect(out).not.toContain("href=")
  })
})
