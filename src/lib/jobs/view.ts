// Pure helpers for the jobs page: no server code, nothing here touches the DOM.
// Everything that reaches the page from a posting is untrusted text; these turn
// it into plain strings and checked links only.

export type ChecklistItem = {
  label: string
  links: { href: string; text: string }[]
}

const FIXES: Record<string, { href: string; text: string }[]> = {
  Profile: [{ href: "/profile", text: "Profile" }],
  "A role with at least 3 bullets": [
    { href: "/candidates", text: "Candidates" },
    { href: "/profile", text: "Profile" },
  ],
  "A CV variant": [{ href: "/cv-variants", text: "CV variants" }],
  "A search profile with work-rights answers": [
    { href: "/search-profiles", text: "Search profiles" },
  ],
}

// What readiness says is missing, each with the page that fixes it.
export function readinessChecklist(missing: string[]): ChecklistItem[] {
  return missing.map((label) => ({ label, links: FIXES[label] ?? [] }))
}

export type RequirementView = {
  text: string
  state: "covered" | "partial" | "missing" | "not_judged"
  evidence: string | null
  core: boolean
  must: boolean
  kind: string
  gaps: string[]
  // "partly covered, 2 of 3" for a requirement that earned part of its credit
  partialLabel: string | null
  // why the matcher left a requirement out (plain text), or null
  note: string | null
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v)

const gapText = (g: unknown): string | null => {
  if (!isRecord(g) || typeof g.language !== "string") return null
  const asked = typeof g.asked === "string" ? ` ${g.asked}` : ""
  const have = typeof g.have === "string" ? g.have : "none"
  return `${g.language}${asked} (you have ${have})`
}

// A credit as the share of parts it comes from: 2/3 is "2 of 3". Credits are
// covered parts over technical parts, so a small denominator fits; anything else
// is shown as a percentage.
function partialLabel(credit: number): string {
  for (let parts = 2; parts <= 12; parts++) {
    const covered = Math.round(credit * parts)
    if (
      covered > 0 &&
      covered < parts &&
      Math.abs(credit * parts - covered) < 0.01
    ) {
      return `partly covered, ${covered} of ${parts}`
    }
  }
  return `partly covered, ${Math.round(credit * 100)}%`
}

const isPartial = (r: Record<string, unknown>) =>
  typeof r.credit === "number" && r.credit > 0 && r.credit < 1

// The stored JobScore.requirements, as the page shows them. A years line with
// no number to read was never judged: it is not a tick and not a cross. A
// requirement that earned part of its credit is shown as partly covered.
export function requirementViews(requirements: unknown): RequirementView[] {
  if (!Array.isArray(requirements)) return []
  return requirements.filter(isRecord).map((r) => ({
    text: String(r.text ?? ""),
    state:
      r.judged === false
        ? "not_judged"
        : isPartial(r)
          ? "partial"
          : r.covered === true
            ? "covered"
            : "missing",
    partialLabel:
      r.judged !== false && isPartial(r)
        ? partialLabel(r.credit as number)
        : null,
    note: typeof r.note === "string" ? r.note : null,
    evidence: typeof r.evidence === "string" ? r.evidence : null,
    core: r.core === true,
    must: r.must !== false,
    kind: typeof r.kind === "string" ? r.kind : "skill",
    gaps: Array.isArray(r.languageGaps)
      ? r.languageGaps.map(gapText).filter((g): g is string => g !== null)
      : [],
  }))
}

const httpUrl = (raw: string | null | undefined): string | null => {
  if (!raw) return null
  try {
    const url = new URL(raw)
    if (url.protocol !== "http:" && url.protocol !== "https:") return null
    if (url.username || url.password) return null
    return url.href
  } catch {
    return null
  }
}

// The link the page may open: the apply url, else the posting url, and only if
// it is a plain http or https address. Postings are untrusted, so a
// "javascript:" or "data:" address never becomes a link.
export function safePostingUrl(
  applyUrl: string | null | undefined,
  url: string | null | undefined,
): string | null {
  return httpUrl(applyUrl) ?? httpUrl(url)
}

