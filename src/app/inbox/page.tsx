"use client"

import { syncHeaders } from "@/lib/action-header"
import {
  type EventRow,
  type InboxGroups,
  actionErrorText,
  answerText,
  inboxPollEvent,
  limitNote,
  sections,
  syncErrorText,
  syncLines,
  visibleText,
} from "@/lib/inbox/view"
import { LOST_CONTACT_TEXT, initialPoll, nextPollState } from "@/lib/jobs/poll"
import Link from "next/link"
import { useCallback, useEffect, useRef, useState } from "react"

type Packet = { id: string; company: string; title: string }
type Inbox = InboxGroups & {
  applications: Packet[]
  lastStoredAt: string | null
  limited?: boolean
  limit?: number
}

const POLL_MS = 60_000

const isInbox = (body: unknown): body is Inbox =>
  typeof body === "object" &&
  body !== null &&
  Array.isArray((body as Inbox).recent) &&
  Array.isArray((body as Inbox).applications)

export default function InboxPage() {
  const [data, setData] = useState<Inbox | null>(null)
  // What went wrong loading the page, and what went wrong with an action: a
  // reload after an action must not wipe the action's answer.
  const [error, setError] = useState("")
  const [actionError, setActionError] = useState("")
  const [notice, setNotice] = useState("")
  const [loading, setLoading] = useState(true)
  const [syncing, setSyncing] = useState(false)
  const [busy, setBusy] = useState<string | null>(null)
  const [sync, setSync] = useState<{
    at: string
    lines: string[]
    error: string
  } | null>(null)
  const [pick, setPick] = useState<Record<string, string>>({})
  const [poll, setPoll] = useState(initialPoll)
  const request = useRef(0)
  const working = useRef(false)
  working.current = syncing || busy !== null

  const load = useCallback(async (first = false) => {
    const id = ++request.current
    try {
      const res = await fetch("/api/inbox")
      const body: unknown = await res.json().catch(() => null)
      if (id !== request.current) return
      if (!res.ok || !isInbox(body)) {
        setError("Could not load the inbox.")
        setPoll((p) =>
          nextPollState(p, inboxPollEvent(res.ok ? 500 : res.status)),
        )
        return
      }
      setError("")
      setData(body)
      // The first good look starts the refreshing; each later one keeps it.
      setPoll((p) =>
        nextPollState(
          first ? nextPollState(p, { type: "startClicked" }) : p,
          inboxPollEvent(res.status),
        ),
      )
    } catch {
      if (id !== request.current) return
      setPoll((p) => nextPollState(p, { type: "pollFailed" }))
      setError((e) => e || "Could not load the inbox.")
    } finally {
      if (id === request.current) setLoading(false)
    }
  }, [])

  useEffect(() => {
    load(true)
  }, [load])

  // Look again now and then, but not while the owner is in the middle of
  // something, and stop after three failures in a row.
  useEffect(() => {
    if (!poll.active) return
    const timer = setInterval(() => {
      if (!working.current) load()
    }, POLL_MS)
    return () => clearInterval(timer)
  }, [poll.active, load])

  useEffect(
    () => () => setPoll((p) => nextPollState(p, { type: "unmount" })),
    [],
  )

  async function syncNow() {
    setSyncing(true)
    setNotice("")
    try {
      const res = await fetch("/api/mail/sync", {
        method: "POST",
        // The route refuses a request without this header.
        headers: syncHeaders,
      })
      const body: unknown = await res.json().catch(() => null)
      const at = new Date().toLocaleTimeString()
      if (res.ok) {
        setSync({ at, lines: syncLines(body), error: "" })
      } else {
        const o = (body ?? {}) as { error?: unknown; message?: unknown }
        setSync({ at, lines: [], error: syncErrorText(o.error, o.message) })
      }
    } catch {
      setSync({
        at: new Date().toLocaleTimeString(),
        lines: [],
        error: "The sync failed.",
      })
    } finally {
      setSyncing(false)
    }
    await load()
  }

  async function act(
    key: string,
    url: string,
    init: RequestInit,
    words: (status: number, body: unknown) => string,
  ) {
    setBusy(key)
    setNotice("")
    setActionError("")
    try {
      const res = await fetch(url, {
        ...init,
        headers: { ...syncHeaders, ...init.headers },
      })
      const body: unknown = await res.json().catch(() => null)
      const text = words(res.status, body)
      if (res.ok) setNotice(text)
      else setActionError(text)
    } catch {
      setActionError("That did not work.")
    } finally {
      setBusy(null)
    }
    await load()
  }

  const accept = (r: EventRow) =>
    act(`a:${r.id}`, `/api/inbox/${r.id}/accept`, { method: "POST" }, (s, b) =>
      answerText("accept", s, b),
    )
  const dismiss = (r: EventRow) =>
    act(`d:${r.id}`, `/api/inbox/${r.id}/dismiss`, { method: "POST" }, (s, b) =>
      answerText("dismiss", s, b),
    )
  const markApplied = (r: EventRow) =>
    act(
      `m:${r.id}`,
      `/api/applications/${r.applicationId}`,
      {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ status: "applied" }),
      },
      (s, b) =>
        s >= 200 && s < 300 ? "Marked applied." : actionErrorText(s, b),
    )
  const assign = (r: EventRow) =>
    act(
      `s:${r.id}`,
      `/api/inbox/${r.id}/assign`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ applicationId: pick[r.id] }),
      },
      (s, b) => {
        if (s < 200 || s >= 300) return actionErrorText(s, b)
        const o = (b ?? {}) as { status?: unknown; suggested?: unknown }
        if (typeof o.status === "string") {
          return `Assigned; status set to ${visibleText.statusWord(o.status)}.`
        }
        if (typeof o.suggested === "string") {
          return `Assigned; ${visibleText.statusWord(o.suggested)} is waiting for you to accept.`
        }
        return "Assigned."
      },
    )

  const shown = data ? sections(data) : []

  return (
    <div className="space-y-4">
      <h1 className="text-xl font-semibold">Inbox</h1>
      <p className="text-sm text-gray-600">
        Tailr reads your mailbox read-only and never sends, moves or deletes
        mail. A change of status that a reply only suggests waits for you here.
      </p>

      <section
        aria-label="Sync"
        className="bg-white border rounded p-3 space-y-2"
      >
        <div className="flex flex-wrap items-center gap-3">
          <button
            type="button"
            className={btn}
            disabled={syncing || busy !== null}
            onClick={syncNow}
          >
            {syncing ? "Syncing…" : "Sync now"}
          </button>
          <span className="text-xs text-gray-600">
            {data?.lastStoredAt
              ? `Latest mail stored: ${visibleText.day(data.lastStoredAt)}`
              : "No mail stored yet"}
            {sync ? ` · Last sync at ${sync.at}` : ""}
          </span>
        </div>
        {sync?.error && (
          <p role="alert" className="text-sm text-red-700">
            {sync.error}
          </p>
        )}
        {sync && sync.lines.length > 0 && (
          <ul className="text-xs text-gray-700 list-disc pl-5">
            {sync.lines.map((l) => (
              <li key={l}>{l}</li>
            ))}
          </ul>
        )}
      </section>

      <p aria-live="polite" className="text-sm text-green-700">
        {notice}
      </p>
      {actionError && (
        <p role="alert" className="text-sm text-red-700">
          {actionError}
        </p>
      )}
      {error && (
        <p role="alert" className="text-sm text-red-700">
          {error}
        </p>
      )}
      {poll.lost && (
        <p role="alert" className="text-sm text-red-700">
          {LOST_CONTACT_TEXT}
        </p>
      )}

      {data && limitNote(data.limited, data.limit ?? 0) && (
        <p className="text-xs text-gray-600">
          {limitNote(data.limited, data.limit ?? 0)}
        </p>
      )}

      {loading ? (
        <p className="text-sm text-gray-600">Loading…</p>
      ) : shown.length === 0 ? (
        <p className="text-sm text-gray-600">
          No mail yet. Use “Sync now” after you have set the mailbox in .env
          (see the README, “Mail tracking”).
        </p>
      ) : (
        shown.map((s) => (
          <section key={s.key} aria-labelledby={`h-${s.key}`}>
            <h2 id={`h-${s.key}`} className="font-semibold mb-2">
              {s.title}
            </h2>
            <ul className="space-y-2">
              {s.rows.map((r) => (
                <li key={r.id} className="bg-white border rounded p-3 text-sm">
                  <Row
                    r={r}
                    packets={data?.applications ?? []}
                    picked={pick[r.id] ?? ""}
                    onPick={(v) => setPick((p) => ({ ...p, [r.id]: v }))}
                    busy={busy}
                    onAccept={() => accept(r)}
                    onDismiss={() => dismiss(r)}
                    onMarkApplied={() => markApplied(r)}
                    onAssign={() => assign(r)}
                  />
                </li>
              ))}
            </ul>
          </section>
        ))
      )}
    </div>
  )
}

