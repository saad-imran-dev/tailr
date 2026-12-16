// Error text is shown in the scoring summary, the route response and the script
// output, and a database or network error can carry a file path, a host or a
// URL. Those are replaced before the text is cut, so a path is never half shown.
const HOST_TLDS =
  "com|net|org|io|dev|app|co|ai|cloud|local|internal|lan|it|de|uk|eu|us|info|biz|xyz|me|tv|ly"

const REDACTIONS: [RegExp, string][] = [
  [/\bhttps?:\/\/[^\s`'")]+/gi, "[url]"],
  [/[A-Za-z]:\\[^\s`'")]+/g, "[path]"],
  [
    /(?<![\w:/])(?:\.{0,2}\/)(?:[\w@.~-]+\/)*[\w@.~-]+(?::\d+(?::\d+)?)?/g,
    "[path]",
  ],
  [
    /\b(?:[\w@.~-]+\/)+[\w@.~-]+\.(?:ts|tsx|js|mjs|cjs|json|prisma|node)\b(?::\d+(?::\d+)?)?/g,
    "[path]",
  ],
  [/\bnode_modules\/[^\s`'")]+/g, "[path]"],
  [
    /\b[\w-]+\.(?:ts|tsx|js|mjs|cjs|json|prisma|node)\b(?::\d+(?::\d+)?)?/g,
    "[file]",
  ],
  [/\[[0-9a-f:]*:[0-9a-f:]*\](?::\d+)?/gi, "[host]"],
  [/\b\d{1,3}(?:\.\d{1,3}){3}(?::\d+)?\b/g, "[host]"],
  [/\blocalhost(?::\d+)?\b/gi, "[host]"],
  [
    new RegExp(`\\b(?:[a-z0-9-]+\\.)+(?:${HOST_TLDS})\\b(?::\\d+)?`, "gi"),
    "[host]",
  ],
]

export function safeErrorText(err: unknown, maxChars = 160): string {
  let text =
    err instanceof Error ? err.message : typeof err === "string" ? err : ""
  if (!text) return "unknown error"
  for (const [pattern, replacement] of REDACTIONS) {
    text = text.replace(pattern, replacement)
  }
  return text.replace(/\s+/g, " ").trim().slice(0, maxChars)
}
