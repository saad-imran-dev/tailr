export type ReviewTargets = {
  experiences: { id: string; company: string; role: string }[]
  projects: { id: string; name: string }[]
}

export type TargetChoice = { kind: "experience" | "project"; id: string }

const includes = (haystack: string, needle: string) =>
  haystack.toLowerCase().includes(needle.toLowerCase())

// The target a candidate's hint points at: the hint is a case-insensitive
// substring of an experience's company or a project's name. The suggested kind
// is searched first, then the other; the first match wins.
export function suggestTarget(
  suggested: { kind: "experience" | "project"; hint: string } | null,
  targets: ReviewTargets,
): TargetChoice | null {
  const hint = suggested?.hint.trim()
  if (!suggested || !hint) return null

  const experience = () => {
    const found = targets.experiences.find((e) => includes(e.company, hint))
    return found ? ({ kind: "experience", id: found.id } as const) : null
  }
  const project = () => {
    const found = targets.projects.find((p) => includes(p.name, hint))
    return found ? ({ kind: "project", id: found.id } as const) : null
  }
  return suggested.kind === "experience"
    ? (experience() ?? project())
    : (project() ?? experience())
}

// Skills are typed as one comma-separated line. The page keeps the raw text
// while typing and calls this only on submit, so spaces typed mid-word survive.
export function parseSkillsField(text: string): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const part of text.split(",")) {
    const name = part.trim()
    if (name && !seen.has(name.toLowerCase())) {
      seen.add(name.toLowerCase())
      out.push(name)
    }
  }
  return out
}