// The spec's thresholds: 4.0 to show in full, 3.0 to apply.
export function scoreTone(score: number | null): "high" | "mid" | "low" {
  if (score === null || !Number.isFinite(score)) return "low"
  if (score >= 4) return "high"
  if (score >= 3) return "mid"
  return "low"
}

const count = (v: unknown): number | null =>
  typeof v === "number" && Number.isFinite(v) ? v : null

// A finished run, in counts only: never an error line, a title or a company.
export function formatRunSummary(
  kind: "discover" | "score",
  summary: unknown,
): string[] {
  if (!isRecord(summary)) return []
  if (kind === "discover") {
    if (!Array.isArray(summary.profiles)) return []
    return summary.profiles.filter(isRecord).map((p) => {
      const filtered = isRecord(p.filteredOut)
        ? Object.values(p.filteredOut).reduce<number>(
            (sum, n) => sum + (count(n) ?? 0),
            0,
          )
        : 0
      const errors = Array.isArray(p.errors) ? p.errors.length : 0
      return `${String(p.name ?? "")}: fetched ${count(p.fetched) ?? 0}, new ${count(p.created) ?? 0}, duplicates ${count(p.duplicates) ?? 0}, re-qualified ${count(p.requalified) ?? 0}, filtered out ${filtered}, errors ${errors}`
    })
  }
  const scored = count(summary.scored)
  if (scored === null) return []
  const lines = [
    `Scored ${scored} (shortlisted ${count(summary.shortlisted) ?? 0})`,
    `Closed ${count(summary.closed) ?? 0}`,
  ]
  const short = count(summary.shortDescriptions)
  if (short !== null) lines.push(`Short descriptions ${short}`)
  const noCore = count(summary.noCoreItems)
  if (noCore !== null) lines.push(`Scored with no core item ${noCore}`)
  const partial = count(summary.partialRequirements)
  if (partial !== null) lines.push(`Partly covered requirements ${partial}`)
  const unjudged = count(summary.unjudgedRequirements)
  if (unjudged !== null) lines.push(`Requirements not judged ${unjudged}`)
  const above4 = count(summary.shortlistedAbove4)
  if (above4 !== null) lines.push(`Shortlisted at 4.0 or more ${above4}`)
  lines.push(
    `Errors ${Array.isArray(summary.errors) ? summary.errors.length : 0}`,
  )
  return lines
}

export type RunStatus =
  | { kind: "running" }
  | { kind: "failed"; finishedAt: string | null }
  | { kind: "summary"; finishedAt: string | null; lines: string[] }
  | { kind: "none" }

// What the page says about one kind of run. A failed run says so and never shows
// counts (they would be an older run's); no error text is ever part of it.
export function runStatus(
  kind: "discover" | "score",
  state: {
    running: boolean
    lastSummary: unknown
    lastFinishedAt: string | null
    lastFailed?: boolean
  },
): RunStatus {
  if (state.running) return { kind: "running" }
  if (state.lastFailed) {
    return { kind: "failed", finishedAt: state.lastFinishedAt }
  }
  const lines = formatRunSummary(kind, state.lastSummary)
  if (lines.length === 0) return { kind: "none" }
  return { kind: "summary", finishedAt: state.lastFinishedAt, lines }
}

const DISMISS_FAILED = "Could not dismiss the job. It was kept."

// The plain message for a dismiss that did not work (null: it worked). `status`
// is null when no answer came at all. The server's own short message is used
// when it sent one.
export function dismissMessage(
  status: number | null,
  body: unknown,
): string | null {
  if (status === null) {
    return "Could not dismiss: no answer from the server. The job was kept."
  }
  if (status >= 200 && status < 300) return null
  const error = isRecord(body) ? body.error : undefined
  return typeof error === "string" && error.length > 0 && error.length <= 200
    ? error
    : DISMISS_FAILED
}
