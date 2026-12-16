import { ImapFlow } from "imapflow"
import { type ParsedMail, simpleParser } from "mailparser"

// The only file that talks to a mailbox. It reads, and nothing else: the
// mailbox is opened read-only, the message source is fetched with BODY.PEEK (what
// imapflow always does), and no command that changes a mailbox is ever called.
// Everything that comes back is untrusted text from outside and is cut down here
// before anything else sees it. The password comes from the environment given to
// imapSource and goes to the client and nowhere else: not into an error, a log
// line or the database. A failure is a code, never the server's own words (they
// can echo the user name).

export const IMAP_LIMITS = {
  // Per folder and per run. The rest is read in the next run.
  maxMessages: 100,
  maxMessageBytes: 1_000_000,
  // The part of an HTML body that is looked at, and the text that is kept.
  maxHtmlChars: 200_000,
  maxTextChars: 20_000,
  maxAddresses: 50,
  connectionTimeoutMs: 15_000,
  greetingTimeoutMs: 15_000,
  socketTimeoutMs: 30_000,
  // One folder read, from connecting to logging out.
  operationTimeoutMs: 60_000,
}

export class MailError extends Error {
  readonly code: string
  // The message is a fixed text or the code itself: never anything the server
  // or a mail said.
  constructor(code: string, message?: string) {
    super(message ?? code)
    this.name = "MailError"
    this.code = code
  }
}

export type RawMail = {
  uid: number
  messageId: string
  receivedAt: Date
  from: string
  to: string[]
  subject: string
  text: string
}

export type FetchResult = {
  uidValidity: string
  mails: RawMail[]
  // Messages that were not used, by a code (never by their content).
  skipped: { uid: number; code: string }[]
  // The highest UID looked at, skipped ones included: the next cursor.
  lastUid: number
  // More messages were waiting than one run takes.
  more: boolean
}

export interface MailSource {
  folders(): string[]
  uidValidity(folder: string): Promise<string>
  fetchSince(folder: string, lastUid: number): Promise<FetchResult>
}

// ------------------------------------------------------------ parsing

const ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  "#39": "'",
  nbsp: " ",
}
const BLOCKED = new Set(["script", "style", "head"])

// HTML to plain text in one pass, with no regular expression over the markup
// (hostile input cannot make it slow): tags, comments and the content of
// script, style and head are dropped. The result is only ever shown as text.
export function htmlToText(html: string, limits = IMAP_LIMITS): string {
  const s = html.slice(0, limits.maxHtmlChars)
  const lower = s.toLowerCase()
  let out = ""
  let i = 0
  while (i < s.length && out.length < limits.maxTextChars * 4) {
    const lt = s.indexOf("<", i)
    if (lt === -1) {
      out += s.slice(i)
      break
    }
    out += s.slice(i, lt)
    if (s.startsWith("<!--", lt)) {
      const end = s.indexOf("-->", lt + 4)
      i = end === -1 ? s.length : end + 3
      out += " "
      continue
    }
    const name = /^<(\/?)([a-z][a-z0-9]*)/.exec(lower.slice(lt, lt + 24))
    if (name && !name[1] && BLOCKED.has(name[2])) {
      const close = lower.indexOf(`</${name[2]}`, lt)
      const gt = close === -1 ? -1 : s.indexOf(">", close)
      i = gt === -1 ? s.length : gt + 1
      out += " "
      continue
    }
    const gt = s.indexOf(">", lt)
    // No ">" after this point means none later either: the rest is not a tag.
    i = gt === -1 ? s.length : gt + 1
    out += " "
  }
  return out
    .replace(
      /&(amp|lt|gt|quot|#39|nbsp);/gi,
      (_m, e: string) => ENTITIES[e.toLowerCase()],
    )
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, limits.maxTextChars)
}

export type ParsedMessage = {
  messageId: string
  from: string
  to: string[]
  subject: string
  date: Date | undefined
  text: string
}

type AddressLike = { value?: { address?: string }[] }

// The addresses in a header value, whatever shape the parser gave it: one
// element per address (a whole string is kept as one element: the alias parser
// splits header lists itself).
function addressesOf(value: unknown): string[] {
  if (value === undefined || value === null) return []
  if (typeof value === "string") return value ? [value.slice(0, 2000)] : []
  if (Array.isArray(value)) return value.flatMap(addressesOf)
  const list = (value as AddressLike).value
  if (!Array.isArray(list)) return []
  return list
    .map((a) => a?.address)
    .filter((a): a is string => typeof a === "string" && a.length > 0)
}

