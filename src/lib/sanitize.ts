import type { IngestConfig } from "./ingest-config"

// This is the privacy barrier between employer data and an external model: a
// miss is a leak, so every rule below errs towards redacting too much.
//
// Blocked client names (case-, accent-, width- and zero-width-insensitive):
//   - A name is split into its letter/digit parts, which may be joined by up to
//     8 non-alphanumeric characters (or none): "Acme Corp" also matches
//     "acme-corp", "ACME_CORP", "acme.corp" and "AcmeCorp".
//   - THRESHOLD rule. A name whose parts total 5 or more characters matches as
//     a SUBSTRING, and the whole surrounding word is redacted ("AcmeCorporation",
//     "MyAcmeCorpService"). A shorter name ("Acme", "AT&T", "Corp") only matches
//     as a word: it may be followed by a separator, a digit, a plural "s" or a
//     camelCase / UPPER_SNAKE continuation, and may be preceded by a separator or
//     a camelCase start, but not sit inside a lowercase word.
//   - OPT-IN SUBSTRING MARKER. A blocked name written with a trailing "*"
//     ("Acme*") matches as a SUBSTRING whatever its length, and the whole word
//     around it is redacted: "acmeportal", "feature/acmesync", "api.acmeins.com"
//     and "MYACME_SERVICE" all go. Use it for a short client name that shows up
//     glued into repo, branch and domain names; the cost is that it also redacts
//     inside ordinary words ("Kin*" hits "making"), so use it only where needed.
//   - False-positive trade-off: with "Acme" and "Corp" blocked, "acne",
//     "academy" and "corporate" are left alone, while "Acme", "acme_x",
//     "AcmeIntegration", "Corp." and "corp-dev" are redacted. A short name that is
//     lowercase and glued to other lowercase letters ("acmeist") is not caught
//     unless it is written with the "*" marker.
//     A long common-word name (say "Chase") is a substring match and also
//     redacts "purchase": list such names knowing that.
// The placeholder and "[redacted]" are never matched again, so a second pass
// over already sanitised text changes nothing.

export const REDACTED = "[redacted]"
export const CLIENT_PLACEHOLDER = "an insurance carrier client"
const SUBSTRING_THRESHOLD = 5
const MAX_JOINER = 8

const escapeRegex = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")

// ---------------------------------------------------------------- secrets

// ASCII is checked by code, so scanning a megabyte of text stays cheap.
const isLetter = (c: string | undefined) => {
  if (c === undefined) return false
  const code = c.charCodeAt(0)
  if (code < 128)
    return (code >= 65 && code <= 90) || (code >= 97 && code <= 122)
  return /\p{L}/u.test(c)
}
const isDigit = (c: string | undefined) => {
  if (c === undefined) return false
  const code = c.charCodeAt(0)
  if (code < 128) return code >= 48 && code <= 57
  return /\p{N}/u.test(c)
}
const isAlnum = (c: string | undefined) => isLetter(c) || isDigit(c)
const isUpper = (c: string) => c !== c.toLowerCase()
const isLower = (c: string) => c !== c.toUpperCase()

type Rule = { re: RegExp; replace?: (match: string) => string }

// Order matters: whole PEM blocks and known token shapes go before the generic
// key/value rule so the generic rule never sees half-redacted secrets. Each
// pattern starts with a literal, so none of them rescans the text from every
// position (no quadratic backtracking on long inputs).
const URL_CREDENTIALS = /:\/\/[^\s]{0,300}@/g
const USER_PASSWORD = /[^\s/@:]*:(?!\d+\/)/y

// A matched run can hold several URLs ("...?url=https://admin:pw@db",
// "[x](https://a.example)postgres://admin:pw@db"). The first "://" may be a
// plain link, so try each one in turn: from the first that reads as
// user:password, everything up to the last "@" is replaced. A "://" whose
// text reads as host:port/path is skipped, and the run is left alone if none does.
function replaceUrlCredentials(match: string): string {
  for (
    let at = 0;
    at !== -1 && at < match.length - 1;
    at = match.indexOf("://", at + 3)
  ) {
    USER_PASSWORD.lastIndex = at + 3
    if (USER_PASSWORD.test(match)) {
      return `${match.slice(0, at)}://${REDACTED}@`
    }
  }
  return match
}

