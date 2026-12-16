const DAY_MS = 86_400_000

export function ghostSignals(
  job: {
    postedAt: Date | null
    description: string
    location: string | null
    seenCount: number
  },
  now: Date,
): string[] {
  const signals: string[] = []
  if (job.postedAt) {
    const age = now.getTime() - job.postedAt.getTime()
    if (Number.isFinite(age) && age > 45 * DAY_MS) {
      signals.push("Posted over 45 days ago")
    }
  }
  if (job.seenCount >= 3) signals.push("Listed on 3 or more boards")
  if (job.description.trim().length < 300)
    signals.push("Very short description")
  if (!job.location?.trim()) signals.push("No location")
  return signals
}
