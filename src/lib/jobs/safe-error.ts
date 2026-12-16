// Error text is shown in the scoring summary, the route response and the script
// output, and a database or network error can carry a file path, a host or a
// URL. Those are replaced before the text is cut, so a path is never half shown.
// Hostnames are recognised by a list of common endings (so that code names such
// as prisma.jobPosting.updateMany are left alone) and, whatever the ending, when
// they look like host:port or an IPv4 address; a rarer ending without a port
// (db.example.nl) is not caught, and an unrelated dotted name ending in .it or
// .io is replaced.
const HOST_TLDS =
  "com|net|org|io|dev|app|co|ai|cloud|local|internal|lan|it|de|uk|eu|us|info|biz|xyz|me|tv|ly"

const REDACTIONS: [RegExp, string][] = [
  // Any scheme://... token, credentials included (postgresql://u:p@h/db, redis://,
  // amqp://, file://, mongodb+srv://, http(s)://).
  [/\b[a-z][a-z0-9+.-]*:\/\/[^\s`'")]+/gi, "[url]"],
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
  // host:port with any ending, or none ("db:5432"); a digit-only start is a time.
  [/\b[a-z][\w-]*(?:\.[\w-]+)*:\d{2,5}\b/gi, "[host]"],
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

// Every "errors" list of text lines inside a run summary (discovery keeps one for
// each profile), redacted, so the lines can be stored and served to the browser.
export function redactErrorLines<T>(value: T, maxChars = 300): T {
  if (Array.isArray(value)) {
    return value.map((item) => redactErrorLines(item, maxChars)) as T
  }
  if (typeof value === "object" && value !== null) {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [
        key,
        key === "errors" && Array.isArray(item)
          ? item.map((line) =>
              typeof line === "string" ? safeErrorText(line, maxChars) : line,
            )
          : redactErrorLines(item, maxChars),
      ]),
    ) as T
  }
  return value
}