const RULES: Rule[] = [
  {
    re: /-----BEGIN [A-Z ]*PRIVATE KEY(?: BLOCK)?-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY(?: BLOCK)?-----|$)/g,
  },
  // scheme://user:password@host: only the credentials are replaced. The password
  // may itself contain "/" or "@", so everything up to the LAST "@" of the run is
  // taken (bounded, so a long run without "@" stays cheap) and then checked: it
  // must read as user:password, not as host:port/path. Every "://" in the run is
  // tried, so a credentialed URL after a plain one is still found.
  { re: URL_CREDENTIALS, replace: replaceUrlCredentials },
  { re: /\beyJ[\w-]+\.[\w-]+\.[\w-]*/g },
  { re: /\bA(?:KIA|SIA)[0-9A-Z]{16}/g },
  { re: /gh[pousr]_[A-Za-z0-9]+/g },
  { re: /github_pat_[A-Za-z0-9_]+/g },
  { re: /glpat-[A-Za-z0-9_-]{20,}/g },
  { re: /\bsk-ant-[A-Za-z0-9_-]+/g },
  { re: /\bsk-[A-Za-z0-9_-]{16,}/g },
  { re: /\b[sr]k_(?:live|test)_[A-Za-z0-9]+/g },
  { re: /\bxox[abposr]-[A-Za-z0-9-]+/g },
  { re: /\bxapp-[A-Za-z0-9-]+/g },
  { re: /\bnpm_[A-Za-z0-9]{36}/g },
  { re: /\bAIza[A-Za-z0-9_-]{35}/g },
  {
    re: /\bAuthorization\b["']?\s*[:=]\s*(?:Basic|Bearer|Digest|Negotiate)\s+[^\s"']+/gi,
  },
  { re: /\bBearer:?\s+[A-Za-z0-9\-._~+/]{8,}=*/gi },
  // Base64 credentials after "Basic" must contain a digit, so "Basic understanding"
  // is not mistaken for one.
  { re: /\bBasic\s+(?=[A-Za-z0-9+/]*\d)[A-Za-z0-9+/]{8,}={0,2}/g },
]

// "<identifier containing a secret-ish word> = value", including snake_case
// (aws_secret_access_key, DB_PASS, SECRET_KEY) and camelCase (dbPassword). Done
// as a scan over identifiers, not one big regex, so a long run of look-alike
// text stays linear.
const KEYWORD =
  /api[_-]?key|secret|token|passw(?:or)?d|passphrase|pass|pwd|credentials?|private[_-]?key|access[_-]?key/gi
const SHORT_KEYWORD = /^(?:pass|pwd)$/i

function hasSecretWord(ident: string): boolean {
  const allCaps = ident === ident.toUpperCase()
  for (const m of ident.matchAll(KEYWORD)) {
    const word = m[0]
    const a = m.index ?? 0
    const b = a + word.length
    const prev = ident[a - 1]
    const next = ident[b]
    // "pass" and "pwd" are short enough to sit inside ordinary words ("compass",
    // "passport"), so they need a word edge; the longer words do not (accesstoken).
    const leftOk =
      !SHORT_KEYWORD.test(word) ||
      prev === undefined ||
      !isLetter(prev) ||
      (isUpper(word[0]) && isLower(prev))
    // "secretary" is not a secret; "secret_key", "secretKey" and "SECRETKEY" are.
    const rightOk =
      next === undefined ||
      !isLetter(next) ||
      (isUpper(next) && (isLower(word[word.length - 1]) || allCaps))
    if (leftOk && rightOk) return true
  }
  return false
}
const IDENTIFIER = /[A-Za-z0-9_-]+/g
const ASSIGN = /["']?\s*(?::=|=>|[:=])\s*/y
const VALUE = /"(?:[^"\\\n]|\\.){0,2000}"|'(?:[^'\\\n]|\\.){0,2000}'|\S+/y

