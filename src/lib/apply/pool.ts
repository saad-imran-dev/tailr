import type { ProfileSnapshot } from "../types"
import type { VariantLike } from "./cv"

// A bullet joins the generated pool when it carries at least this many of the
// variant's listed skills.
const MIN_SHARED_SKILLS = 3

// Most candidates a role gets, so a long role does not swamp the ranking.
const MAX_POOL_PER_ROLE = 25

export type GeneratedPool = {
  poolBulletIds: string[]
  bulletQuotas: Record<string, number>
}

// The variant's default selection plus the bullets that fit its theme, which is
// its skill list. Only roles the variant already shows get candidates: a role it
// left out stays out. The quotas start at the size of the default selection, so
// a CV keeps its size. Nothing here reads the posting or calls a model.
export function generatePool(
  variant: Pick<VariantLike, "skillOrder" | "experienceBulletIds">,
  snapshot: ProfileSnapshot,
): GeneratedPool {
  const own = new Set(variant.experienceBulletIds)
  const theme = new Set(variant.skillOrder.map((s) => s.toLowerCase()))
  const poolBulletIds: string[] = []
  const bulletQuotas: Record<string, number> = {}

  for (const e of snapshot.experiences) {
    const defaults = e.bullets.filter((b) => own.has(b.id))
    if (defaults.length === 0) continue
    const extras = e.bullets
      .map((b, index) => ({
        b,
        index,
        shared: new Set(
          b.skills.map((s) => s.toLowerCase()).filter((s) => theme.has(s)),
        ).size,
      }))
      .filter((x) => !own.has(x.b.id) && x.shared >= MIN_SHARED_SKILLS)
      .sort((a, b) => b.shared - a.shared || a.index - b.index)
      .slice(0, Math.max(0, MAX_POOL_PER_ROLE - defaults.length))
    const keep = new Set(
      [...defaults, ...extras.map((x) => x.b)].map((b) => b.id),
    )
    poolBulletIds.push(
      ...e.bullets.filter((b) => keep.has(b.id)).map((b) => b.id),
    )
    bulletQuotas[e.id] = defaults.length
  }
  return { poolBulletIds, bulletQuotas }
}