// One raw message to the few fields used. Attachments are not looked at (the
// parser may hold them in memory, but the message was cut to the size limit
// before it got here, and nothing of them is returned or kept).
export async function parseRawMessage(
  raw: Buffer,
  limits = IMAP_LIMITS,
): Promise<ParsedMessage> {
  const parsed: ParsedMail = await simpleParser(raw, {
    skipHtmlToText: true,
    skipImageLinks: true,
    skipTextToHtml: true,
    skipTextLinks: true,
    maxHtmlLengthToParse: limits.maxHtmlChars,
  })
  const plain = typeof parsed.text === "string" ? parsed.text.trim() : ""
  const text = (
    plain ||
    (typeof parsed.html === "string" ? htmlToText(parsed.html, limits) : "")
  ).slice(0, limits.maxTextChars)
  const to = [
    ...addressesOf(parsed.to),
    ...addressesOf(parsed.cc),
    ...addressesOf(parsed.headers.get("delivered-to")),
    ...addressesOf(parsed.headers.get("x-original-to")),
  ].slice(0, limits.maxAddresses)
  return {
    messageId: (parsed.messageId ?? "").slice(0, 512),
    from: (parsed.from?.text ?? "").slice(0, 500),
    to,
    subject: (parsed.subject ?? "").slice(0, 500),
    date: parsed.date instanceof Date ? parsed.date : undefined,
    text,
  }
}

// ------------------------------------------------------------ the source

type ImapClient = Pick<
  ImapFlow,
  | "connect"
  | "logout"
  | "close"
  | "getMailboxLock"
  | "search"
  | "fetchOne"
  | "on"
> & { mailbox: ImapFlow["mailbox"] }

export type ImapSourceOptions = {
  createClient?: (
    options: ConstructorParameters<typeof ImapFlow>[0],
  ) => ImapClient
  limits?: Partial<typeof IMAP_LIMITS>
  parse?: (raw: Buffer) => Promise<ParsedMessage>
}

// INBOX and one spam folder, by name: nothing else is ever opened.
const SPAM_FOLDER = /^(?:\[(?:gmail|google mail)\]\/)?(?:spam|junk)$/i

function allowedFolders(env: NodeJS.ProcessEnv): string[] {
  const names = (env.IMAP_FOLDERS?.trim() || "INBOX,[Gmail]/Spam")
    .split(",")
    .map((n) => n.trim())
  const ok =
    names.length >= 1 &&
    names.length <= 2 &&
    names.every((n) => n.toUpperCase() === "INBOX" || SPAM_FOLDER.test(n))
  if (!ok) {
    throw new MailError(
      "imap_folder_not_allowed",
      "IMAP_FOLDERS may name INBOX and one spam folder only",
    )
  }
  return names.map((n) => (n.toUpperCase() === "INBOX" ? "INBOX" : n))
}

function readConfig(env: NodeJS.ProcessEnv) {
  for (const name of ["IMAP_HOST", "IMAP_USER", "IMAP_PASSWORD"] as const) {
    if (!env[name]) {
      throw new MailError(
        "imap_env_missing",
        `Set ${name} in .env (see the README, "Mail tracking")`,
      )
    }
  }
  const rawPort = env.IMAP_PORT?.trim() || "993"
  const port = /^\d{1,5}$/.test(rawPort) ? Number(rawPort) : 0
  if (port < 1 || port > 65535) {
    throw new MailError(
      "imap_env_invalid",
      "IMAP_PORT must be a port number such as 993",
    )
  }
  return {
    host: env.IMAP_HOST as string,
    user: env.IMAP_USER as string,
    pass: env.IMAP_PASSWORD as string,
    port,
  }
}

const sleepLimit = <T>(work: Promise<T>, ms: number): Promise<T> =>
  new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new MailError("imap_timeout")), ms)
    work.then(
      (v) => {
        clearTimeout(timer)
        resolve(v)
      },
      (e) => {
        clearTimeout(timer)
        reject(e)
      },
    )
  })

