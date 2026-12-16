// The per-application alias: Tailr gives every packet an address of the form
// <mailbox local part>+<application id>@<mailbox domain>, and a reply that was
// sent to it names the packet. Addresses come from mail headers, so they are
// untrusted: only a plain address with a plain id is accepted.

const MAX_ADDRESSES = 50
const MAX_ADDRESS_CHARS = 320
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

// The id of the first address of the form <local>+<id>@<domain> whose local part
// and domain are the mailbox's (case-insensitive). The id has letters and
// digits only (Tailr's own ids are 16 hex characters; a cuid fits too) and comes
// back in lower case.
export function applicationIdFromAddresses(
  addrs: string[],
  mailbox: string,
): string | null {
  const box = plainAddress(mailbox)
  // A mailbox that already has a plus is a configuration error: no alias.
  if (!box || box.local.includes("+")) return null
  const prefix = `${box.local}+`
  for (const raw of (Array.isArray(addrs) ? addrs : []).slice(
    0,
    MAX_ADDRESSES,
  )) {
    const address = plainAddress(raw)
    if (!address || address.domain !== box.domain) continue
    if (!address.local.startsWith(prefix)) continue
    const id = address.local.slice(prefix.length)
    if (ID.test(id)) return id
  }
  return null
}
