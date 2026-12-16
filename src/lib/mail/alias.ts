// The per-application alias: Tailr gives every packet an address of the form
// <mailbox local part>+<application id>@<mailbox domain>, and a reply that was
// sent to it names the packet. Addresses come from mail headers, so they are
// untrusted: only a plain address with a plain id is accepted.

const MAX_ADDRESSES = 50
const MAX_ADDRESS_CHARS = 320
// A header can hold a whole list of addresses in one string.
const MAX_LIST_CHARS = 20_000
const ID = /^[a-z0-9]{1,64}$/
// Whitespace, control and format characters (zero-width, bidi) and the
// characters that separate or quote addresses.
const NOT_PLAIN = /[\s\p{Cc}\p{Cf}<>",;]/u

// "Name <a@b>" or "a@b" -> "a@b"; anything else null.
function plainAddress(raw: unknown): { local: string; domain: string } | null {
  if (typeof raw !== "string") return null
  const text = raw.trim()
  if (!text || text.length > MAX_ADDRESS_CHARS) return null
  const angled = /<([^<>]*)>$/.exec(text)
  const address = (angled ? angled[1] : text).trim()
  if (!address || NOT_PLAIN.test(address)) return null
  const parts = address.split("@")
  if (parts.length !== 2 || !parts[0] || !parts[1]) return null
  return { local: parts[0].toLowerCase(), domain: parts[1].toLowerCase() }
}

// Splits "a@b.com, Name <c@d.com>" into its addresses. A comma or a semicolon
// inside a quoted name or an angle bracket does not split.
function splitList(text: string): string[] {
  const parts: string[] = []
  let current = ""
  let quoted = false
  let angled = false
  for (const ch of text.slice(0, MAX_LIST_CHARS)) {
    if (ch === '"') quoted = !quoted
    else if (!quoted && ch === "<") angled = true
    else if (!quoted && ch === ">") angled = false
    if ((ch === "," || ch === ";") && !quoted && !angled) {
      parts.push(current)
      current = ""
      if (parts.length >= MAX_ADDRESSES) return parts
    } else {
      current += ch
    }
  }
  parts.push(current)
  return parts
}

// The id of the first address of the form <local>+<id>@<domain> whose local part
// and domain are the mailbox's (case-insensitive). The id has letters and
// digits only (Tailr's own ids are 16 hex characters; a cuid fits too) and comes
// back in lower case. The addresses may be a list with one address per element
// (what a mail parser gives), a single string, or a header string that holds
// several addresses.
export function applicationIdFromAddresses(
  addrs: string[] | string,
  mailbox: string,
): string | null {
  const box = plainAddress(mailbox)
  // A mailbox that already has a plus is a configuration error: no alias.
  if (!box || box.local.includes("+")) return null
  const prefix = `${box.local}+`
  const elements = Array.isArray(addrs) ? addrs : [addrs]
  let seen = 0
  for (const element of elements.slice(0, MAX_ADDRESSES)) {
    if (typeof element !== "string") continue
    for (const raw of splitList(element)) {
      if (++seen > MAX_ADDRESSES) return null
      const address = plainAddress(raw)
      if (!address || address.domain !== box.domain) continue
      if (!address.local.startsWith(prefix)) continue
      const id = address.local.slice(prefix.length)
      if (ID.test(id)) return id
    }
  }
  return null
}