function Row(props: {
  r: EventRow
  packets: Packet[]
  picked: string
  onPick: (id: string) => void
  busy: string | null
  onAccept: () => void
  onDismiss: () => void
  onMarkApplied: () => void
  onAssign: () => void
}) {
  const { r, busy } = props
  const label = r.subject || "(no subject)"
  return (
    <div className="space-y-1">
      <div className="flex flex-wrap items-center gap-2">
        <span className={chip}>{visibleText.classLabel(r)}</span>
        {r.conflict && (
          <span className={`${chip} bg-orange-100 text-orange-800`}>
            Mixed signals
          </span>
        )}
        {r.lateReply && (
          <span className={`${chip} bg-yellow-100 text-yellow-800`}>
            Late reply
          </span>
        )}
        <span className="text-xs text-gray-600">
          {visibleText.day(r.receivedAt)}
        </span>
        {r.applicationId && (
          <Link
            className="underline text-xs"
            href={`/applications/${r.applicationId}`}
          >
            {r.company}, {r.title}
          </Link>
        )}
      </div>
      {/* Mail text is shown as text only: never as markup, never as a link. */}
      <p className="font-medium break-words">{label}</p>
      <p className="text-xs text-gray-600 break-words">From: {r.from}</p>
      {r.snippet && <p className="text-gray-800 break-words">{r.snippet}</p>}

      {r.canAccept && r.suggestedStatus && (
        <div className="flex flex-wrap items-center gap-2 pt-1">
          <span>
            Suggested: set the status to{" "}
            <strong>{visibleText.statusWord(r.suggestedStatus)}</strong>
          </span>
          <button
            type="button"
            className={btn}
            disabled={busy !== null}
            aria-label={`Accept: set ${r.company} to ${visibleText.statusWord(r.suggestedStatus)} (${label})`}
            onClick={props.onAccept}
          >
            Accept
          </button>
          <button
            type="button"
            className={btn2}
            disabled={busy !== null}
            aria-label={`Dismiss the suggestion for ${label}`}
            onClick={props.onDismiss}
          >
            Dismiss
          </button>
        </div>
      )}

      {r.applicationId && !r.applied && (
        <div className="flex flex-wrap items-center gap-2 pt-1">
          <span className="text-gray-700">
            This packet is not marked applied.
          </span>
          <button
            type="button"
            className={btn2}
            disabled={busy !== null}
            aria-label={`Mark applied: ${r.company}, ${r.title}`}
            onClick={props.onMarkApplied}
          >
            Mark applied?
          </button>
        </div>
      )}

      {r.canAssign && (
        <div className="flex flex-wrap items-end gap-2 pt-1">
          <label className="block">
            <span className={lbl}>Packet for “{label}”</span>
            <select
              className={inp}
              value={props.picked}
              onChange={(e) => props.onPick(e.target.value)}
            >
              <option value="">Choose a packet</option>
              {props.packets.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.company}, {p.title}
                </option>
              ))}
            </select>
          </label>
          <button
            type="button"
            className={btn}
            disabled={busy !== null || props.picked === ""}
            onClick={props.onAssign}
          >
            Assign
          </button>
        </div>
      )}
    </div>
  )
}

const inp = "border rounded px-2 py-1 text-sm bg-white max-w-xs"
const lbl = "block text-gray-600 text-xs mb-0.5"
const btn =
  "bg-black text-white px-3 py-1.5 rounded text-sm hover:opacity-90 disabled:opacity-50"
const btn2 =
  "border px-3 py-1.5 rounded text-sm hover:bg-gray-50 disabled:opacity-50"
const chip = "px-2 py-0.5 rounded text-xs bg-gray-100 text-gray-700"
