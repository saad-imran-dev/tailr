import { prisma } from "./prisma"
import type { ProfileSnapshot } from "./types"

export async function loadProfileSnapshot(): Promise<ProfileSnapshot> {
  const [profile, skills, experiences, projects, education, languages] =
    await Promise.all([
      prisma.profile.findFirst(),
      prisma.skill.findMany({
        orderBy: [{ category: "asc" }, { name: "asc" }],
      }),
      prisma.experience.findMany({
        orderBy: { order: "asc" },
        include: {
          bullets: { orderBy: { order: "asc" }, include: { skills: true } },
        },
      }),
      prisma.project.findMany({
        orderBy: { order: "asc" },
        include: {
          bullets: { orderBy: { order: "asc" }, include: { skills: true } },
        },
      }),
      prisma.education.findMany({ orderBy: { order: "asc" } }),
      prisma.language.findMany({ orderBy: { name: "asc" } }),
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
    languages: languages.map((l) => ({
      name: l.name,
      proficiency: l.proficiency,
    })),
  }
}
