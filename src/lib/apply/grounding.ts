// The grounding check: does a generated text claim anything the profile does
// not support? It runs on every summary and cover letter the model writes, and
// on the text of a company motivation.
//
// What it checks (each issue is one short sentence for the owner to read):
//  - numbers, with their suffix and unit (40k is not 40, 12 REST is not 12
//    clients); a profile date gives only its year, never its day or month;
//  - years of experience ("5 years", "ten years", "a decade") against the
//    working time computed from the profile's Experience dates;
//  - multipliers (twice, x10, doubled) unless the profile has the same one or
//    a percentage that implies it;
//  - technologies the profile does not list, names of employers and schools,
//    degrees and their field, seniority words, certificates and awards;
//  - an unknown capitalised word inside a sentence, with or without the posting;
//  - hidden characters and lookalike letters (the text is normalised first).
//
// ACCEPTED LIMITS (for the first run, with a person reading every packet; do
// not try to fix them here):
//  1. A single unknown name at the very start of a sentence ("Google hired me")
//     is not judged: it cannot be told from a verb ("Wrote", "Built").
//  2. Lowercase school and company names, and lowercase ordinary-word
//     technologies ("stanford", "amazon", "rust-based").
//  3. The field of a degree is compared only when the text says "in <field>".
//  4. Semantic claims no token can show: "completed" for an ongoing degree, a
//     real figure reused for another metric, "fluent" at a lower level.
//  5. A run of capitalised words is accepted when every word is known on its
//     own; and a years claim is allowed one year above the computed experience.
//  6. The posting's own technologies and numbers in a sentence about the
//     company ("your team of 50 engineers") are flagged: they are warnings.
import { ALIAS_GROUPS, KNOWN_TECH, totalExperienceYears } from "../jobs/fit"
import type { ProfileSnapshot } from "../types"

export type GroundingOptions = { now?: Date }

// A text longer than this is refused without being scanned: it is not something
// a CV summary, a cover letter or a motivation can be.
export const MAX_GROUNDING_CHARS = 20_000

// How far back and forward from a word or a number the checks look.
const LOOKBACK = 64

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

// Common capitalised nouns that are no claim: role words and the vocabulary of
// a CV. Plural and singular match.
export const COMMON_CAPITALISED = [
  "manager",
  "engineer",
  "developer",
  "engineering",
  "development",
  "software",
  "backend",
  "frontend",
  "fullstack",
  "team",
  "api",
  "rest",
  "restful",
  "agile",
  "scrum",
  "kanban",
  "cv",
  "resume",
  "linkedin",
  "github",
  "email",
  "intern",
  "internship",
  "student",
  "graduate",
  "analyst",
  "consultant",
  "architect",
  "designer",
  "specialist",
]

// Places, languages and demonyms that only count as known when the POSTING
// names them ("an office in Milan", "Fluent English", "European banks"). A
// place or a language the posting does not name is a claim.
export const POSTING_PLACE_WORDS = [
  "english",
  "italian",
  "german",
  "french",
  "spanish",
  "portuguese",
  "dutch",
  "polish",
  "swedish",
  "russian",
  "arabic",
  "urdu",
  "hindi",
  "chinese",
  "japanese",
  "european",
  "american",
  "british",
  "irish",
  "asian",
  "milan",
  "rome",
  "turin",
  "bologna",
  "florence",
  "naples",
  "venice",
  "berlin",
  "munich",
  "hamburg",
  "amsterdam",
  "rotterdam",
  "dublin",
  "london",
  "paris",
  "madrid",
  "barcelona",
  "lisbon",
  "zurich",
  "geneva",
  "vienna",
  "prague",
  "warsaw",
  "stockholm",
  "copenhagen",
  "oslo",
  "helsinki",
  "brussels",
  "italy",
  "germany",
  "france",
  "spain",
  "portugal",
  "netherlands",
  "ireland",
  "belgium",
  "austria",
  "switzerland",
  "poland",
  "sweden",
  "denmark",
  "norway",
  "finland",
  "europe",
]

