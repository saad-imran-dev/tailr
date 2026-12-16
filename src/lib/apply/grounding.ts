import { ALIAS_GROUPS, KNOWN_TECH } from "../jobs/fit"
import type { ProfileSnapshot } from "../types"

// Words that start a sentence in a CV or letter ("Proven backend engineer"). A
// capital letter on them says nothing about a skill or a name.
export const SENTENCE_STARTERS = [
  "proven",
  "strong",
  "experienced",
  "skilled",
  "solid",
  "seasoned",
  "versatile",
  "dedicated",
  "motivated",
  "accomplished",
  "adept",
  "capable",
  "driven",
  "creative",
  "reliable",
  "resourceful",
  "results",
  "hands",
  "detail",
]

// Names and phrases that are not claims about the candidate.
export const ALLOWED_PHRASES = [
  "thank you",
  "best regards",
  "kind regards",
  "warm regards",
  "dear hiring manager",
  "dear hiring team",
  "hiring manager",
  "hiring team",
  "human resources",
  "open source",
  "united states",
  "european union",
]

const MONTHS_AND_DAYS = [
  "january february march april may june july august september october november december",
  "monday tuesday wednesday thursday friday saturday sunday",
].join(" ")

// Common words whose capital letter (at the start of a sentence, or in a
// greeting) is not a skill, a name or a place.
const COMMON_WORDS = new Set(
  `a about after all also an and any are as at be been before but by can could
  dear did do does each for from had has have he her hi hello his how i if in
  into is it its my no not of on one or our out over she so some than thank
  thanks that the their them then there these they this those through to too
  under up us was we were what when where which while who why will with would
  you your best regards sincerely hiring team role position company
  ${MONTHS_AND_DAYS} ${SENTENCE_STARTERS.join(" ")}`
    .split(/\s+/)
    .filter(Boolean),
)

// Technology names that are also ordinary English words: only a capital letter
// inside a sentence makes them a claim ("Rust", "Spring Boot").
const ORDINARY_TECH_WORDS = new Set([
  "spring",
  "express",
  "oracle",
  "swift",
  "rust",
  "spark",
  "flask",
  "rails",
  "dart",
  "node",
  "nest",
  "rest",
  "go",
])

// Dotted tokens that are not technologies.
const NOT_TECH_DOTTED = new Set(["e.g", "i.e", "vs", "etc"])
const URL_LIKE = /\.(com|org|it|dev|co|edu|gov)$/i

// + and # stay: C, C++ and C# are three different technologies.
const squeeze = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}+#]/gu, "")

// A spelling of a technology -> the canonical one, both squeezed ("nodejs").
const ALIAS_CANON = new Map<string, string>()
const TECH_LEXICON = new Set<string>([...KNOWN_TECH])
for (const group of ALIAS_GROUPS) {
  const canon = squeeze(group[0])
  for (const spelling of group) {
    ALIAS_CANON.set(squeeze(spelling), canon)
    if (squeeze(spelling).length >= 3) TECH_LEXICON.add(squeeze(spelling))
  }
}
const canonOf = (word: string) => {
  const s = squeeze(word)
  return ALIAS_CANON.get(s) ?? s
}

// ------------------------------------------------------------------ corpus

