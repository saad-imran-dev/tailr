import { applicationIdFromAddresses } from "./alias"

const MAX_FIELD_CHARS = 300
const MIN_COMPANY_CHARS = 3

// Words a company name ends with that a sender often leaves out.
const LEGAL_SUFFIXES = new Set(
  `inc incorporated ltd limited llc llp plc corp corporation co company gmbh ag
  srl spa sa bv nv oy ab as pty`.split(/\s+/),
)

const plain = (text: unknown) =>
  (typeof text === "string" ? text.slice(0, MAX_FIELD_CHARS) : "")
    .normalize("NFKC")
    .replace(/\p{Cf}/gu, "")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase()

const escapeRegex = (text: string) =>
  text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")

// The names a mail may use for a company: the full name, and the name without
// its legal suffix ("Northwind Logistics Srl" -> "northwind logistics"). A name
// that is only a suffix has none, and a name shorter than three characters is
// too easy to find in anything.
function names(company: string): string[] {
  const full = plain(company)
  const tokens = full.split(" ").filter(Boolean)
  if (
    tokens.length === 0 ||
    tokens.every((t) => LEGAL_SUFFIXES.has(t.replace(/\.$/, "")))
  ) {
    return []
  }
  const stripped = [...tokens]
  while (
    stripped.length > 1 &&
    LEGAL_SUFFIXES.has(stripped[stripped.length - 1].replace(/\.$/, ""))
  ) {
    stripped.pop()
  }
  return [...new Set([full, stripped.join(" ")])].filter(
    (n) => n.length >= MIN_COMPANY_CHARS,
  )
}

// The packet a mail belongs to. The alias is the sure way (the address the mail
// was sent to names the packet, and the id must be one of the packets). Without
// it, a company named in the sender or the subject counts when exactly one
// packet is for that company; anything less certain is "none".
export function matchApplication(
  m: { from: string; subject: string; addrs: string[] },
  apps: { id: string; company: string }[],
  mailbox: string,
): { applicationId: string | null; how: "alias" | "company" | "none" } {
  const id = applicationIdFromAddresses(m.addrs, mailbox)
  if (id && apps.some((a) => a.id === id)) {
    return { applicationId: id, how: "alias" }
  }

  const haystack = `${plain(m.from)}\n${plain(m.subject)}`
  const hits = apps.filter((a) =>
    names(a.company).some((name) =>
      new RegExp(
        `(?<![\\p{L}\\p{N}])${escapeRegex(name).replace(/ /g, "\\s+")}(?![\\p{L}\\p{N}])`,
        "u",
      ).test(haystack),
    ),
  )
  return hits.length === 1
    ? { applicationId: hits[0].id, how: "company" }
    : { applicationId: null, how: "none" }
}
