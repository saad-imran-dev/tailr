import type { IngestConfig } from "./ingest-config"

const REDACTED = "[redacted]"
const CLIENT_PLACEHOLDER = "an insurance carrier client"

// Order matters: whole PEM blocks and known token shapes go before the generic
// key/value rule so the generic rule never sees half-redacted secrets.
const SECRET_PATTERNS: RegExp[] = [
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g,
  /AKIA[0-9A-Z]{16}/g,
  /gh[pousr]_[A-Za-z0-9]+/g,
  /github_pat_[A-Za-z0-9_]+/g,
  /\bBearer\s+[A-Za-z0-9\-._~+/]{8,}=*/gi,
  /(?:api[_-]?key|secret|token|password)["']?\s*[:=]\s*(?:"[^"]*"|'[^']*'|\S+)/gi,
]

const escapeRegex = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")

function blockedNamesPattern(names: string[]): RegExp | null {
  const parts = names
    .map((n) => n.trim())
    .filter(Boolean)
    .sort((a, b) => b.length - a.length)
    .map((n) => n.split(/\s+/).map(escapeRegex).join("\\s+"))
  if (parts.length === 0) return null
  return new RegExp(
    `(?<![\\p{L}\\p{N}_])(?:${parts.join("|")})(?![\\p{L}\\p{N}_])`,
    "giu",
  )
}

export function sanitizeText(
  text: string,
  cfg: Pick<IngestConfig, "blockedClientNames">,
): { text: string; redacted: boolean } {
  let redacted = false
  let out = text

  for (const pattern of SECRET_PATTERNS) {
    out = out.replace(pattern, (match) => {
      // A value that an earlier pattern already redacted is not a new finding.
      if (/[:=]\s*\[redacted\]$/i.test(match)) return match
      redacted = true
      return REDACTED
    })
  }

  const names = blockedNamesPattern(cfg.blockedClientNames)
  if (names) {
    out = out.replace(names, () => {
      redacted = true
      return CLIENT_PLACEHOLDER
    })
  }

  return { text: out, redacted }
}