function redactAssignments(text: string, onHit: () => void): string {
  let out = ""
  let last = 0
  for (const id of text.matchAll(IDENTIFIER)) {
    const ident = id[0]
    if (!hasSecretWord(ident)) continue
    const start = id.index ?? 0
    if (start < last) continue // inside a value that was already consumed
    ASSIGN.lastIndex = start + ident.length
    if (!ASSIGN.exec(text)) continue
    VALUE.lastIndex = ASSIGN.lastIndex
    const value = VALUE.exec(text)
    if (!value) continue
    // A value an earlier rule already redacted is not a new finding.
    if (value[0] !== REDACTED) {
      out += text.slice(last, start) + REDACTED
      onHit()
    } else {
      out += text.slice(last, VALUE.lastIndex)
    }
    last = VALUE.lastIndex
  }
  return out + text.slice(last)
}

// ------------------------------------------------------------------ names

// A few look-alikes that NFKD does not fold, and common Cyrillic/Greek letters
// that look like Latin ones. Best effort, for text pasted from other sources.
const FOLD: Record<string, string> = {
  ß: "ss",
  æ: "ae",
  œ: "oe",
  ø: "o",
  đ: "d",
  ł: "l",
  ı: "i",
  а: "a",
  с: "c",
  е: "e",
  о: "o",
  р: "p",
  х: "x",
  у: "y",
  і: "i",
  ѕ: "s",
  ј: "j",
  ο: "o",
}

function foldChar(ch: string): string {
  if (ch.charCodeAt(0) < 128) return ch.toLowerCase()
  const lower = [...ch.toLowerCase()].map((c) => FOLD[c] ?? c).join("")
  // NFKD splits accents off and folds full-width forms; then drop combining
  // marks and invisible format characters (zero-width space and joiners, BOM...).
  return lower
    .normalize("NFKD")
    .replace(/[\p{M}\p{Cf}]/gu, "")
    .toLowerCase()
}

// The text as the matcher sees it, with each skeleton character mapped back to
// the span of the original text it came from.
// `chars` holds the character each skeleton character came from, case kept.
type Skeleton = {
  text: string
  start: number[]
  end: number[]
  chars: string[]
}

