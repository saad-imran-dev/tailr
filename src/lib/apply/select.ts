import type { ProfileSnapshot, TailoredCV } from "../types"
import { type VariantLike, cvFromVariant } from "./cv"

export type Requirement = {
  text: string
  must: boolean
  covered: boolean
  bulletId: string | null
}

export type Budget = {
  // "all" prints every bullet of the variant; "relevant" prints the ones the
  // posting touches, and never fewer than MIN_BULLETS_PER_ROLE per role.
  bullets: "all" | "relevant"
  projects: number
  bulletsPerProject: number
  skills: number
}

// A role with little the posting touches still shows what was done in it.
const MIN_BULLETS_PER_ROLE = 2

// Sized for one A4 page with the template's margins and 11pt text.
export const ONE_PAGE: Budget = {
  bullets: "all",
  projects: 2,
  bulletsPerProject: 2,
  skills: 14,
}

// Internships, part-time and student jobs get one page. A profile that is only
// full-time keeps the whole variant, which may run to two pages.
export function budgetFor(jobTypes: string[] | undefined): Budget | null {
  return jobTypes?.some((t) => t !== "full_time") ? ONE_PAGE : null
}

// From the fullest budget to the tightest: the CV is rendered at each in turn
// until it fits on one page. A relevant bullet is never given up for space; when
// even the tightest level runs over, the CV is two clean pages.
export const LEVELS: Budget[] = [
  ONE_PAGE,
  { bullets: "relevant", projects: 2, bulletsPerProject: 2, skills: 12 },
  { bullets: "relevant", projects: 1, bulletsPerProject: 2, skills: 10 },
  { bullets: "relevant", projects: 1, bulletsPerProject: 1, skills: 8 },
  { bullets: "relevant", projects: 1, bulletsPerProject: 1, skills: 5 },
]

export const levelsFor = (jobTypes: string[] | undefined): (Budget | null)[] =>
  budgetFor(jobTypes) ? LEVELS : [null]

const escapeRegex = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")

// A name counts when it stands alone: "C#" and ".NET" match, "SQL" does not
// match inside "sqlite".
function mentions(text: string, name: string): boolean {
  const n = name.trim()
  if (!n) return false
  return new RegExp(
    `(?<![A-Za-z0-9])${escapeRegex(n)}(?![A-Za-z0-9])`,
    "i",
  ).test(text)
}

const weight = (r: Requirement, must: number, nice: number) =>
  r.must ? must : nice

// A bullet scores for the requirement the scorer tied to it, and for each skill
// it carries that a requirement names.
function bulletScore(
  b: { id: string; skills: string[] },
  requirements: Requirement[],
): number {
  let score = 0
  for (const r of requirements) {
    if (r.covered && r.bulletId === b.id) score += weight(r, 3, 1)
    if (b.skills.some((s) => mentions(r.text, s))) score += weight(r, 1, 0.5)
  }
  return score
}

// The items with the highest scores, kept in their original order. A tie goes
// to the earlier item.
function top<T>(items: T[], score: (item: T) => number, n: number): T[] {
  const ranked = items
    .map((item, index) => ({ item, index, s: score(item) }))
    .sort((a, b) => b.s - a.s || a.index - b.index)
    .slice(0, Math.max(0, n))
  return ranked.sort((a, b) => a.index - b.index).map((r) => r.item)
}

// The variant is the pool; the posting picks from it. Nothing is rewritten: the
// result holds only lines already in the variant, and with no budget it is the
// whole variant. Every bullet the posting touches stays.
export function cvForJob(
  variant: VariantLike,
  snapshot: ProfileSnapshot,
  summary: string,
  requirements: Requirement[],
  budget: Budget | null,
): TailoredCV {
  const full = cvFromVariant(variant, snapshot, summary)
  if (!budget) return full

  const pool = new Set(variant.experienceBulletIds)
  const chosen = new Set<string>()
  for (const e of snapshot.experiences) {
    const inPool = e.bullets.filter((b) => pool.has(b.id))
    const relevant = inPool.filter((b) => bulletScore(b, requirements) > 0)
    const keep =
      budget.bullets === "all"
        ? inPool
        : relevant.length >= MIN_BULLETS_PER_ROLE
          ? relevant
          : top(
              inPool,
              (b) => bulletScore(b, requirements),
              MIN_BULLETS_PER_ROLE,
            )
    for (const b of keep) chosen.add(b.id)
  }

  const projectScore = (p: ProfileSnapshot["projects"][number]) => {
    const tech = p.techUsed
      .split(",")
      .concat(p.bullets.flatMap((b) => b.skills))
    let score = 0
    for (const r of requirements) {
      if (tech.some((t) => mentions(r.text, t))) score += weight(r, 2, 1)
    }
    return score
  }
  const inPool = snapshot.projects.filter((p) =>
    variant.projectIds.includes(p.id),
  )
  const projects = top(inPool, projectScore, budget.projects)
  const projectBullets = new Map(
    projects.map((p) => [
      p.name,
      new Set(
        top(
          p.bullets,
          (b) => bulletScore(b, requirements),
          budget.bulletsPerProject,
        ).map((b) => b.text),
      ),
    ]),
  )

  const named = new Set(
    full.selectedSkills
      .filter((s) => requirements.some((r) => mentions(r.text, s.name)))
      .map((s) => s.name),
  )
  const skills = [
    ...full.selectedSkills.filter((s) => named.has(s.name)),
    ...full.selectedSkills.filter((s) => !named.has(s.name)),
  ].slice(0, budget.skills)

  return {
    ...cvFromVariant(
      {
        ...variant,
        experienceBulletIds: [...chosen],
        projectIds: projects.map((p) => p.id),
      },
      snapshot,
      summary,
    ),
    selectedSkills: skills,
    selectedProjects: full.selectedProjects
      .filter((p) => projectBullets.has(p.name))
      .map((p) => ({
        ...p,
        bullets: p.bullets.filter((b) => projectBullets.get(p.name)?.has(b)),
      })),
  }
}
