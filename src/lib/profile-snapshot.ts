import { prisma } from "./prisma"
import type { ProfileSnapshot } from "./types"

// Every ordering ends with the id: rows with equal order values (a delete leaves
// them) would otherwise come back in any order, and a CV could change between
// two renders.
//
// The metric of a bullet is only for checking and writing application text, and
// is likewise left out (the key is absent, not null) unless asked for.
//
// Languages are only for scoring a job: the snapshot that goes to Gemini for
// tailoring is exactly what it was before, so they are left out unless asked for.
export async function loadProfileSnapshot(
  opts: { includeLanguages?: boolean; includeMetrics?: boolean } = {},
): Promise<ProfileSnapshot> {
  const [profile, skills, experiences, projects, education, languages] =
    await Promise.all([
      prisma.profile.findFirst(),
      prisma.skill.findMany({
        orderBy: [{ category: "asc" }, { name: "asc" }, { id: "asc" }],
      }),
      prisma.experience.findMany({
        orderBy: [{ order: "asc" }, { id: "asc" }],
        include: {
          bullets: {
            orderBy: [{ order: "asc" }, { id: "asc" }],
            include: { skills: true },
          },
        },
      }),
      prisma.project.findMany({
        orderBy: [{ order: "asc" }, { id: "asc" }],
        include: {
          bullets: {
            orderBy: [{ order: "asc" }, { id: "asc" }],
            include: { skills: true },
          },
        },
      }),
      prisma.education.findMany({
        orderBy: [{ order: "asc" }, { id: "asc" }],
      }),
      opts.includeLanguages
        ? prisma.language.findMany({
            orderBy: [{ name: "asc" }, { id: "asc" }],
          })
        : Promise.resolve(null),
    ])

  return {
    profile: profile
      ? {
          name: profile.name,
          email: profile.email,
          phone: profile.phone,
          location: profile.location,
          summary: profile.summary,
          githubUrl: profile.githubUrl,
          linkedinUrl: profile.linkedinUrl,
          portfolioUrl: profile.portfolioUrl,
        }
      : null,
    skills: skills.map((s) => ({
      id: s.id,
      name: s.name,
      category: s.category,
      proficiency: s.proficiency,
      yearsExperience: s.yearsExperience,
      notes: s.notes,
    })),
    experiences: experiences.map((e) => ({
      id: e.id,
      company: e.company,
      role: e.role,
      location: e.location,
      startDate: e.startDate.toISOString().slice(0, 10),
      endDate: e.endDate ? e.endDate.toISOString().slice(0, 10) : null,
      bullets: e.bullets.map((b) => ({
        id: b.id,
        text: b.text,
        skills: b.skills.map((s) => s.name),
        ...(opts.includeMetrics ? { metric: b.metric ?? null } : {}),
      })),
    })),
    projects: projects.map((p) => ({
      id: p.id,
      name: p.name,
      description: p.description,
      techUsed: p.techUsed,
      link: p.link,
      bullets: p.bullets.map((b) => ({
        id: b.id,
        text: b.text,
        skills: b.skills.map((s) => s.name),
        ...(opts.includeMetrics ? { metric: b.metric ?? null } : {}),
      })),
    })),
    education: education.map((e) => ({
      id: e.id,
      institution: e.institution,
      degree: e.degree,
      field: e.field,
      country: e.country,
      startDate: e.startDate.toISOString().slice(0, 10),
      endDate: e.endDate ? e.endDate.toISOString().slice(0, 10) : null,
    })),
    ...(languages
      ? {
          languages: languages.map((l) => ({
            name: l.name,
            proficiency: l.proficiency,
          })),
        }
      : {}),
  }
}