// Percent-escapes (Acme%20Corp, Z%C3%BCrich in a URL) are decoded, and HTML
// entities (AT&amp;T, Acme&nbsp;Corp) read as a separator, so a name in a link
// or in escaped markup is still found.
const UTF8 = new TextDecoder("utf-8", { ignoreBOM: true })
const PERCENT_RUN = /(?:%[0-9a-fA-F]{2})+/y
const ENTITY =
  /&(?:([a-zA-Z][a-zA-Z0-9]{1,31})|#(\d{1,7})|#[xX]([0-9a-fA-F]{1,6}));/y
// Entities that stand for invisible characters: dropped, like a zero-width space.
const INVISIBLE_ENTITIES = new Set(["shy", "zwj", "zwnj", "lrm", "rlm"])

function skeleton(src: string): Skeleton {
  let text = ""
  const start: number[] = []
  const end: number[] = []
  const chars: string[] = []
  const emit = (folded: string, from: number, to: number, original: string) => {
    for (let k = 0; k < folded.length; k++) {
      start.push(from)
      end.push(to)
      chars.push(original)
    }
    text += folded
  }

  let i = 0
  while (i < src.length) {
    const unit = src[i]
    let match: RegExpExecArray | null = null
    if (unit === "%") {
      PERCENT_RUN.lastIndex = i
      match = PERCENT_RUN.exec(src)
    } else if (unit === "&") {
      ENTITY.lastIndex = i
      match = ENTITY.exec(src)
    }
    if (match) {
      let folded = " "
      let original = " "
      if (unit === "%") {
        // Each decoded character maps to its own %XX bytes, not to the whole run
        // (a megabyte-long run would otherwise cost a megabyte per character).
        const run = match[0]
        for (let j = 0; j < run.length; ) {
          const lead = Number.parseInt(run.slice(j + 1, j + 3), 16)
          let take = lead >= 0xf0 ? 4 : lead >= 0xe0 ? 3 : lead >= 0xc0 ? 2 : 1
          take = Math.min(take, (run.length - j) / 3)
          let ch = " " // not valid UTF-8: a separator
          if (lead < 0x80) {
            ch = String.fromCharCode(lead)
          } else {
            // TextDecoder marks bad bytes with U+FFFD instead of throwing, so a
            // run of invalid escapes stays cheap.
            const bytes = Uint8Array.from({ length: take }, (_, b) =>
              Number.parseInt(run.slice(j + 3 * b + 1, j + 3 * b + 3), 16),
            )
            const decoded = take > 1 ? UTF8.decode(bytes) : "\ufffd"
            if (decoded.includes("\ufffd")) take = 1
            else ch = decoded
          }
          emit(foldChar(ch), i + j, i + j + 3 * take, ch)
          j += 3 * take
        }
        i += run.length
        continue
      }
      const [, named, decimal, hex] = match
      if (named !== undefined) {
        // Named: invisible ones vanish, the rest read as a separator.
        if (INVISIBLE_ENTITIES.has(named.toLowerCase())) folded = ""
      } else {
        // &#109; and &#x6D; are the character itself ("Ac&#109;e" is "Acme").
        const code =
          decimal !== undefined ? Number(decimal) : Number.parseInt(hex, 16)
        if (code > 0 && code <= 0x10ffff) {
          original = String.fromCodePoint(code)
          folded = foldChar(original)
        }
      }

      emit(folded, i, i + match[0].length, original)
      i += match[0].length
      continue
    }
    const ch = String.fromCodePoint(src.codePointAt(i) ?? 0)
    emit(foldChar(ch), i, i + ch.length, ch)
    i += ch.length
  }
  return { text, start, end, chars }
}

type NamePattern = { re: RegExp; substring: boolean }

function compileNames(names: string[]): NamePattern[] {
  const out: { pattern: NamePattern; length: number }[] = []
  for (const raw of names) {
    // A trailing "*" opts the name in to substring matching, whatever its length.
    const marked = /\*\s*$/.test(raw)
    const name = marked ? raw.replace(/\*\s*$/, "") : raw
    const parts = skeleton(name)
      .text.split(/[^\p{L}\p{N}]+/u)
      .filter(Boolean)
    if (parts.length === 0) continue
    const length = parts.join("").length
    out.push({
      length,
      pattern: {
        re: new RegExp(
          parts.map(escapeRegex).join(`[^\\p{L}\\p{N}]{0,${MAX_JOINER}}`),
          "gu",
        ),
        substring: marked || length >= SUBSTRING_THRESHOLD,
      },
    })
  }
  return out.sort((a, b) => b.length - a.length).map((o) => o.pattern)
}

// Offsets of the placeholder (in any letter case: a sentence can start with
// it) and of "[redacted]". Sorted and non-overlapping.
const PROTECTED = new RegExp(
  `${escapeRegex(CLIENT_PLACEHOLDER)}|${escapeRegex(REDACTED)}`,
  "gi",
)

function protectedSpans(text: string): [number, number][] {
  return [...text.matchAll(PROTECTED)].map(
    (m) => [m.index ?? 0, (m.index ?? 0) + m[0].length] as [number, number],
  )
}

// Whether [start, end) touches a guard span. Guards are sorted and do not
// overlap, so a binary search finds the first one that ends after `start`.
function overlapsGuard(guards: [number, number][], start: number, end: number) {
  let lo = 0
  let hi = guards.length
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (guards[mid][1] <= start) lo = mid + 1
    else hi = mid
  }
  return lo < guards.length && guards[lo][0] < end
}

