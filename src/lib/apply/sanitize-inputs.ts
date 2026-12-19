import type { IngestConfig } from "../ingest-config"
import { CLIENT_PLACEHOLDER, REDACTED, sanitizeText } from "../sanitize"
import type { ProfileSnapshot } from "../types"

type Cfg = Pick<IngestConfig, "blockedClientNames">

// The packet writers quote the candidate's own words (bullets, typed metrics,
// the variant summary) to the model. They go through the same sanitizer and the
// same blocklist as the candidate drafting: client names and secrets become the
// sanitizer's placeholders before anything is sent. The grounding check then
// works against this sanitized copy too, so what the model saw is what it is
// checked against.
const isIdKey = (key: string) => key === "id" || /Ids?$/.test(key)

function clean<T>(value: T, cfg: Cfg, key = ""): T {
  if (typeof value === "string") {
    return (isIdKey(key) ? value : sanitizeText(value, cfg).text) as T
  }
  if (Array.isArray(value)) return value.map((v) => clean(v, cfg, key)) as T
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value).map(([k, v]) => [k, clean(v, cfg, k)]),
    ) as T
  }
  return value
}

export const sanitizeSnapshot = (
  snapshot: ProfileSnapshot,
  cfg: Cfg,
): ProfileSnapshot => clean(snapshot, cfg)

export const sanitizeLine = (text: string, cfg: Cfg): string =>
  sanitizeText(text, cfg).text

// A sanitizer placeholder in a generated text means the model copied it: the
// text would say "[redacted]" or "an insurance carrier client" to an employer.
export const hasPlaceholder = (text: string): boolean => {
  const lower = text.toLowerCase()
  return (
    lower.includes(REDACTED) || lower.includes(CLIENT_PLACEHOLDER.toLowerCase())
  )
}
