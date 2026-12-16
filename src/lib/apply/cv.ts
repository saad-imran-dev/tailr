import type { ProfileSnapshot, TailoredCV } from "../types"

export type VariantLike = {
  name: string
  summary: string
  skillOrder: string[]
  experienceBulletIds: string[]
  projectIds: string[]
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
  const selectedSkills =
    variant.skillOrder.length === 0
      ? snapshot.skills.map((s) => ({ name: s.name, category: s.category }))
      : variant.skillOrder.flatMap((name) => {
          const skill = byName.get(name)
          return skill ? [{ name: skill.name, category: skill.category }] : []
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