function findNameSpans(src: string, names: NamePattern[]): [number, number][] {
  const sk = skeleton(src)
  const orig = (k: number) => sk.chars[k]
  const spans: [number, number][] = []

  // True when position k (the first character after, or of, a match) begins a
  // new word: end of text, a non-letter, or a camelCase / acronym break.
  const breaksBefore = (k: number): boolean => {
    if (k === 0 || !isLetter(sk.text[k - 1]) || !isLetter(sk.text[k]))
      return true
    return isUpper(orig(k)) && isLower(orig(k - 1))
  }
  const breaksAfter = (k: number): boolean => {
    if (k >= sk.text.length || !isLetter(sk.text[k])) return true
    const next = orig(k)
    if (!isUpper(next)) return false
    const prev = orig(k - 1)
    if (!isUpper(prev)) return true // acmeIntegration
    return k + 1 < sk.text.length && isLower(orig(k + 1)) // ACMEIntegration
  }

  for (const { re, substring } of names) {
    re.lastIndex = 0
    for (let m = re.exec(sk.text); m; m = re.exec(sk.text)) {
      let a = m.index
      let b = a + m[0].length
      if (substring) {
        // Redact the whole word around the match.
        while (a > 0 && isAlnum(sk.text[a - 1])) a--
        while (b < sk.text.length && isAlnum(sk.text[b])) b++
        // The word is redacted whole, so matches inside it add nothing: resume
        // after it (searching from just after the match is quadratic on a long
        // word that contains the name many times).
        re.lastIndex = Math.max(re.lastIndex, b)
      } else {
        const plural = sk.text[b] === "s" && breaksAfter(b + 1)
        if (!breaksBefore(a) || !(breaksAfter(b) || plural)) {
          // Not a whole word here; a later, overlapping match may still be one.
          re.lastIndex = m.index + 1
          continue
        }
        if (plural) b++
        while (b < sk.text.length && isDigit(sk.text[b])) b++
      }
      spans.push([sk.start[a], sk.end[b - 1]])
    }
  }
  return spans
}

function redactNames(
  text: string,
  names: NamePattern[],
  onHit: () => void,
): string {
  if (names.length === 0) return text
  const guards = protectedSpans(text)
  const spans = findNameSpans(text, names)
    .filter(([s, e]) => !overlapsGuard(guards, s, e))
    .sort((x, y) => x[0] - y[0] || y[1] - x[1])

  let out = ""
  let last = 0
  for (const [s, e] of spans) {
    if (s < last) {
      // Overlaps the span just replaced: extend it instead of leaving a tail.
      last = Math.max(last, e)
      continue
    }
    out += text.slice(last, s) + CLIENT_PLACEHOLDER
    onHit()
    last = e
  }
  return out + text.slice(last)
}

// Does the text still name a blocked client (a name on the list)? For checking
// what a model wrote, which must not bring a name back.
export function namesBlockedClient(
  text: string,
  cfg: Pick<IngestConfig, "blockedClientNames">,
): boolean {
  let found = false
  redactNames(text, compileNames(cfg.blockedClientNames), () => {
    found = true
  })
  return found
}

export function sanitizeText(
  text: string,
  cfg: Pick<IngestConfig, "blockedClientNames">,
): { text: string; redacted: boolean } {
  let redacted = false
  const hit = () => {
    redacted = true
  }
  let out = text

  for (const { re, replace } of RULES) {
    out = out.replace(re, (match) => {
      const next = replace ? replace(match) : REDACTED
      if (next !== match) hit() // a match the rule leaves alone is not a finding
      return next
    })
  }
  out = redactAssignments(out, hit)
  out = redactNames(out, compileNames(cfg.blockedClientNames), hit)

  return { text: out, redacted }
}
