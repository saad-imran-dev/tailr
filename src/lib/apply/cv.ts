import type { ProfileSnapshot, TailoredCV } from "../types"

export type VariantLike = {
  name: string
  summary: string
  skillOrder: string[]
  experienceBulletIds: string[]
  projectIds: string[]
  // The pool the job ranks and the quotas that cap what is shown (see select.ts).
  // Absent or empty: the variant's default selection is the whole pool.
  poolBulletIds?: string[]
  bulletQuotas?: unknown
  skillQuota?: number
}

// A CV made only of what the variant selects. Nothing is rewritten: bullets are
// the stored text, and the summary is whatever the caller passes.
export function cvFromVariant(
  variant: VariantLike,
  snapshot: ProfileSnapshot,
  summary: string,
): TailoredCV {
  const bulletIds = new Set(variant.experienceBulletIds)
  const projectIds = new Set(variant.projectIds)

  const selectedExperiences = snapshot.experiences
    .map((e) => ({
      company: e.company,
      role: e.role,
      location: e.location,
      startDate: e.startDate,
      endDate: e.endDate,
      bullets: e.bullets.filter((b) => bulletIds.has(b.id)).map((b) => b.text),
    }))
    .filter((e) => e.bullets.length > 0)

  const selectedProjects = snapshot.projects
    .filter((p) => projectIds.has(p.id))
    .map((p) => ({
      name: p.name,
      description: p.description,
      techUsed: p.techUsed,
      link: p.link,
      bullets: p.bullets.map((b) => b.text),
    }))

  const byName = new Map(snapshot.skills.map((s) => [s.name, s]))
  const wanted =
    variant.skillOrder.length === 0
      ? snapshot.skills
      : variant.skillOrder.flatMap((name) => byName.get(name) ?? [])
  // A skill is listed once, at its first place; names that differ only in case
  // are the same skill.
  const seen = new Set<string>()
  const selectedSkills = wanted.flatMap((s) => {
    const key = s.name.toLowerCase()
    if (seen.has(key)) return []
    seen.add(key)
    return [{ name: s.name, category: s.category }]
  })

  return {
    selectedSummary: summary,
    selectedSkills,
    selectedExperiences,
    selectedProjects,
    selectedEducation: snapshot.education.map((e) => ({
      institution: e.institution,
      degree: e.degree,
      field: e.field,
      country: e.country,
      startDate: e.startDate,
      endDate: e.endDate,
    })),
    matchedKeywords: [],
    missingKeywords: [],
  }
}