const WORD = /[\p{L}][\p{L}\p{N}]*(?:\.[\p{L}\p{N}]+|[+#]+)*/gu
const wordsIn = (text: string) => text.match(WORD) ?? []

export type Corpus = {
  text: string
  lower: string
  words: Set<string>
  canon: Set<string>
  education: string
}

function toCorpus(text: string, education: string): Corpus {
  const words = wordsIn(text)
  return {
    text,
    lower: text.toLowerCase(),
    words: new Set(words.map((w) => w.toLowerCase())),
    canon: new Set(words.map(canonOf)),
    education: education.toLowerCase(),
  }
}

// Everything the profile says about the person, as one corpus.
export function profileCorpus(snapshot: ProfileSnapshot): Corpus {
  const parts: string[] = [snapshot.profile?.summary ?? ""]
  if (snapshot.profile) {
    parts.push(snapshot.profile.name, snapshot.profile.location ?? "")
  }
  for (const s of snapshot.skills) parts.push(s.name, s.category, s.notes ?? "")
  const bullet = (b: {
    text: string
    skills: string[]
    metric?: string | null
  }) => parts.push(b.text, ...b.skills, b.metric ?? "")
  for (const e of snapshot.experiences) {
    parts.push(
      e.company,
      e.role,
      e.location ?? "",
      e.startDate,
      e.endDate ?? "",
    )
    e.bullets.forEach(bullet)
  }
  for (const p of snapshot.projects) {
    parts.push(p.name, p.description, p.techUsed)
    p.bullets.forEach(bullet)
  }
  const education: string[] = []
  for (const e of snapshot.education) {
    const row = [e.institution, e.degree, e.field ?? "", e.country ?? ""]
    education.push(...row)
    parts.push(...row, e.startDate, e.endDate ?? "")
  }
  for (const l of snapshot.languages ?? []) parts.push(l.name)
  return toCorpus(parts.join("\n"), education.join("\n"))
}

export const withText = (corpus: Corpus, extra: string): Corpus => ({
  ...corpus,
  text: `${corpus.text}\n${extra}`,
  lower: `${corpus.lower}\n${extra.toLowerCase()}`,
  words: new Set([
    ...corpus.words,
    ...wordsIn(extra).map((w) => w.toLowerCase()),
  ]),
  canon: new Set([...corpus.canon, ...wordsIn(extra).map(canonOf)]),
})

// ----------------------------------------------------------------- numbers

type NumberUse = {
  raw: string
  num: string
  unit: string | null
  // The unit as written, for messages.
  shown: string | null
}

const NUMBER = /(?<![\p{L}])(\d[\d,.]*)(%)?(?:[ \t]+(\p{L}+))?/gu

const normalizeNumber = (token: string) =>
  token.replace(/,/g, "").replace(/\.+$/, "")

function normalizeUnit(unit: string): string {
  const u = unit.toLowerCase()
  if (u === "%" || u === "percent" || u === "pct") return "%"
  if (u === "yr" || u === "yrs" || u === "year" || u === "years") return "year"
  return u.length > 3 && u.endsWith("s") ? u.slice(0, -1) : u
}

function numberUses(text: string): NumberUse[] {
  const uses: NumberUse[] = []
  for (const m of text.matchAll(NUMBER)) {
    const [, digits, percent, word] = m
    const sentenceEnd = /[.,]$/.test(digits)
    let unit: string | null = null
    let shown: string | null = null
    if (percent) {
      unit = "%"
      shown = "%"
    } else if (word && !sentenceEnd && !COMMON_WORDS.has(word.toLowerCase())) {
      unit = normalizeUnit(word)
      shown = word
    }
    uses.push({
      raw: `${digits.replace(/[.,]+$/, "")}${percent ?? ""}`,
      num: normalizeNumber(digits),
      unit,
      shown,
    })
  }
  return uses
}

function numberIssues(text: string, corpus: Corpus): string[] {
  const issues: string[] = []
  const known = new Map<string, Set<string>>()
  const shown = new Map<string, string>()
  for (const use of numberUses(corpus.text)) {
    const units = known.get(use.num) ?? new Set<string>()
    if (use.unit) {
      units.add(use.unit)
      if (!shown.has(use.num)) shown.set(use.num, `${use.raw} ${use.shown}`)
    }
    known.set(use.num, units)
  }
  for (const use of numberUses(text)) {
    const units = known.get(use.num)
    if (!units) {
      issues.push(`The number "${use.raw}" is not in the profile`)
    } else if (use.unit && units.size > 0 && !units.has(use.unit)) {
      issues.push(
        `"${use.raw}${use.shown === "%" ? "" : ` ${use.shown}`}" does not match the profile ("${shown.get(use.num)}")`,
      )
    }
  }
  // A number written twice is one problem.
  return [...new Set(issues)]
}

// ------------------------------------------------------------------- words

const isShaped = (word: string) =>
  (/[.+#]/.test(word) &&
    !NOT_TECH_DOTTED.has(word.toLowerCase()) &&
    !URL_LIKE.test(word)) ||
  /[a-z][A-Z]/.test(word)

const startsUpper = (word: string) => /^\p{Lu}/u.test(word)

// A technology claim: in the lexicon (known technologies and every alias
// spelling) or shaped like one (Node.js, C++, C#, GraphQL).
function isTechClaim(word: string, sentenceInitial: boolean): boolean {
  if (isShaped(word)) return true
  const key = squeeze(word)
  if (!TECH_LEXICON.has(key)) return false
  if (!ORDINARY_TECH_WORDS.has(key)) return true
  return startsUpper(word) && !sentenceInitial
}

const SENTENCE_START = /(?:^|[.!?:]\s+|\n\s*|[-•*]\s+)$/

type Mention = { word: string; key: string; initial: boolean }

function mentions(text: string): Mention[] {
  return [...text.matchAll(WORD)].map((m) => ({
    word: m[0],
    key: m[0].toLowerCase(),
    initial: SENTENCE_START.test(text.slice(0, m.index)),
  }))
}

const isKnown = (word: string, corpus: Corpus, allowed: Set<string>) =>
  corpus.words.has(word.toLowerCase()) ||
  corpus.canon.has(canonOf(word)) ||
  allowed.has(word.toLowerCase())

// ------------------------------------------------------------ names, degrees

const RUN =
  /(?<![\p{L}\p{N}])\p{Lu}[\p{L}\p{N}'’&-]*(?:\.[\p{L}\p{N}]+)*(?: \p{Lu}[\p{L}\p{N}'’&-]*(?:\.[\p{L}\p{N}]+)*)+/gu
const CUE =
  /(?<![\p{L}])(?:[Aa]t|[Ff]or|[Ff]rom|[Jj]oined)\s+(\p{Lu}[\p{L}\p{N}&'’-]*)/gu

const tidy = (word: string) => word.replace(/[.,;:]+$/, "")

const DEGREE =
  /(?<![\p{L}])(Ph\.?D\.?|Doctorate|M\.?Sc\.?|B\.?Sc\.?|MBA|B\.?Eng|M\.?Eng|Master(?:['’]s)?|Bachelor(?:['’]s)?)(?![\p{L}])/gu
const SCHOOL_OF =
  /(?<![\p{L}])(?:University|Institute|College|School) of \p{Lu}[\p{L}]+(?: \p{Lu}[\p{L}]+)*/gu
const SCHOOL_NAMED =
  /(?<![\p{L}])\p{Lu}[\p{L}]+(?: \p{Lu}[\p{L}]+)* (?:University|Institute|College)(?![\p{L}])/gu

function degreeGroup(claim: string): string {
  const c = claim.toLowerCase().replace(/[.'’]/g, "")
  if (c === "phd" || c === "doctorate") return "doctorate"
  if (c === "msc" || c.startsWith("master") || c === "meng") return "master"
  if (c === "bsc" || c.startsWith("bachelor") || c === "beng") return "bachelor"
  return c
}

function profileDegrees(education: string): Set<string> {
  return new Set(
    [...education.matchAll(new RegExp(DEGREE.source, "giu"))].map((m) =>
      degreeGroup(m[1]),
    ),
  )
}

function nameIssues(
  text: string,
  corpus: Corpus,
  allowed: Set<string>,
  allowedPhrases: string,
  flagged: Set<string>,
): string[] {
  const issues: string[] = []
  const flag = (key: string, message: string) => {
    if (flagged.has(key)) return
    flagged.add(key)
    issues.push(message)
  }

  // (b) a run of two or more capitalised words that is not in the profile.
  for (const m of text.matchAll(RUN)) {
    const words = m[0].split(" ").map(tidy)
    // A capital at the start of a sentence is not a name: its first word is
    // not judged ("Wrote NodeJS", "Created Tailr Career Engine").
    if (SENTENCE_START.test(text.slice(0, m.index))) words.shift()
    while (words.length > 0 && COMMON_WORDS.has(words[0].toLowerCase()))
      words.shift()
    while (
      words.length > 0 &&
      COMMON_WORDS.has(words[words.length - 1].toLowerCase())
    )
      words.pop()
    if (words.length < 2) continue
    const phrase = words.join(" ")
    const lower = phrase.toLowerCase()
    if (
      ALLOWED_PHRASES.includes(lower) ||
      allowedPhrases.includes(lower) ||
      corpus.lower.includes(lower) ||
      words.every((w) => isKnown(w, corpus, allowed))
    ) {
      continue
    }
    flag(lower, `"${phrase}" is not in the profile`)
  }

  // An employer or school named after at, for, from or joined.
  for (const m of text.matchAll(CUE)) {
    const word = tidy(m[1])
    if (COMMON_WORDS.has(word.toLowerCase()) || isKnown(word, corpus, allowed))
      continue
    flag(word.toLowerCase(), `"${word}" is not in the profile`)
  }

  // (c) a degree or school the profile's Education does not have.
  const have = profileDegrees(corpus.education)
  for (const m of text.matchAll(DEGREE)) {
    if (!have.has(degreeGroup(m[1]))) {
      flag(
        `degree:${degreeGroup(m[1])}`,
        `"${m[1]}" is not in the profile's education`,
      )
    }
  }
  for (const school of [SCHOOL_OF, SCHOOL_NAMED]) {
    for (const m of text.matchAll(school)) {
      const words = m[0].split(" ")
      while (words.length > 1 && COMMON_WORDS.has(words[0].toLowerCase()))
        words.shift()
      const phrase = words.join(" ")
      if (words.length < 2 || corpus.education.includes(phrase.toLowerCase()))
        continue
      flag(
        phrase.toLowerCase(),
        `"${phrase}" is not in the profile's education`,
      )
    }
  }
  return issues
}

// ------------------------------------------------------------------ the check

export function groundingIssues(
  text: string,
  corpus: Corpus,
  jobDescription: string,
  allowedWords: string[],
): string[] {
  const issues = numberIssues(text, corpus)
  const allowed = new Set(
    allowedWords.flatMap(wordsIn).map((w) => w.toLowerCase()),
  )
  const allowedPhrases = allowedWords.map((w) => w.toLowerCase()).join("\n")
  const flagged = new Set<string>()
  const inPosting = new Set(wordsIn(jobDescription).map((w) => w.toLowerCase()))

  // (a) a technology the profile does not list, and a skill-like word that the
  // posting names but the profile does not.
  for (const { word, key, initial } of mentions(text)) {
    if (flagged.has(key) || isKnown(word, corpus, allowed)) continue
    const tooShort = word.length < 2 && !/[+#]/.test(word)
    if (tooShort || COMMON_WORDS.has(key)) continue
    if (isTechClaim(word, initial)) {
      flagged.add(key)
      issues.push(`"${word}" is not in the profile`)
    } else if (
      inPosting.has(key) &&
      (startsUpper(word) || /[a-z][A-Z]/.test(word)) &&
      !initial
    ) {
      flagged.add(key)
      issues.push(`"${word}" is in the posting but not in the profile`)
    }
  }

  issues.push(...nameIssues(text, corpus, allowed, allowedPhrases, flagged))
  return issues
}

// Issues for numbers (with their unit), technologies, names, degrees and
// schools that the profile does not support, and for skill-like words that the
// posting names but the profile does not. `allowed` holds words that belong to
// the posting itself (the company and the job title).
export function checkGrounding(
  text: string,
  snapshot: ProfileSnapshot,
  jobDescription: string,
  allowed: string[] = [],
): string[] {
  return groundingIssues(text, profileCorpus(snapshot), jobDescription, allowed)
}
