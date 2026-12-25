import type { ProfileSnapshot, TailoredCV } from "../types"
import { type VariantLike, cvFromVariant } from "./cv"

export type Requirement = {
  text: string
  must: boolean
  covered: boolean
  bulletId: string | null
}

// A one-page profile steps down through these levels until the CV fits. Each
// level cuts `bulletsCut` bullets from every role's quota (never below
// MIN_BULLETS_PER_ROLE, or the quota itself when that is smaller) and caps the
// skills. Projects are never touched: a variant shows its listed projects as
// they are.
export type Budget = {
  bulletsCut: number
  skills: number
}

// A role with little the posting touches still shows what was done in it.
const MIN_BULLETS_PER_ROLE = 2

// Skills shown when the variant sets no quota.
export const DEFAULT_SKILL_QUOTA = 14

// At most this many bullets from outside the pool are brought in for a job: the
// ones the scorer cited most, from a role the variant shows.
const MAX_CITED_EXTRA = 3

// Sized for one A4 page with the template's margins and 11pt text.
export const ONE_PAGE: Budget = { bulletsCut: 0, skills: DEFAULT_SKILL_QUOTA }

// Internships, part-time and student jobs get one page. A profile that is only
// full-time keeps the quotas as set, which may run to two pages.
export function budgetFor(jobTypes: string[] | undefined): Budget | null {
  return jobTypes?.some((t) => t !== "full_time") ? ONE_PAGE : null
}

// From the fullest budget to the tightest: the CV is rendered at each in turn
// until it fits on one page. When even the tightest level runs over, the CV is
// two clean pages.
export const LEVELS: Budget[] = [
  ONE_PAGE,
  { bulletsCut: 1, skills: 12 },
  { bulletsCut: 2, skills: 10 },
  { bulletsCut: 3, skills: 8 },
  { bulletsCut: 4, skills: 5 },
]

export const levelsFor = (jobTypes: string[] | undefined): (Budget | null)[] =>
  budgetFor(jobTypes) ? LEVELS : [null]

const escapeRegex = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")

// A name counts when it stands alone: "C#" and ".NET" match, "SQL" does not
// match inside "sqlite".
export function mentions(text: string, name: string): boolean {
  const n = name.trim()
  if (!n) return false
  return new RegExp(
    `(?<![A-Za-z0-9])${escapeRegex(n)}(?![A-Za-z0-9])`,
    "i",
  ).test(text)
}

const weight = (r: Requirement, must: number, nice: number) =>
  r.must ? must : nice

// Words that say nothing about a role. A requirement and a bullet that share
// only these are not related.
const STOP_WORDS = new Set(
  `the and for with that this from have has are was were our you your will can
  able also not but all any more than into over such per via etc using use used
  within across their they them its work working team teams must should plus
  preferred required requirements skills experience knowledge strong good years
  year including include based related ability understanding`.split(/\s+/),
)

const wordsOf = (text: string) =>
  new Set(
    (text.toLowerCase().match(/[a-z0-9]{3,}/g) ?? []).filter(
      (w) => !STOP_WORDS.has(w),
    ),
  )

// How much the posting needs a bullet. The scorer's citation counts most (3 for
// a must-have, 1 otherwise), then a skill the bullet carries that a requirement
// names (1, 0.5), then the share of a requirement's words the bullet uses.
function rankerFor(requirements: Requirement[]) {
  const words = requirements.map((r) => wordsOf(r.text))
  return (b: { id: string; text: string; skills: string[] }): number => {
    const own = wordsOf(b.text)
    return requirements.reduce((sum, r, i) => {
      const shared = [...words[i]].filter((w) => own.has(w)).length
      const share = words[i].size ? shared / words[i].size : 0
      return (
        sum +
        (r.covered && r.bulletId === b.id ? weight(r, 3, 1) : 0) +
        (b.skills.some((s) => mentions(r.text, s)) ? weight(r, 1, 0.5) : 0) +
        0.5 * share * weight(r, 1, 0.5)
      )
    }, 0)
  }
}

function quotasOf(json: unknown): Record<string, number> {
  if (!json || typeof json !== "object" || Array.isArray(json)) return {}
  return Object.fromEntries(
    Object.entries(json).filter(
      (e): e is [string, number] => Number.isInteger(e[1]) && e[1] >= 0,
    ),
  )
}