// The words of a degree claim: the degree rules judge them, not the name rule.
const DEGREE_WORDS = [
  "msc",
  "bsc",
  "phd",
  "mba",
  "meng",
  "beng",
  "master",
  "masters",
  "bachelor",
  "bachelors",
  "doctorate",
  "degree",
  "university",
  "institute",
  "college",
  "school",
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

// ------------------------------------------------------------- normalising

const ONES: Record<string, number> = {
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
  eleven: 11,
  twelve: 12,
  thirteen: 13,
  fourteen: 14,
  fifteen: 15,
  sixteen: 16,
  seventeen: 17,
  eighteen: 18,
  nineteen: 19,
}
const TENS: Record<string, number> = {
  twenty: 20,
  thirty: 30,
  forty: 40,
  fifty: 50,
  sixty: 60,
  seventy: 70,
  eighty: 80,
  ninety: 90,
}
const DIGIT_WORDS: Record<string, number> = {
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
}
// "twenty-five", "thirty", "twelve"; a bare "one" is not read (it is a pronoun).
const SPELLED = new RegExp(
  `(?<![\\p{L}])(?:(${Object.keys(TENS).join("|")})(?:[- ](${Object.keys(DIGIT_WORDS).join("|")}))?|(${Object.keys(ONES).join("|")}))(?![\\p{L}])`,
  "giu",
)

// NFKC, no zero-width, soft-hyphen or bidi characters, one space between words.
// Dates keep only their year; spelled-out numbers become digits.
export function normalizeText(text: string): string {
  let t = text
    .normalize("NFKC")
    .replace(/\p{Cf}/gu, "")
    .replace(/[ \t ]+/g, " ")
  t = t.replace(
    /(?<![\p{L}\p{N}])(\d{4})-\d{2}(?:-\d{2})?(?![\p{L}\p{N}])/gu,
    "$1",
  )
  t = t.replace(SPELLED, (_m, tens?: string, unit?: string, ones?: string) => {
    if (ones) return String(ONES[ones.toLowerCase()])
    return String(
      TENS[(tens as string).toLowerCase()] +
        (unit ? DIGIT_WORDS[unit.toLowerCase()] : 0),
    )
  })
  t = t.replace(/(?<![\p{L}])(?:a|one) dozen(?![\p{L}])/giu, "12")
  t = t.replace(/(?<![\p{L}])(?:a|one) decade(?![\p{L}])/giu, "10 years")
  t = t.replace(
    // A match can only start at the start of a run of digits: without the
    // look-behind, a run of 100,000 digits is scanned from every digit.
    /(?<!\d)(\d+)\s+decades?(?![\p{L}])/giu,
    (_m, n: string) => `${Number(n) * 10} years`,
  )
  t = t.replace(
    /(?<![\d.])(\d+(?:\.\d+)?)\s+(?:percent|per cent|pct)(?![\p{L}])/giu,
    "$1%",
  )
  return t
}

// -------------------------------------------------------------- the corpus

const WORD = /[\p{L}][\p{L}\p{N}]*(?:\.[\p{L}\p{N}]+|[+#]+)*/gu
const wordsIn = (text: string) => text.match(WORD) ?? []

const NUMBER =
  /(?<![\p{L}\p{N}.,])(?<cur>[€$£])?(?<int>\d{1,3}(?:,\d{3})+|\d+)(?<dec>\.\d+)?(?:\s?[-–]\s?(?<hi>\d+(?:\.\d+)?))?(?<suf>%|[kKmMbB](?![\p{L}\p{N}])|[xX](?![\p{L}\p{N}])|\+)?/gu

const YEAR_PREPS = new Set(
  "in since from until to by during after before of through year class".split(
    " ",
  ),
)

const normalizeUnit = (word: string) => {
  const u = word.toLowerCase()
  if (u === "yr" || u === "yrs" || u === "year" || u === "years") return "year"
  if (u === "time" || u === "times") return "time"
  return u.length > 3 && u.endsWith("s") ? u.slice(0, -1) : u
}

type Use =
  | { kind: "year"; raw: string; value: number }
  | { kind: "years"; raw: string; value: number; plus: boolean }
  | { kind: "multiplier"; raw: string; value: number }
  | {
      kind: "count"
      raw: string
      key: string
      plain: boolean
      unit: string | null
      shown: string | null
    }

const SPELLED_MULTIPLIER =
  /(?<![\p{L}-])(twice|thrice|double[ds]?|doubling|triple[ds]?|tripling|quadruple[ds]?)(?![\p{L}]|-)/giu
const MULTIPLIER_VALUE = (word: string) => {
  const w = word.toLowerCase()
  if (w.startsWith("tw") || w.startsWith("dou")) return 2
  if (w.startsWith("thr") || w.startsWith("tri")) return 3
  return 4
}
const PREFIX_X = /(?<![\p{L}])[xX](\d+(?:\.\d+)?)(?![\p{L}\p{N}])/gu

// Every number-like thing in an already normalised text.
function usesIn(text: string): Use[] {
  const uses: Use[] = []
  for (const m of text.matchAll(PREFIX_X)) {
    uses.push({ kind: "multiplier", raw: m[0], value: Number(m[1]) })
  }
  for (const m of text.matchAll(SPELLED_MULTIPLIER)) {
    uses.push({ kind: "multiplier", raw: m[0], value: MULTIPLIER_VALUE(m[0]) })
  }
  for (const m of text.matchAll(NUMBER)) {
    const g = m.groups as Record<string, string | undefined>
    const end = (m.index ?? 0) + m[0].length
    // Only a few words around the number matter. Slicing from the start of the
    // text for every number made the scan grow with the square of its length.
    const before = text.slice(Math.max(0, (m.index ?? 0) - LOOKBACK), m.index)
    const after = text.slice(end, end + LOOKBACK)
    const nextWord = /^[ \t]+(\p{L}+)/u.exec(after)?.[1]
    const unit =
      nextWord && !COMMON_WORDS.has(nextWord.toLowerCase())
        ? normalizeUnit(nextWord)
        : null
    const suffix = g.suf?.toLowerCase() ?? ""
    const number = `${g.int?.replace(/,/g, "")}${g.dec ?? ""}`
    const raw = m[0].trim()
    const plain = !g.cur && !g.hi && !suffix

    if (suffix === "x") {
      uses.push({ kind: "multiplier", raw, value: Number(number) })
    } else if (unit === "time" && plain) {
      uses.push({
        kind: "multiplier",
        raw: `${raw} times`,
        value: Number(number),
      })
    } else if (unit === "year" && !g.cur) {
      uses.push({
        kind: "years",
        raw: `${raw} ${nextWord}`,
        value: Number(g.hi ?? number),
        plus: suffix === "+",
      })
    } else if (
      plain &&
      /^(19|20)\d{2}$/.test(number) &&
      (unit === null ||
        YEAR_PREPS.has(/(\p{L}+)\s*$/u.exec(before)?.[1]?.toLowerCase() ?? ""))
    ) {
      uses.push({ kind: "year", raw, value: Number(number) })
    } else {
      uses.push({
        kind: "count",
        raw,
        key: `${g.cur ?? ""}${number}${g.hi ? `-${g.hi}` : ""}${suffix}`,
        plain,
        unit: plain ? unit : null,
        shown: plain ? (nextWord ?? null) : null,
      })
    }
  }
  return uses
}

export type Corpus = {
  parts: string[]
  text: string
  lower: string
  words: Set<string>
  canon: Set<string>
  education: string
  fields: string[]
  graduated: boolean
  experiences: { startDate: string; endDate: string | null }[]
  minStartYear: number | null
  years: Set<number>
  yearsClaims: Set<number>
  multipliers: number[]
  percents: number[]
  counts: Map<
    string,
    { units: Set<string>; unitless: boolean; shown: string | null }
  >
}

type CorpusMeta = Pick<
  Corpus,
  "education" | "fields" | "graduated" | "experiences" | "minStartYear"
>

function buildCorpus(parts: string[], meta: CorpusMeta): Corpus {
  const text = normalizeText(parts.join("\n"))
  const words = wordsIn(text)
  const corpus: Corpus = {
    ...meta,
    parts,
    text,
    lower: text.toLowerCase(),
    words: new Set(words.map((w) => w.toLowerCase())),
    canon: new Set(words.map(canonOf)),
    years: new Set(),
    yearsClaims: new Set(),
    multipliers: [],
    percents: [],
    counts: new Map(),
  }
  for (const use of usesIn(text)) {
    if (use.kind === "year") corpus.years.add(use.value)
    else if (use.kind === "years") corpus.yearsClaims.add(use.value)
    else if (use.kind === "multiplier") corpus.multipliers.push(use.value)
    else {
      if (use.key.endsWith("%"))
        corpus.percents.push(Number.parseFloat(use.key))
      const entry = corpus.counts.get(use.key) ?? {
        units: new Set<string>(),
        unitless: false,
        shown: null,
      }
      if (use.unit) {
        entry.units.add(use.unit)
        entry.shown ??= `${use.raw} ${use.shown}`
      } else entry.unitless = true
      corpus.counts.set(use.key, entry)
    }
  }
  return corpus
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
  const startYears = snapshot.experiences
    .map((e) => Number.parseInt(e.startDate.slice(0, 4), 10))
    .filter((y) => Number.isFinite(y))
  return buildCorpus(parts, {
    education: normalizeText(education.join("\n")).toLowerCase(),
    fields: snapshot.education
      .map((e) => normalizeText(e.field ?? "").toLowerCase())
      .filter(Boolean),
    graduated: snapshot.education.some((e) => e.endDate !== null),
    experiences: snapshot.experiences.map((e) => ({
      startDate: e.startDate,
      endDate: e.endDate,
    })),
    minStartYear: startYears.length > 0 ? Math.min(...startYears) : null,
  })
}

export const withText = (corpus: Corpus, extra: string): Corpus =>
  buildCorpus([...corpus.parts, extra], corpus)

// ----------------------------------------------------------------- numbers

function numberIssues(text: string, corpus: Corpus, now: Date): string[] {
  const issues = new Set<string>()
  const experience = totalExperienceYears(corpus.experiences, now)

  for (const use of usesIn(text)) {
    if (use.kind === "year") {
      if (!corpus.years.has(use.value)) {
        issues.add(`The number "${use.raw}" is not in the profile`)
      }
    } else if (use.kind === "years") {
      // "N+ years" needs the real total to reach N; a plain "N years" may be
      // half a year above it (how people round).
      const allowed = use.plus ? experience : experience + 0.5
      if (use.value > allowed && !corpus.yearsClaims.has(use.value)) {
        issues.add(
          `"${use.raw}" is more than the profile's work history (about ${experience.toFixed(1)} years)`,
        )
      }
    } else if (use.kind === "multiplier") {
      const m = use.value
      const impliedPercents = [(m - 1) * 100, 100 * (1 - 1 / m)]
      const supported =
        corpus.multipliers.includes(m) ||
        corpus.percents.some((p) =>
          impliedPercents.some((i) => Math.abs(p - i) <= 1),
        )
      if (!supported) {
        issues.add(
          `"${use.raw}" claims a multiplier the profile does not support`,
        )
      }
    } else {
      const known = corpus.counts.get(use.key)
      if (!known) {
        issues.add(`The number "${use.raw}" is not in the profile`)
      } else if (use.plain) {
        if (use.unit && known.units.size > 0 && !known.units.has(use.unit)) {
          issues.add(
            `"${use.raw} ${use.shown}" does not match the profile ("${known.shown}")`,
          )
        } else if (!use.unit && known.units.size > 0 && !known.unitless) {
          issues.add(
            `"${use.raw}" is used differently in the profile ("${known.shown}")`,
          )
        }
      }
    }
  }

  // "since 2019" cannot be earlier than the first job.
  if (corpus.minStartYear !== null) {
    for (const m of text.matchAll(
      /(?<![\p{L}])since\s+(?:\p{Lu}\p{L}+\s+)?((?:19|20)\d{2})(?!\d)/giu,
    )) {
      if (Number(m[1]) < corpus.minStartYear) {
        issues.add(
          `"since ${m[1]}" is earlier than the profile's work history (${corpus.minStartYear})`,
        )
      }
    }
  }
  return [...issues]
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
const SENTENCE_START_MID = /(?:[.!?:]\s+|\n\s*|[-•*]\s+)$/

// Does a sentence start at this index? Looks at the few characters before it
// (never the whole prefix: that made the scan quadratic).
function startsSentence(text: string, index: number): boolean {
  const from = Math.max(0, index - LOOKBACK)
  const before = text.slice(from, index)
  return (from === 0 ? SENTENCE_START : SENTENCE_START_MID).test(before)
}

type Mention = { word: string; key: string; initial: boolean }

function mentions(text: string): Mention[] {
  return [...text.matchAll(WORD)].map((m) => ({
    word: m[0],
    key: m[0].toLowerCase(),
    initial: startsSentence(text, m.index ?? 0),
  }))
}

type Context = {
  corpus: Corpus
  allowed: Set<string>
  places: Set<string>
  common: Set<string>
}

const forms = (word: string) => {
  const l = word.toLowerCase()
  return [
    l,
    l.replace(/ies$/, "y"),
    l.replace(/es$/, ""),
    l.replace(/s$/, ""),
    `${l}s`,
  ]
}

function isKnown(word: string, ctx: Context): boolean {
  const options = forms(word)
  return (
    options.some(
      (f) =>
        ctx.corpus.words.has(f) ||
        ctx.allowed.has(f) ||
        ctx.common.has(f) ||
        ctx.places.has(f),
    ) || ctx.corpus.canon.has(canonOf(word))
  )
}

// A word that mixes Latin letters with Cyrillic or Greek ones.
const mixesAlphabets = (word: string) =>
  /\p{Script=Latin}/u.test(word) &&
  /[\p{Script=Cyrillic}\p{Script=Greek}]/u.test(word)

// ------------------------------------------------------- names, degrees etc.

const RUN =
  /(?<![\p{L}\p{N}])\p{Lu}[\p{L}\p{N}'’&-]*(?:\.[\p{L}\p{N}]+)*(?: \p{Lu}[\p{L}\p{N}'’&-]*(?:\.[\p{L}\p{N}]+)*)+/gu
const CUE =
  /(?<![\p{L}])(?:[Aa]t|[Ff]or|[Ff]rom|[Jj]oined)\s+(\p{Lu}[\p{L}\p{N}&'’-]*)/gu

const tidy = (word: string) => word.replace(/[.,;:]+$/, "")

const DEGREE =
  /(?<![\p{L}])(Ph\.?D\.?|doctorate|M\.?Sc\.?|B\.?Sc\.?|MBA|B\.?Eng|M\.?Eng)(?![\p{L}])/giu
const DEGREE_LEVEL =
  /(?<![\p{L}])(?:(Master|Bachelor)(?:['’]s)?|([Mm]aster|[Bb]achelor)(?:['’]s| of| degree))(?![\p{L}])/gu
const SCHOOL_OF =
  /(?<![\p{L}])(?:University|Institute|College|School) of \p{Lu}[\p{L}]+(?: \p{Lu}[\p{L}]+)*/gu
// At most six words before the keyword: an unbounded repeat backtracks from
// every word of a long run of capitals, and the scan grows with its square.
const SCHOOL_NAMED =
  /(?<![\p{L}])\p{Lu}[\p{L}]+(?: \p{Lu}[\p{L}]+){0,5} (?:University|Institute|College)(?![\p{L}])/gu
const DEGREE_FIELD =
  /^(?:\s+of\s+(?:Science|Arts|Engineering|Business Administration|Laws|Technology))?(?:\s+degree)?\s+in\s+(\p{L}[\p{L} &-]*?)(?=[.,;:()\n]|\s+(?:from|at|and|with|in|who|where|before|after|while)\b|$)/iu
const DEGREE_OF = /(Master|Bachelor)(?:['’]s)? of (\p{L}+)/giu

function degreeGroup(claim: string): string {
  const c = claim.toLowerCase().replace(/[.'’]/g, "")
  if (c === "phd" || c === "doctorate") return "doctorate"
  if (c === "msc" || c.startsWith("master") || c === "meng") return "master"
  if (c === "bsc" || c.startsWith("bachelor") || c === "beng") return "bachelor"
  return c
}

function profileDegrees(education: string): Set<string> {
  const found = new Set<string>()
  for (const m of education.matchAll(DEGREE)) found.add(degreeGroup(m[1]))
  for (const m of education.matchAll(new RegExp(DEGREE_LEVEL.source, "giu"))) {
    found.add(degreeGroup(m[1] ?? m[2]))
  }
  return found
}

// Seniority words only a profile role can make true. The target job title does
// not: "applying for the Senior Backend Engineer role" is fine, "Currently
// Senior Backend Engineer at Aperture" is not.
const SENIORITY =
  /(?<![\p{L}])(senior|principal|staff|head|director|chief|architect|executive|vp|lead(?= +(?:engineer|developer|architect|designer|analyst|consultant|programmer)))(?![\p{L}])/giu

// Things a person can only claim if the profile says so. Matched by stem.
const CLAIM_STEMS = [
  "certif",
  "summa",
  "magna",
  "honour",
  "honor",
  "distinction",
  "scholarship",
  "award",
  "winner",
  "hackathon",
  "patent",
  "publish",
  "publication",
  "speaker",
  "keynote",
  "promot",
  "maintainer",
  "founder",
  "cofounder",
  "founded",
  "mentor",
  "graduat",
  "alumn",
]

function claimIssues(
  text: string,
  ctx: Context,
  titleSpans: [number, number][],
): string[] {
  const { corpus } = ctx
  const issues: string[] = []
  const add = (message: string) => {
    if (!issues.includes(message)) issues.push(message)
  }
  const profileWords = [...corpus.words]

  for (const m of text.matchAll(SENIORITY)) {
    const at = m.index ?? 0
    const inTitle = titleSpans.some(([s, e]) => at >= s && at < e)
    if (!inTitle && !corpus.words.has(m[1].toLowerCase())) {
      add(`"${m[1]}" is a seniority the profile does not show`)
    }
  }

  const lowerText = text.toLowerCase()
  if (lowerText.includes("cum laude") && !corpus.lower.includes("cum laude")) {
    add(`"cum laude" is not in the profile`)
  }
  for (const word of new Set(wordsIn(text).map((w) => w.toLowerCase()))) {
    const stem = CLAIM_STEMS.find((s) => word.startsWith(s))
    const isWon = word === "won"
    if (!stem && !isWon) continue
    if (stem === "graduat" && corpus.graduated) continue
    const known = isWon
      ? corpus.words.has("won")
      : profileWords.some((w) => w.startsWith(stem as string))
    if (!known) add(`"${word}" is not in the profile`)
  }
  return issues
}

// Spans of the text where the target job title is written as a role being
// applied for ("the Senior Backend Engineer role").
function titleSpansIn(
  text: string,
  allowedWords: string[],
): [number, number][] {
  const spans: [number, number][] = []
  const lower = text.toLowerCase()
  for (const phrase of allowedWords) {
    const p = phrase.toLowerCase().trim()
    if (!p) continue
    for (
      let i = lower.indexOf(p);
      i !== -1;
      i = lower.indexOf(p, i + p.length)
    ) {
      const after = lower.slice(i + p.length, i + p.length + 20)
      if (/^\s*(role|position|opening|job|vacancy|post)\b/.test(after)) {
        spans.push([i, i + p.length])
      }
    }
  }
  return spans
}

function nameIssues(
  text: string,
  ctx: Context,
  allowedPhrases: string,
  flagged: Set<string>,
): string[] {
  const { corpus } = ctx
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
    if (startsSentence(text, m.index ?? 0)) words.shift()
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
      words.every((w) => isKnown(w, ctx))
    ) {
      continue
    }
    flag(lower, `"${phrase}" is not in the profile`)
  }

  // An employer or school named after at, for, from or joined.
  for (const m of text.matchAll(CUE)) {
    const word = tidy(m[1])
    if (COMMON_WORDS.has(word.toLowerCase()) || isKnown(word, ctx)) continue
    flag(word.toLowerCase(), `"${word}" is not in the profile`)
  }

  // (c) a degree or school the profile's Education does not have.
  const have = profileDegrees(corpus.education)
  const checkDegree = (claim: string, at: number, length: number) => {
    if (!have.has(degreeGroup(claim))) {
      flag(
        `degree:${degreeGroup(claim)}`,
        `"${claim}" is not in the profile's education`,
      )
      return
    }
    const field = DEGREE_FIELD.exec(text.slice(at + length))?.[1]
    const wanted = field?.trim().toLowerCase()
    if (
      wanted &&
      corpus.fields.length > 0 &&
      !corpus.fields.some((f) => f.includes(wanted) || wanted.includes(f))
    ) {
      flag(
        `field:${wanted}`,
        `"${claim} in ${field?.trim()}" is not in the profile's education`,
      )
    }
  }
  for (const m of text.matchAll(DEGREE))
    checkDegree(m[1], m.index ?? 0, m[0].length)
  for (const m of text.matchAll(DEGREE_LEVEL)) {
    const claim = (m[1] ?? m[2]) as string
    checkDegree(claim, m.index ?? 0, m[0].length)
  }
  for (const m of text.matchAll(DEGREE_OF)) {
    const phrase = `${m[1]} of ${m[2]}`.toLowerCase()
    if (!corpus.education.includes(phrase)) {
      flag(
        `of:${phrase}`,
        `"${m[1]} of ${m[2]}" is not in the profile's education`,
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
  rawText: string,
  corpus: Corpus,
  jobDescription: string,
  allowedWords: string[],
  opts: GroundingOptions = {},
): string[] {
  if (rawText.length > MAX_GROUNDING_CHARS) {
    return [
      `input too long: ${rawText.length} characters, the limit is ${MAX_GROUNDING_CHARS}`,
    ]
  }
  // The posting is context: only its first part is read, so a posting of any
  // length costs no more than one at the cap. (Nothing is rejected for it.)
  return scanGrounding(
    rawText,
    corpus,
    jobDescription.slice(0, MAX_GROUNDING_CHARS),
    allowedWords,
    opts,
  )
}

// The scan itself, without the cap. Exported only so a test can time it on
// texts far past the cap, where a scan that grows with the square of the
// length takes seconds; the product always goes through groundingIssues.
export function scanGrounding(
  rawText: string,
  corpus: Corpus,
  jobDescription: string,
  allowedWords: string[],
  opts: GroundingOptions = {},
): string[] {
  const text = normalizeText(rawText)
  const posting = normalizeText(jobDescription)
  const now = opts.now ?? new Date()
  const allowedClean = allowedWords.map((w) => normalizeText(w))

  const postingWords = new Set(wordsIn(posting).map((w) => w.toLowerCase()))
  const ctx: Context = {
    corpus,
    allowed: new Set(allowedClean.flatMap(wordsIn).map((w) => w.toLowerCase())),
    // A place, language or demonym is known only when the posting names it.
    places: new Set(POSTING_PLACE_WORDS.filter((w) => postingWords.has(w))),
    common: new Set([
      ...COMMON_CAPITALISED,
      ...ALLOWED_PHRASES.flatMap((p) => p.split(" ")),
      ...DEGREE_WORDS,
    ]),
  }
  const allowedPhrases = allowedClean.map((w) => w.toLowerCase()).join("\n")
  const flagged = new Set<string>()
  const issues: string[] = []

  // Lookalike letters: a word that mixes alphabets is never a known word.
  for (const m of text.matchAll(/[\p{L}\p{M}]+/gu)) {
    if (mixesAlphabets(m[0]) && !flagged.has(m[0])) {
      flagged.add(m[0])
      flagged.add(m[0].toLowerCase())
      issues.push(`"${m[0]}" mixes alphabets`)
    }
  }

  issues.push(...numberIssues(text, corpus, now))

  // (a) a technology the profile does not list, and any other capitalised word
  // inside a sentence that the profile, the allowed names and the common
  // vocabulary do not know.
  for (const { word, key, initial } of mentions(text)) {
    if (flagged.has(key) || isKnown(word, ctx)) continue
    const tooShort = word.length < 2 && !/[+#]/.test(word)
    if (tooShort || COMMON_WORDS.has(key)) continue
    if (isTechClaim(word, initial)) {
      flagged.add(key)
      issues.push(`"${word}" is not in the profile`)
    } else if (!initial && (startsUpper(word) || /[a-z][A-Z]/.test(word))) {
      flagged.add(key)
      issues.push(`"${word}" is not in the profile`)
    }
  }

  issues.push(...nameIssues(text, ctx, allowedPhrases, flagged))
  issues.push(...claimIssues(text, ctx, titleSpansIn(text, allowedClean)))
  return [...new Set(issues)]
}

// Issues for numbers (with their unit and suffix), years of experience,
// technologies, names, degrees, schools and claims that the profile does not
// support. `allowed` holds words that belong to the posting itself (the company
// and the job title).
export function checkGrounding(
  text: string,
  snapshot: ProfileSnapshot,
  jobDescription: string,
  allowed: string[] = [],
  opts: GroundingOptions = {},
): string[] {
  return groundingIssues(
    text,
    profileCorpus(snapshot),
    jobDescription,
    allowed,
    opts,
  )
}
