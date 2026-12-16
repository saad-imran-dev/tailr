import { prisma } from "@/lib/prisma"
import type { ParsedLinkedIn } from "./parse"

export type Counts = { created: number; skipped: number }
export type ImportSummary = Record<
  "experiences" | "education" | "skills" | "certifications" | "languages",
  Counts
>

const norm = (s: string | null | undefined) => (s ?? "").trim().toLowerCase()
// LinkedIn dates are month-precise, so "Jan 2022" must meet a hand-entered 2022-01-15.
const month = (d: Date) => d.toISOString().slice(0, 7)

const isDuplicateKeyError = (err: unknown) =>
  (err as { code?: string } | null)?.code === "P2002"

// Each non-empty line is a bullet, minus a leading "•", "- " or "* " marker
// (a bare "-5%" keeps its minus).
function bulletLines(description: string | null): string[] {
  return (description ?? "")
    .split(/\r?\n/)
    .map((line) => line.replace(/^\s*(?:•\s*|[-*]\s+)/, "").trim())
    .filter(Boolean)
}

// Natural-key matching against what is already stored, extended as rows are
// added so a repeat inside one file is skipped too. Existing rows are never
// edited, so a second run creates nothing.
export async function importLinkedIn(
  parsed: ParsedLinkedIn,
): Promise<ImportSummary> {
  const summary: ImportSummary = {
    experiences: { created: 0, skipped: 0 },
    education: { created: 0, skipped: 0 },
    skills: { created: 0, skipped: 0 },
    certifications: { created: 0, skipped: 0 },
    languages: { created: 0, skipped: 0 },
  }

  const [experiences, education, skills, certifications, languages] =
    await Promise.all([
      prisma.experience.findMany({
        select: { company: true, role: true, startDate: true },
      }),
      prisma.education.findMany({
        select: { institution: true, degree: true },
      }),
      prisma.skill.findMany({ select: { name: true } }),
      prisma.certification.findMany({ select: { name: true, issuer: true } }),
      prisma.language.findMany({ select: { name: true } }),
    ])

  const experienceKey = (company: string, role: string, start: Date) =>
    `${norm(company)}|${norm(role)}|${month(start)}`
  const seenExperiences = new Set(
    experiences.map((e) => experienceKey(e.company, e.role, e.startDate)),
  )
  for (const [index, p] of parsed.positions.entries()) {
    const key = experienceKey(p.company, p.role, p.startDate)
    if (seenExperiences.has(key)) {
      summary.experiences.skipped++
      continue
    }
    seenExperiences.add(key)
    await prisma.experience.create({
      data: {
        company: p.company,
        role: p.role,
        location: p.location,
        startDate: p.startDate,
        endDate: p.endDate,
        order: index,
        bullets: {
          create: bulletLines(p.description).map((text, order) => ({
            text,
            order,
          })),
        },
      },
    })
    summary.experiences.created++
  }

  const seenEducation = new Set(
    education.map((e) => `${norm(e.institution)}|${norm(e.degree)}`),
  )
  for (const [index, e] of parsed.education.entries()) {
    const key = `${norm(e.institution)}|${norm(e.degree)}`
    // Education.startDate is required, so a row without one cannot be stored.
    if (!e.startDate || seenEducation.has(key)) {
      summary.education.skipped++
      continue
    }
    seenEducation.add(key)
    await prisma.education.create({
      data: {
        institution: e.institution,
        degree: e.degree,
        startDate: e.startDate,
        endDate: e.endDate,
        order: index,
      },
    })
    summary.education.created++
  }

  const seenSkills = new Set(skills.map((s) => norm(s.name)))
  for (const name of parsed.skills) {
    if (seenSkills.has(norm(name))) {
      summary.skills.skipped++
      continue
    }
    seenSkills.add(norm(name))
    try {
      await prisma.skill.create({
        data: { name, category: "Other", proficiency: 2, yearsExperience: 0 },
      })
      summary.skills.created++
    } catch (err) {
      // Created by a concurrent import between the read and the write.
      if (!isDuplicateKeyError(err)) throw err
      summary.skills.skipped++
    }
  }

  const seenCertifications = new Set(
    certifications.map((c) => `${norm(c.name)}|${norm(c.issuer)}`),
  )
  for (const c of parsed.certifications) {
    const key = `${norm(c.name)}|${norm(c.issuer)}`
    if (seenCertifications.has(key)) {
      summary.certifications.skipped++
      continue
    }
    seenCertifications.add(key)
    await prisma.certification.create({
      data: { name: c.name, issuer: c.issuer, date: c.date, url: c.url },
    })
    summary.certifications.created++
  }

  const seenLanguages = new Set(languages.map((l) => norm(l.name)))
  for (const l of parsed.languages) {
    if (seenLanguages.has(norm(l.name))) {
      summary.languages.skipped++
      continue
    }
    seenLanguages.add(norm(l.name))
    try {
      await prisma.language.create({
        data: { name: l.name, proficiency: l.proficiency },
      })
      summary.languages.created++
    } catch (err) {
      if (!isDuplicateKeyError(err)) throw err
      summary.languages.skipped++
    }
  }

  // Only fill what is empty; a Profile is never created here (it needs a name
  // and email LinkedIn's export does not give us).
  const profile = await prisma.profile.findFirst()
  if (profile) {
    const data: { summary?: string; location?: string } = {}
    if (parsed.summary?.trim() && !profile.summary?.trim())
      data.summary = parsed.summary
    if (parsed.location?.trim() && !profile.location?.trim())
      data.location = parsed.location
    if (Object.keys(data).length > 0) {
      await prisma.profile.update({ where: { id: profile.id }, data })
    }
  }

  return summary
}