export function imapSource(
  env: NodeJS.ProcessEnv,
  options: ImapSourceOptions = {},
): MailSource {
  const limits = { ...IMAP_LIMITS, ...options.limits }
  const parse = options.parse ?? ((raw: Buffer) => parseRawMessage(raw, limits))
  const createClient =
    options.createClient ?? ((o) => new ImapFlow(o) as unknown as ImapClient)

  // One connection for one folder read: connect, open read-only, work, release,
  // log out. Whatever goes wrong is mapped to a code here.
  async function session<T>(
    folder: string,
    work: (client: ImapClient) => Promise<T>,
  ): Promise<T> {
    if (!allowedFolders(env).includes(folder)) {
      throw new MailError(
        "imap_folder_not_allowed",
        "That folder is not one of the folders Tailr reads",
      )
    }
    const cfg = readConfig(env)
    const client = createClient({
      host: cfg.host,
      port: cfg.port,
      // TLS from the first byte, with the certificate and host name checked:
      // there is no setting that turns the check off.
      secure: true,
      tls: { minVersion: "TLSv1.2" },
      auth: { user: cfg.user, pass: cfg.pass },
      logger: false,
      disableAutoIdle: true,
      connectionTimeout: limits.connectionTimeoutMs,
      greetingTimeout: limits.greetingTimeoutMs,
      socketTimeout: limits.socketTimeoutMs,
    })
    // An unhandled "error" event would end the process, with the server's text.
    client.on("error", () => {})
    let connected = false
    let lock: { release: () => void } | undefined
    let stage = "connect" as "connect" | "open" | "read"
    try {
      return await sleepLimit(
        (async () => {
          await client.connect()
          connected = true
          stage = "open"
          lock = await client.getMailboxLock(folder, { readOnly: true })
          stage = "read"
          return work(client)
        })(),
        limits.operationTimeoutMs,
      )
    } catch (err) {
      if (err instanceof MailError) throw err
      if (stage === "open") throw new MailError("imap_folder_unavailable")
      if (stage === "connect") {
        const e = err as { authenticationFailed?: boolean; code?: string }
        throw new MailError(
          e?.authenticationFailed === true || e?.code === "AUTHENTICATIONFAILED"
            ? "imap_auth_failed"
            : "imap_connect_failed",
        )
      }
      throw new MailError("imap_read_failed")
    } finally {
      try {
        lock?.release()
      } catch {}
      if (connected) {
        await sleepLimit(client.logout(), 2000).catch(() => {})
      }
      try {
        client.close()
      } catch {}
    }
  }

  return {
    folders: () => allowedFolders(env),

    uidValidity: (folder) =>
      session(folder, async (client) => {
        const box = client.mailbox
        return box ? String(box.uidValidity) : ""
      }),

    fetchSince: (folder, lastUid) =>
      session(folder, async (client) => {
        const box = client.mailbox
        const found =
          (await client.search({ uid: `${lastUid + 1}:*` }, { uid: true })) ||
          []
        // "n:*" always includes the newest message, even below n.
        const uids = [...new Set(found)]
          .filter((u) => u > lastUid)
          .sort((a, b) => a - b)
        // The first read of a folder (or after UIDVALIDITY changed) takes the
        // newest messages; after that the oldest first, so none is missed.
        const first = lastUid === 0
        const take = first
          ? uids.slice(-limits.maxMessages)
          : uids.slice(0, limits.maxMessages)
        const result: FetchResult = {
          uidValidity: box ? String(box.uidValidity) : "",
          mails: [],
          skipped: [],
          lastUid: take.length > 0 ? take[take.length - 1] : lastUid,
          more: !first && uids.length > limits.maxMessages,
        }
        for (const uid of take) {
          const message = await client.fetchOne(
            String(uid),
            {
              uid: true,
              size: true,
              internalDate: true,
              // Cut at the limit by the server: a bigger message is never read
              // in full. (The fetch is BODY.PEEK: nothing is marked as seen.)
              source: { maxLength: limits.maxMessageBytes },
            },
            { uid: true },
          )
          if (!message || !Buffer.isBuffer(message.source)) {
            result.skipped.push({ uid, code: "message_unreadable" })
            continue
          }
          if ((message.size ?? 0) > limits.maxMessageBytes) {
            result.skipped.push({ uid, code: "message_too_large" })
            continue
          }
          try {
            const p = await parse(message.source)
            const internal =
              message.internalDate instanceof Date
                ? message.internalDate
                : undefined
            result.mails.push({
              uid,
              // A message with no id gets a key of its own (never a shared one),
              // so it is stored once and a rescan does not store it again.
              messageId:
                p.messageId || `no-id:${folder}:${result.uidValidity}:${uid}`,
              receivedAt: internal ?? p.date ?? new Date(Number.NaN),
              from: p.from,
              to: p.to,
              subject: p.subject,
              text: p.text,
            })
          } catch {
            result.skipped.push({ uid, code: "message_unparsable" })
          }
        }
        return result
      }),
  }
}
