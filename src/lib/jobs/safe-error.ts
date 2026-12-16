// Error text is shown in the scoring summary, the route response and the script
// output, and a database or network error can carry a file path, a host, a URL or
// a secret. Those are replaced before the text is cut, so a path is never half
// shown. The input is cut to MAX_INPUT_CHARS first, because some of the patterns
// are quadratic on long unbroken text (a megabyte of dots took minutes) and a
// message longer than that is not an error message.
// Hostnames are recognised by a list of common endings (so that code names such
// as prisma.jobPosting.updateMany are left alone) and, whatever the ending, when
// they look like host:port or an IPv4 address; a rarer ending without a port
// (db.example.nl) is not caught, and an unrelated dotted name ending in .it or
// .io is replaced.
const MAX_INPUT_CHARS = 2000
const TRUNCATED = "[truncated]"

const HOST_TLDS =
  "com|net|org|io|dev|app|co|ai|cloud|local|internal|lan|it|de|uk|eu|us|info|biz|xyz|me|tv|ly"

// A name that is a secret key: it ENDS at token, secret, password, passwd or
// authorization, or is joined with "key" (api_key, access_key, x-api-key, apiKey).
// So max_tokens, "prompt tokens", "Unknown keyword" and a bare "primary key" are
// ordinary words and stay readable.
const isSecretKey = (name: string) =>
  /(?:token|secret|passw(?:or)?d|authorization)$/i.test(name) ||
  /[_.-]key$/i.test(name) ||
  /[a-z0-9]Key$/.test(name) ||
  /^(?:api|access|auth|secret|private)key$/i.test(name)

// "name: value" or "name=value", with the name of a secret. The value is a quoted
// string (an unterminated quote runs to the end of the text), "Bearer x", or a
// run up to a space, comma, semicolon or ampersand. Found with a scan, not one
// pattern, so a pair inside the value of another pair is still found.
const KEY_AT = /(?<![\w.-])([\w.-]+)(["']?\s*[:=]\s*)/g
const VALUE_AT =
  /"[^"]*"|'[^']*'|(?:Bearer|Basic)\s+[^\s,;&"']+|"[\s\S]*|'[\s\S]*|[^\s,;&"']+/y
function redactSecretPairs(text: string): string {
  KEY_AT.lastIndex = 0
  let out = ""
  let last = 0
  for (let m = KEY_AT.exec(text); m; m = KEY_AT.exec(text)) {
    if (!isSecretKey(m[1])) continue
    const start = m.index + m[0].length
    VALUE_AT.lastIndex = start
    const value = VALUE_AT.exec(text)
    if (!value) continue
    out += `${text.slice(last, m.index)}${m[1]}${m[2]}[secret]`
    last = start + value[0].length
    KEY_AT.lastIndex = last
  }
  return out + text.slice(last)
}

// A label that is followed by a code, not a port: "status:503" stays readable.
const CODE_LABELS = new Set(
  `status statuscode status_code code error err errno errorcode error_code http exit line col
  column retry retries attempt attempts count total size limit timeout pid step page id`.split(
    /\s+/,
  ),
)

type Rule =
  | [RegExp, string | ((m: string, ...g: string[]) => string)]
  | ((text: string) => string)

const REDACTIONS: Rule[] = [
  // Any scheme://... token, credentials included (postgresql://u:p@h/db, redis://,
  // amqp://, file://, mongodb+srv://, http(s)://).
  [/\b[a-z][a-z0-9+.-]*:\/\/[^\s`'")]+/gi, "[url]"],
  // A cookie header carries a session: everything to the end of its line.
  [/\b((?:Set-)?Cookie\s*:\s*)[^\r\n]+/gi, "$1[secret]"],
  // key=value or key: value with a secret key; "Authorization: Bearer x" whole.
  redactSecretPairs,
  [/\bBearer\s+[\w.~+/=-]+/gi, "Bearer [secret]"],
  // UNC (two backslashes, host, share, folders, file) and drive paths; a space may sit inside a
  // folder name, never in the last part, so the words after a path stay.
  [
    /\\\\[\w$.-]+\\(?:[^\\/:*?"<>|\r\n\s](?:[^\\/:*?"<>|\r\n]*[^\\/:*?"<>|\r\n\s])?\\)*[^\s\\/:*?"<>|`'")]*/g,
    "[path]",
  ],
  [
    /[A-Za-z]:\\(?:[^\\/:*?"<>|\r\n\s](?:[^\\/:*?"<>|\r\n]*[^\\/:*?"<>|\r\n\s])?\\)*[^\s\\/:*?"<>|`'")]+/g,
    "[path]",
  ],
  // Unix paths, with the same rule for spaces; ":12:3" after a file goes with it.
  [
    /(?<![\w:/])(?:\.{0,2}\/)(?:[^/\s:*?"<>|`'](?:[^/\r\n:*?"<>|`']*[^/\s:*?"<>|`'])?\/)*[^\s/:*?"<>|`'")]+(?::\d+(?::\d+)?)?/g,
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
  // IPv6 as Node prints it, without brackets (::1:5432): eight groups, or "::"
  // somewhere; times (12:30:45) have neither.
  [
    /(?<![\w:.])(?:[0-9a-f]{1,4}(?::[0-9a-f]{1,4}){7}|(?:[0-9a-f]{1,4}(?::[0-9a-f]{1,4}){0,6})?::(?:[0-9a-f]{1,4}(?::[0-9a-f]{1,4}){0,6})?)(?![\w:])/gi,
    "[host]",
  ],
  [/\b\d{1,3}(?:\.\d{1,3}){3}(?::\d+)?\b/g, "[host]"],
  [/\blocalhost(?::\d+)?\b/gi, "[host]"],
  // host:port with any ending, or none ("db:5432"); a digit-only start is a time,
  // and a label such as status or code is followed by a code, not a port.
  [
    /\b([a-z][\w-]*(?:\.[\w-]+)*):\d{2,5}\b/gi,
    (match: string, label: string) =>
      CODE_LABELS.has(label.toLowerCase()) ? match : "[host]",
  ],
  [
    new RegExp(`\\b(?:[a-z0-9-]+\\.)+(?:${HOST_TLDS})\\b(?::\\d+)?`, "gi"),
    "[host]",
  ],
]

export function safeErrorText(err: unknown, maxChars = 160): string {
  const full =
    err instanceof Error ? err.message : typeof err === "string" ? err : ""
  if (!full) return "unknown error"
  let text = full
  const truncated = full.length > MAX_INPUT_CHARS
  if (truncated) {
    text = full.slice(0, MAX_INPUT_CHARS)
    // Drop the word the cut went through: half a host or path would not match.
    const lastBreak = text.search(/\s\S*$/)
    if (lastBreak > 0) text = text.slice(0, lastBreak)
  }
  for (const rule of REDACTIONS) {
    text =
      typeof rule === "function"
        ? rule(text)
        : text.replace(rule[0], rule[1] as string)
  }
  text = text.replace(/\s+/g, " ").trim()
  if (!truncated) return text.slice(0, maxChars)
  return `${text.slice(0, Math.max(0, maxChars - TRUNCATED.length - 1)).trimEnd()} ${TRUNCATED}`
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
