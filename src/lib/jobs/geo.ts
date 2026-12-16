// A small table of countries, with their English and local names, and of main
// cities and regions (also in local spellings), mapping text to ISO country
// codes. It exists so the location filter can read "Roma", "Italia", "Lazio" or
// "München" as well as "Rome", "Italy" and "Munich". It is not exhaustive: text
// the table does not know is simply unrecognised, and callers treat that as
// "cannot tell", never as a reason to reject.

// Lower-case, accent-free text ("Zürich" and "ZURICH" are the same).
export const fold = (s: string) =>
  s.normalize("NFKD").replace(/\p{M}/gu, "").replace(/ß/g, "ss").toLowerCase()

// Folded text as space-separated words: the form every match runs on.
export const words = (s: string) =>
  fold(s)
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim()

type Entry = { name: string; code: string }

const COUNTRY_NAMES: Record<string, string[]> = {
  IT: ["italy", "italia"],
  DE: ["germany", "deutschland"],
  NL: ["netherlands", "nederland", "holland"],
  ES: ["spain", "espana"],
  IE: ["ireland", "eire"],
  FR: ["france"],
  PT: ["portugal"],
  AT: ["austria", "osterreich", "oesterreich"],
  BE: ["belgium", "belgique", "belgie"],
  PL: ["poland", "polska"],
  CH: ["switzerland", "schweiz", "suisse", "svizzera"],
  GB: [
    "united kingdom",
    "great britain",
    "uk",
    "england",
    "scotland",
    "wales",
    "northern ireland",
  ],
  US: ["united states", "united states of america", "usa"],
  LU: ["luxembourg"],
  DK: ["denmark", "danmark"],
  SE: ["sweden", "sverige"],
  NO: ["norway", "norge"],
  FI: ["finland", "suomi"],
  CZ: ["czech republic", "czechia"],
  RO: ["romania"],
  GR: ["greece"],
  CA: ["canada"],
  AU: ["australia"],
  IN: ["india"],
}

const PLACE_NAMES: Record<string, string[]> = {
  IT: [
    "milan",
    "milano",
    "rome",
    "roma",
    "turin",
    "torino",
    "naples",
    "napoli",
    "florence",
    "firenze",
    "bologna",
    "genoa",
    "genova",
    "venice",
    "venezia",
    "verona",
    "padua",
    "padova",
    "trieste",
    "bari",
    "palermo",
    "catania",
    "pisa",
    "bergamo",
    "brescia",
    "parma",
    "modena",
    "trento",
    "cagliari",
    "lombardy",
    "lombardia",
    "lazio",
    "piedmont",
    "piemonte",
    "tuscany",
    "toscana",
    "veneto",
    "emilia romagna",
    "campania",
    "sicily",
    "sicilia",
    "puglia",
    "liguria",
    "sardinia",
    "sardegna",
    "friuli",
    "trentino",
  ],
  DE: [
    "berlin",
    "munich",
    "munchen",
    "muenchen",
    "cologne",
    "koln",
    "koeln",
    "hamburg",
    "frankfurt",
    "stuttgart",
    "dusseldorf",
    "duesseldorf",
    "leipzig",
    "dresden",
    "nuremberg",
    "nurnberg",
    "hannover",
    "bremen",
    "bavaria",
    "bayern",
  ],
  AT: ["vienna", "wien", "graz", "salzburg", "linz", "innsbruck"],
  NL: [
    "amsterdam",
    "rotterdam",
    "the hague",
    "den haag",
    "utrecht",
    "eindhoven",
  ],
  ES: [
    "madrid",
    "barcelona",
    "valencia",
    "seville",
    "sevilla",
    "malaga",
    "bilbao",
  ],
  IE: ["dublin", "cork", "galway", "limerick"],
  FR: ["paris", "lyon", "marseille", "toulouse"],
  PT: ["lisbon", "lisboa", "porto"],
  BE: ["brussels", "bruxelles", "antwerp", "antwerpen"],
  PL: ["warsaw", "warszawa", "krakow", "wroclaw", "gdansk"],
  CH: ["zurich", "zuerich", "geneva", "geneve", "basel"],
  GB: [
    "london",
    "manchester",
    "edinburgh",
    "glasgow",
    "birmingham",
    "leeds",
    "bristol",
    "cambridge",
  ],
  US: [
    "new york",
    "san francisco",
    "seattle",
    "austin",
    "boston",
    "chicago",
    "los angeles",
    "san jose",
    "denver",
    "atlanta",
    "california",
    "texas",
    "new jersey",
  ],
  CA: ["toronto", "vancouver", "montreal"],
  IN: ["bangalore", "bengaluru", "mumbai", "delhi", "hyderabad", "pune"],
  AU: ["sydney", "melbourne"],
}

