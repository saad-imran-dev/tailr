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
  // One folder read, from connecting to logging out. What was fetched before it
  // runs out is kept (see fetchSince).
  operationTimeoutMs: 60_000,
  // One message: a longer one ends the run there, with what came before it.
  messageTimeoutMs: 15_000,
  // A read starts with this many messages and goes on to maxMessages when that
  // first batch was quick (under quickBatchMs).
  firstBatch: 25,
  quickBatchMs: 10_000,
}

export class MailError extends Error {
  readonly code: string
  // Only for imap_read_failed: the UID the refused messages started at.
  readonly uid?: number
  // The message is a fixed text or the code itself: never anything the server
  // or a mail said.
  constructor(code: string, message?: string, uid?: number) {
    super(message ?? code)
    this.name = "MailError"
    this.code = code
    this.uid = uid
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
  // The message was longer than the limit: only its first part was read.
  truncated?: true
  // The headers say it is an automatic reply or bulk mail.
  auto?: true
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
  // Set when the read stopped early (a timeout, a dropped connection): what came
  // before is returned, and this says why, as a code.
  warning?: string
}

export interface MailSource {
  folders(): string[]
  uidValidity(folder: string): Promise<string>
  // skipUids: messages not to fetch at all (they come back skipped with a code):
  // the sync passes a UID the folder was stopped on twice in a row.
  fetchSince(
    folder: string,
    lastUid: number,
    options?: { skipUids?: number[] },
  ): Promise<FetchResult>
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
  auto: boolean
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
  // Delivered-To and X-Original-To carry the address the mail really came to
  // (the alias): first, so a long To or Cc list cannot push them out.
  const to = [
    ...addressesOf(parsed.headers.get("delivered-to")),
    ...addressesOf(parsed.headers.get("x-original-to")),
    ...addressesOf(parsed.to),
    ...addressesOf(parsed.cc),
  ].slice(0, limits.maxAddresses)
  return {
    messageId: (parsed.messageId ?? "").slice(0, 512),
    from: (parsed.from?.text ?? "").slice(0, 500),
    to,
    subject: (parsed.subject ?? "").slice(0, 500),
    date: parsed.date instanceof Date ? parsed.date : undefined,
    text,
    auto: isAutomatic(parsed),
  }
}

// An automatic reply or bulk mail says so in its headers.
function isAutomatic(parsed: ParsedMail): boolean {
  const h = (name: string) => parsed.headers.get(name)
  const word = (v: unknown) =>
    typeof v === "string" ? v.trim().toLowerCase() : ""
  const submitted = word(h("auto-submitted"))
  return (
    (submitted !== "" && submitted !== "no") ||
    word(h("x-autoreply")) !== "" ||
    word(h("x-autorespond")) !== "" ||
    ["bulk", "list", "junk"].includes(word(h("precedence"))) ||
    // mailparser gathers the List-* headers under "list".
    h("list-unsubscribe") !== undefined ||
    (typeof h("list") === "object" &&
      h("list") !== null &&
      "unsubscribe" in (h("list") as object))
  )
}

// ------------------------------------------------------------ the source

type ImapClient = Pick<
  ImapFlow,
  | "connect"
  | "logout"
  | "close"
  | "getMailboxLock"
  | "search"
  | "fetchAll"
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
// (Localised names such as "Posta indesiderata" are not accepted.)
const SPAM_FOLDER =
  /^(?:\[(?:gmail|google mail)\]\/)?(?:spam|junk|junk e-?mail|bulk)$/i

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

// The settings are valid, or the coded error says which is not: checked before
// the lock is taken and before any connection.
export function checkImapSettings(env: NodeJS.ProcessEnv): void {
  allowedFolders(env)
  readConfig(env)
}

// Certificate problems (the server's certificate was not accepted).
const TLS_CODES = new Set([
  "ERR_TLS_CERT_ALTNAME_INVALID",
  "DEPTH_ZERO_SELF_SIGNED_CERT",
  "SELF_SIGNED_CERT_IN_CHAIN",
  "CERT_HAS_EXPIRED",
  "CERT_NOT_YET_VALID",
  "UNABLE_TO_VERIFY_LEAF_SIGNATURE",
  "UNABLE_TO_GET_ISSUER_CERT",
  "UNABLE_TO_GET_ISSUER_CERT_LOCALLY",
])
const CONNECTION_LOST = new Set([
  "NoConnection",
  "ECONNRESET",
  "EPIPE",
  "ETIMEDOUT",
  "ETIMEOUT",
  "ECONNABORTED",
  "ENOTCONN",
  "EConnectionClosed",
  "StateLogout",
])
// imapflow's own codes for a connection that closed during the connect.
const isConnectionLost = (code: unknown): boolean =>
  typeof code === "string" &&
  (CONNECTION_LOST.has(code) || code.startsWith("ClosedAfterConnect"))
// A refusal the server says is temporary ("NO [UNAVAILABLE] Temporary ...").
const isTransient = (err: unknown): boolean => {
  const e = err as { message?: unknown; responseText?: unknown } | null
  return [e?.message, e?.responseText].some(
    (t) => typeof t === "string" && /\[UNAVAILABLE\]|temporar/i.test(t),
  )
}
// This many refused messages in a row end the read (something is wrong with the
// server, not with the messages).
const MAX_CONSECUTIVE_FAILURES = 3
// A read that stopped early keeps what it has for these.
const PARTIAL_CODES = new Set([
  "imap_timeout",
  "imap_connection_lost",
  "imap_read_failed",
])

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

type ReadState = {
  stopped: boolean
  newestFirst: boolean
  // Refused messages in a row, and the cursor before the first of them.
  failures: number
  lastUidBeforeFailures: number
  // The UID the current streak of refusals started at.
  firstFailedUid: number
  // A connection that dropped on the first message was already tried once on a
  // new connection.
  reconnected: boolean
  droppedOnFirst: boolean
  skipUids: Set<number>
}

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
      // TLS from the first byte, with the certificate and host name checked.
      // rejectUnauthorized is passed explicitly: an explicit option wins over
      // NODE_TLS_REJECT_UNAUTHORIZED in the environment. (STARTTLS-only servers,
      // port 143, are not supported.)
      secure: true,
      tls: { rejectUnauthorized: true, minVersion: "TLSv1.2" },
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
        const code = typeof e?.code === "string" ? e.code : ""
        throw new MailError(
          e?.authenticationFailed === true || code === "AUTHENTICATIONFAILED"
            ? "imap_auth_failed"
            : TLS_CODES.has(code) || code.startsWith("ERR_TLS_CERT")
              ? "imap_tls_failed"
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

    // Reads what is new since the cursor, as it goes: when the time runs out, the
    // connection drops or one message cannot be fetched, what was read before is
    // kept (the result says why and that more is waiting), and the cursor is
    // after the last message that was dealt with. A message the server cannot give
    // is skipped with a code and the read goes on.
    fetchSince: async (folder, lastUid, options) => {
      // A connection that drops on the very first message is tried once more on
      // a new connection before that message is skipped.
      for (let reconnected = false; ; reconnected = true) {
        const out: { state?: ReadState } = {}
        try {
          return await readFolder(
            folder,
            lastUid,
            reconnected,
            options?.skipUids ?? [],
            out,
          )
        } catch (err) {
          if (out.state?.droppedOnFirst && !reconnected) continue
          throw err
        }
      }
    },
  }