// The variant is a recipe: its pool says which bullets may be shown and its
// quotas say how many. The posting decides which of the pool, by rank.
// Nothing is rewritten: every line is a stored line.
//
//  - Bullets: each role shows the top `quota` of its pool by rank, most needed
//    first. A tie goes to a default-selected bullet, then to the stored order,
//    so a posting that touches nothing shows the owner's defaults. Up to
//    MAX_CITED_EXTRA bullets the scorer cited from outside the pool may join it.
//  - Skills: the whole profile, the ones the posting names first, then the
//    variant's order; the top `skillQuota` are shown.
//  - Projects: the variant's listed projects, as they are.
//  - A posting with no requirements gives nothing to rank by, so the default
//    selection is shown (capped by the quotas).
export function cvForJob(
  variant: VariantLike,
  snapshot: ProfileSnapshot,
  summary: string,
  requirements: Requirement[],
  budget: Budget | null,
): TailoredCV {
  const informed = requirements.length > 0
  const rank = rankerFor(requirements)
  const quotas = quotasOf(variant.bulletQuotas)
  const defaults = new Set(variant.experienceBulletIds)
  const pool = new Set([...defaults, ...(variant.poolBulletIds ?? [])])

  // A role is shown when its quota is above 0; with no quota set, as many as
  // its default selection has.
  const shown = snapshot.experiences.map((e) => {
    const quota =
      quotas[e.id] ?? e.bullets.filter((b) => defaults.has(b.id)).length
    const cut = budget?.bulletsCut ?? 0
    return {
      e,
      count:
        quota > 0
          ? Math.max(Math.min(quota, MIN_BULLETS_PER_ROLE), quota - cut)
          : 0,
    }
  })

  const cited = new Map<string, number>()
  for (const r of requirements) {
    if (r.covered && r.bulletId) {
      cited.set(r.bulletId, (cited.get(r.bulletId) ?? 0) + weight(r, 3, 1))
    }
  }
  const outside = shown
    .filter((s) => s.count > 0)
    .flatMap((s) => s.e.bullets)
    .filter((b) => !pool.has(b.id) && cited.has(b.id))
    .map((b, index) => ({ id: b.id, cites: cited.get(b.id) ?? 0, index }))
    .sort((a, b) => b.cites - a.cites || a.index - b.index)
    .slice(0, MAX_CITED_EXTRA)
  const candidates = new Set([...pool, ...outside.map((o) => o.id)])

  const selectedExperiences = shown.flatMap(({ e, count }) => {
    const mine = e.bullets
      .map((b, index) => ({ b, index }))
      .filter((x) => candidates.has(x.b.id))
    const picked = informed
      ? mine
          .map((x) => ({ ...x, score: rank(x.b), own: defaults.has(x.b.id) }))
          .sort(
            (a, b) =>
              b.score - a.score ||
              Number(b.own) - Number(a.own) ||
              a.index - b.index,
          )
      : mine.filter((x) => defaults.has(x.b.id))
    const bullets = picked.slice(0, count).map((x) => x.b.text)
    return bullets.length === 0
      ? []
      : [
          {
            company: e.company,
            role: e.role,
            location: e.location,
            startDate: e.startDate,
            endDate: e.endDate,
            bullets,
          },
        ]
  })

  // Skills: named by the posting first (a must-have before a nice-to-have),
  // then the variant's order, then the rest of the profile.
  const byName = new Map(snapshot.skills.map((s) => [s.name, s]))
  const listed = variant.skillOrder.flatMap((n) => byName.get(n) ?? [])
  const ordered = [
    ...listed,
    ...snapshot.skills.filter((s) => !listed.includes(s)),
  ]
  const named = (name: string) =>
    requirements.reduce(
      (best, r) =>
        mentions(r.text, name) ? Math.max(best, weight(r, 2, 1)) : best,
      0,
    )
  const seen = new Set<string>()
  const selectedSkills = ordered
    .map((s, index) => ({ s, index, named: named(s.name) }))
    .sort((a, b) => b.named - a.named || a.index - b.index)
    .flatMap(({ s }) => {
      const key = s.name.toLowerCase()
      if (seen.has(key)) return []
      seen.add(key)
      return [{ name: s.name, category: s.category }]
    })
    .slice(
      0,
      Math.min(
        variant.skillQuota ?? DEFAULT_SKILL_QUOTA,
        budget?.skills ?? Number.POSITIVE_INFINITY,
      ),
    )

  return {
    ...cvFromVariant(variant, snapshot, summary),
    selectedExperiences,
    selectedSkills,
  }
}
