import { parse } from "csv-parse/sync"
import JSZip from "jszip"

export type ParsedLinkedIn = {
  summary: string | null
  location: string | null
  positions: {
    company: string
    role: string
    location: string | null
    startDate: Date
    endDate: Date | null
    description: string | null
  }[]
  education: {
    institution: string
    degree: string
    startDate: Date | null
    endDate: Date | null
  }[]
  skills: string[]
  certifications: {
    name: string
    issuer: string | null
    date: Date | null
    url: string | null
  }[]
  languages: { name: string; proficiency: string | null }[]
}

const MAX_ZIP_BYTES = 50 * 1024 * 1024
const MAX_CSV_BYTES = 20 * 1024 * 1024
const MAX_ENTRIES = 10_000

const FILES = [
  "Profile.csv",
  "Positions.csv",
  "Education.csv",
  "Skills.csv",
  "Certifications.csv",
  "Languages.csv",
] as const
type FileName = (typeof FILES)[number]

const MONTHS: Record<string, number> = {}
;[
  ["jan", "january"],
  ["feb", "february"],
  ["mar", "march"],
  ["apr", "april"],
  ["may", "may"],
  ["jun", "june"],
  ["jul", "july"],
  ["aug", "august"],
  ["sep", "september", "sept"],
  ["oct", "october"],
  ["nov", "november"],
  ["dec", "december"],
].forEach((names, month) => {
  for (const n of names) MONTHS[n] = month
})

function utcDate(year: number, month: number, day: number): Date | null {
  if (year < 1900 || year > 2100) return null
  const d = new Date(Date.UTC(year, month, day))
  // Rejects overflow such as "Feb 30": the date must round-trip.
  return d.getUTCFullYear() === year &&
    d.getUTCMonth() === month &&
    d.getUTCDate() === day
    ? d
    : null
}

export function parseLinkedInDate(s: string): Date | null {
  const text = s.trim()
  if (!text) return null

  let m = /^(\d{4})$/.exec(text)
  if (m) return utcDate(Number(m[1]), 0, 1)

  m = /^(\d{4})-(\d{2})(?:-(\d{2}))?$/.exec(text)
  if (m) return utcDate(Number(m[1]), Number(m[2]) - 1, m[3] ? Number(m[3]) : 1)

  m = /^([A-Za-z]+)\.?\s+(\d{4})$/.exec(text)
  if (m) {
    const month = MONTHS[m[1].toLowerCase()]
    return month === undefined ? null : utcDate(Number(m[2]), month, 1)
  }

  m = /^([A-Za-z]+)\.?\s+(\d{1,2}),?\s+(\d{4})$/.exec(text)
  if (m) {
    const month = MONTHS[m[1].toLowerCase()]
    return month === undefined
      ? null
      : utcDate(Number(m[3]), month, Number(m[2]))
  }
  return null
}

type Row = Record<string, string | undefined>

const cell = (row: Row, key: string): string => (row[key] ?? "").trim()
const orNull = (v: string): string | null => (v === "" ? null : v)

async function readEntries(buf: Buffer): Promise<Map<FileName, string>> {
  if (buf.length > MAX_ZIP_BYTES) throw new Error("The ZIP file is too large")

  let zip: JSZip
  try {
    zip = await JSZip.loadAsync(buf)
  } catch {
    throw new Error("The file is not a valid ZIP archive")
  }
  if (Object.keys(zip.files).length > MAX_ENTRIES) {
    throw new Error("The ZIP archive has too many files")
  }

  // Match by file name wherever it sits in the archive, ignoring macOS metadata.
  const found = new Map<FileName, { entry: JSZip.JSZipObject; depth: number }>()
  for (const entry of Object.values(zip.files)) {
    if (entry.dir || entry.name.startsWith("__MACOSX/")) continue
    const parts = entry.name.split("/")
    const base = parts[parts.length - 1]
    if (base.startsWith("._")) continue
    const known = FILES.find((f) => f.toLowerCase() === base.toLowerCase())
    if (!known) continue
    const existing = found.get(known)
    if (!existing || parts.length < existing.depth) {
      found.set(known, { entry, depth: parts.length })
    }
  }

  const out = new Map<FileName, string>()
  for (const [name, { entry }] of found) {
    // The declared size comes from the archive header; check the real one too.
    const declared = (
      entry as unknown as { _data?: { uncompressedSize?: number } }
    )._data?.uncompressedSize
    if (typeof declared === "number" && declared > MAX_CSV_BYTES) {
      throw new Error(`${name} is too large`)
    }
    const text = await entry.async("string")
    if (text.length > MAX_CSV_BYTES) throw new Error(`${name} is too large`)
    out.set(name, text)
  }
  return out
}