  // One read of a folder on one connection. `state` is the caller's, so it can
  // see how the read ended.
  async function readFolder(
    folder: string,
    lastUid: number,
    reconnected: boolean,
    skipUids: number[],
    out: { state?: ReadState },
  ): Promise<FetchResult> {
    const result: FetchResult = {
      uidValidity: "",
      mails: [],
      skipped: [],
      lastUid,
      more: false,
    }
    // Set when this call has given up: a read that is still running in the
    // background (a timeout cannot cancel it) must add nothing afterwards.
    const state: ReadState = {
      stopped: false,
      newestFirst: false,
      failures: 0,
      lastUidBeforeFailures: lastUid,
      firstFailedUid: 0,
      reconnected,
      droppedOnFirst: false,
      skipUids: new Set(skipUids),
    }
    out.state = state
    try {
      await session(folder, async (client) => {
        const box = client.mailbox
        result.uidValidity = box ? String(box.uidValidity) : ""
        const found =
          (await client.search({ uid: `${lastUid + 1}:*` }, { uid: true })) ||
          []
        if (state.stopped) return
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
        result.more = !first && uids.length > take.length
        // The first read goes newest first (the recent mail matters most, and
        // the cursor is the newest UID from the start, so nothing newer than it
        // can be left behind); later reads go upward from the cursor.
        const order = first ? [...take].reverse() : take
        state.newestFirst = first

        let batch = limits.firstBatch
        for (let i = 0; i < order.length && !state.stopped; ) {
          const chunk = order.slice(i, i + batch)
          const started = Date.now()
          // The sizes first, for the whole batch, with no body: a failure here
          // only means they are not known.
          const sizes = new Map<number, { size?: number; date?: Date }>()
          try {
            const rows = await sleepLimit(
              client.fetchAll(
                chunk.join(","),
                { uid: true, size: true, internalDate: true },
                { uid: true },
              ),
              limits.messageTimeoutMs,
            )
            for (const r of rows) {
              sizes.set(r.uid, {
                size: r.size,
                date:
                  r.internalDate instanceof Date ? r.internalDate : undefined,
              })
            }
          } catch {}
          for (const uid of chunk) {
            if (state.stopped) return
            await readOne(client, folder, uid, sizes.get(uid), result, state)
          }
          i += chunk.length
          if (i < order.length && Date.now() - started > limits.quickBatchMs) {
            // A slow batch: stop here, the rest is for the next run.
            result.more = true
            return
          }
          batch = limits.maxMessages
        }
      })
    } catch (err) {
      state.stopped = true
      const done = result.mails.length + result.skipped.length
      if (done > 0 && err instanceof MailError && PARTIAL_CODES.has(err.code)) {
        return { ...tidy(result), more: true, warning: err.code }
      }
      throw err
    }
    return tidy(result)
  }