// Two-letter codes are only read in capitals: "IT" is Italy, "it" is a word.
const CODE_WORDS = [
  "IT",
  "DE",
  "NL",
  "ES",
  "IE",
  "FR",
  "PT",
  "AT",
  "BE",
  "PL",
  "CH",
  "GB",
  "US",
]
const CODE_RE = new RegExp(
  `(?<![A-Za-z])(${CODE_WORDS.join("|")})(?![A-Za-z])`,
  "g",
)

// Longest phrases first, so "northern ireland" is read before "ireland".
const ENTRIES: Entry[] = [
  ...Object.entries(COUNTRY_NAMES),
  ...Object.entries(PLACE_NAMES),
]
  .flatMap(([code, names]) =>
    names.map((name) => ({ name: words(name), code })),
  )
  .sort(
    (a, b) =>
      b.name.split(" ").length - a.name.split(" ").length ||
      b.name.length - a.name.length,
  )

const BROAD = new Set([
  "europe",
  "eu",
  "emea",
  "worldwide",
  "anywhere",
  "global",
])

// Country codes the text names, by country, city or region, in English or a
// local language ("Roma", "Lazio" and "Italia" are all Italy).
export function countriesIn(text: string): Set<string> {
  const found = new Set<string>()
  for (const m of text.matchAll(CODE_RE)) found.add(m[1])

  let padded = ` ${words(text)} `
  if (padded.trim() === "") return found
  for (const { name, code } of ENTRIES) {
    const needle = ` ${name} `
    let at = padded.indexOf(needle)
    while (at !== -1) {
      found.add(code)
      // Consume the phrase (keep one space) so a shorter name cannot match inside it.
      padded = `${padded.slice(0, at)} ${padded.slice(at + needle.length)}`
      at = padded.indexOf(needle)
    }
  }
  return found
}

// "Europe", "EU", "EMEA", "Worldwide", "Anywhere", "Global": no single country.
export function hasBroadScope(text: string): boolean {
  return words(text)
    .split(" ")
    .some((w) => BROAD.has(w))
}

// The country codes a list of profile places (countries or cities) stands for.
export function placeCodes(terms: string[]): Set<string> {
  const codes = new Set<string>()
  for (const term of terms) {
    if (term.trim()) for (const c of countriesIn(term)) codes.add(c)
  }
  return codes
}

// Whether any term appears in the text as whole words ("Stezzano" in
// "Stezzano, LOM, Italy"), for places the table does not know.
export function placeMatches(text: string, terms: string[]): boolean {
  const padded = ` ${words(text)} `
  return terms.some((t) => {
    const w = words(t)
    return w !== "" && padded.includes(` ${w} `)
  })
}

const isRemoteText = (text: string) => fold(text).includes("remote")
const firstPart = (text: string) => words(text.split(",")[0])

// Two postings of the same job are the same posting only if their places agree:
// the same country or city, or one place is unknown or remote. The same title
// at the same company in Berlin and in Milan are two jobs.
export function locationsAgree(
  a: string | null,
  b: string | null,
  remoteA: boolean | null,
  remoteB: boolean | null,
): boolean {
  const textA = a ?? ""
  const textB = b ?? ""
  if (!textA.trim() || !textB.trim()) return true
  if (remoteA === true || remoteB === true) return true
  if (isRemoteText(textA) || isRemoteText(textB)) return true

  const countriesA = countriesIn(textA)
  const countriesB = countriesIn(textB)
  if (countriesA.size > 0 && countriesB.size > 0) {
    return [...countriesA].some((c) => countriesB.has(c))
  }
  return firstPart(textA) !== "" && firstPart(textA) === firstPart(textB)
}

// What the sidecar calls a country for Indeed (lower-case letters only).
const INDEED_COUNTRY: Record<string, string> = {
  IT: "italy",
  DE: "germany",
  NL: "netherlands",
  ES: "spain",
  IE: "ireland",
  FR: "france",
  PT: "portugal",
  AT: "austria",
  BE: "belgium",
  PL: "poland",
  CH: "switzerland",
  GB: "united kingdom",
  US: "usa",
  LU: "luxembourg",
  DK: "denmark",
  SE: "sweden",
  NO: "norway",
  FI: "finland",
  CZ: "czech republic",
  RO: "romania",
  GR: "greece",
  CA: "canada",
  AU: "australia",
  IN: "india",
}

export const indeedCountry = (code: string): string | undefined =>
  INDEED_COUNTRY[code]