// Errors name the file and the parser's error code, never the row content.
function readCsv(files: Map<FileName, string>, name: FileName): Row[] {
  const text = files.get(name)
  if (text === undefined) return []
  try {
    return parse(text, {
      bom: true,
      columns: (header: string[]) => header.map((h) => h.trim()),
      relax_column_count: true,
      relax_quotes: true,
      skip_empty_lines: true,
    }) as Row[]
  } catch (err) {
    const code = (err as { code?: string }).code
    throw new Error(`Could not read ${name}${code ? ` (${code})` : ""}`)
  }
}

export async function parseLinkedInZip(buf: Buffer): Promise<ParsedLinkedIn> {
  const files = await readEntries(buf)
  if (files.size === 0) {
    throw new Error(
      "This ZIP does not look like a LinkedIn data export (no Profile.csv, Positions.csv or similar)",
    )
  }

  const profile = readCsv(files, "Profile.csv")[0]

  const positions: ParsedLinkedIn["positions"] = []
  for (const row of readCsv(files, "Positions.csv")) {
    const company = cell(row, "Company Name")
    const role = cell(row, "Title")
    const startDate = parseLinkedInDate(cell(row, "Started On"))
    if ((!company && !role) || !startDate) continue
    positions.push({
      company,
      role,
      location: orNull(cell(row, "Location")),
      startDate,
      endDate: parseLinkedInDate(cell(row, "Finished On")),
      description: orNull(cell(row, "Description").replace(/\r\n?/g, "\n")),
    })
  }

  const education: ParsedLinkedIn["education"] = []
  for (const row of readCsv(files, "Education.csv")) {
    const institution = cell(row, "School Name")
    if (!institution) continue
    education.push({
      institution,
      degree: cell(row, "Degree Name"),
      startDate: parseLinkedInDate(cell(row, "Start Date")),
      endDate: parseLinkedInDate(cell(row, "End Date")),
    })
  }

  const seen = new Set<string>()
  const skills: string[] = []
  for (const row of readCsv(files, "Skills.csv")) {
    const name = cell(row, "Name")
    if (!name || seen.has(name.toLowerCase())) continue
    seen.add(name.toLowerCase())
    skills.push(name)
  }

  const certifications: ParsedLinkedIn["certifications"] = []
  for (const row of readCsv(files, "Certifications.csv")) {
    const name = cell(row, "Name")
    if (!name) continue
    const url = cell(row, "Url")
    certifications.push({
      name,
      issuer: orNull(cell(row, "Authority")),
      date: parseLinkedInDate(cell(row, "Started On")),
      url: /^https?:\/\//i.test(url) ? url : null,
    })
  }

  const languages: ParsedLinkedIn["languages"] = []
  for (const row of readCsv(files, "Languages.csv")) {
    const name = cell(row, "Name")
    if (!name) continue
    languages.push({ name, proficiency: orNull(cell(row, "Proficiency")) })
  }

  return {
    summary: profile
      ? orNull(cell(profile, "Summary").replace(/\r\n?/g, "\n"))
      : null,
    location: profile ? orNull(cell(profile, "Geo Location")) : null,
    positions,
    education,
    skills,
    certifications,
    languages,
  }
}