  // The result in UID order, as a copy (a read that was given up on cannot change
  // what was returned).
  function tidy(result: FetchResult): FetchResult {
    return {
      ...result,
      mails: [...result.mails].sort((a, b) => a.uid - b.uid),
      skipped: [...result.skipped].sort((a, b) => a.uid - b.uid),
    }
  }

  // One message: the first part of it (never more than the limit, and read with
  // BODY.PEEK, so nothing is marked as seen), parsed, or skipped with a code.
  async function readOne(
    client: ImapClient,
    folder: string,
    uid: number,
    info: { size?: number; date?: Date } | undefined,
    result: FetchResult,
    state: ReadState,
  ): Promise<void> {
    // The cursor goes to the newest message dealt with when reading newest first,
    // and to the message just dealt with when reading upward.
    const reached = () => {
      result.lastUid = state.newestFirst ? Math.max(result.lastUid, uid) : uid
    }
    const nothingReadYet = () =>
      result.mails.length + result.skipped.length === 0
    // A message the folder was stopped on twice in a row is not asked for again.
    if (state.skipUids.has(uid)) {
      result.skipped.push({ uid, code: "message_fetch_failed" })
      reached()
      return
    }
    let message: Awaited<ReturnType<ImapClient["fetchOne"]>>
    let attempt = 0
    for (;;) {
      attempt++
      try {
        message = await sleepLimit(
          client.fetchOne(
            String(uid),
            { uid: true, source: { maxLength: limits.maxMessageBytes } },
            { uid: true },
          ),
          limits.messageTimeoutMs,
        )
        state.failures = 0
        break
      } catch (err) {
        if (state.stopped) return
        // A stall: tried once more, then skipped, and the read ends here (the
        // cursor is past the message, so the next run does not start with it).
        if (err instanceof MailError && err.code === "imap_timeout") {
          if (attempt < 2) continue
          result.skipped.push({ uid, code: "message_timeout" })
          reached()
          throw err
        }
        if (err instanceof MailError) throw err
        const code = (err as { code?: unknown } | null)?.code
        // A dropped connection ends the read. With nothing read before it, the
        // message is skipped as well, or the next run would meet it first again.
        if (isConnectionLost(code)) {
          if (nothingReadYet() && !state.reconnected) {
            // The first message of the read: one new connection is tried before
            // it is given up on.
            state.droppedOnFirst = true
          } else if (nothingReadYet()) {
            result.skipped.push({ uid, code: "message_timeout" })
            reached()
          }
          throw new MailError("imap_connection_lost")
        }
        // A temporary refusal is tried once more before the message is given up.
        if (isTransient(err) && attempt < 2) continue
        if (state.failures === 0) {
          state.lastUidBeforeFailures = result.lastUid
          state.firstFailedUid = uid
        }
        state.failures++
        if (state.failures >= MAX_CONSECUTIVE_FAILURES) {
          // Something is wrong with the server: take back the skips of this
          // streak (the cursor goes back before them) and end the read.
          for (let n = 0; n < MAX_CONSECUTIVE_FAILURES - 1; n++) {
            result.skipped.pop()
          }
          result.lastUid = state.lastUidBeforeFailures
          throw new MailError(
            "imap_read_failed",
            undefined,
            state.firstFailedUid,
          )
        }
        result.skipped.push({ uid, code: "message_fetch_failed" })
        reached()
        return
      }
    }
    if (state.stopped) return
    if (!message || !Buffer.isBuffer(message.source)) {
      result.skipped.push({ uid, code: "message_unreadable" })
      reached()
      return
    }
    const truncated =
      (info?.size ?? 0) > limits.maxMessageBytes ||
      message.source.length >= limits.maxMessageBytes
    try {
      const p = await parse(message.source)
      if (state.stopped) return
      const internal =
        info?.date ??
        (message.internalDate instanceof Date
          ? message.internalDate
          : undefined)
      result.mails.push({
        uid,
        // A message with no id gets a key of its own (never a shared one), so it
        // is stored once and a rescan does not store it again.
        messageId:
          p.messageId || `no-id:${folder}:${result.uidValidity}:${uid}`,
        receivedAt: internal ?? p.date ?? new Date(Number.NaN),
        from: p.from,
        to: p.to,
        subject: p.subject,
        text: p.text,
        ...(truncated ? { truncated: true as const } : {}),
        ...(p.auto ? { auto: true as const } : {}),
      })
    } catch {
      if (state.stopped) return
      result.skipped.push({ uid, code: "message_unreadable" })
    }
    reached()
  }
}
