import { prisma } from "@/lib/prisma"

export class ReadinessError extends Error {
  missing: string[]

  constructor(missing: string[]) {
    super(`Not ready: missing ${missing.join(", ")}`)
    this.name = "ReadinessError"
    this.missing = missing
  }
}

const filled = (v: string | null) => !!v?.trim()

export async function profileReadiness(): Promise<{
  ready: boolean
  missing: string[]
}> {
  const [profiles, experiences, variants, searchProfiles] = await Promise.all([
    prisma.profile.count(),
    prisma.experience.findMany({
      select: { _count: { select: { bullets: true } } },
    }),
    prisma.cvVariant.count(),
    prisma.searchProfile.findMany({
      where: { enabled: true },
      select: { workRightsAuthorized: true, workRightsNeedsSponsorship: true },
    }),
  ])

  const missing: string[] = []
  if (profiles === 0) missing.push("Profile")
  if (!experiences.some((e) => e._count.bullets >= 3)) {
    missing.push("A role with at least 3 bullets")
  }
  if (variants === 0) missing.push("A CV variant")
  if (
    !searchProfiles.some(
      (s) =>
        filled(s.workRightsAuthorized) && filled(s.workRightsNeedsSponsorship),
    )
  ) {
    missing.push("A search profile with work-rights answers")
  }
  return { ready: missing.length === 0, missing }
}

export async function assertReady(): Promise<void> {
  const { ready, missing } = await profileReadiness()
  if (!ready) throw new ReadinessError(missing)
}
