"use client"

import { copyText } from "@/lib/apply/clipboard"
import { APPLICATION_STATUSES } from "@/lib/apply/status"
import {
  ALIAS_NOTE,
  GONE_TEXT,
  answerRows,
  apiErrorText,
  formatDay,
  groupWarnings,
  loadOutcome,
  packetActions,
  preparedTarget,
  preparingInfo,
  scoreText,
} from "@/lib/apply/view"
import { LOST_CONTACT_TEXT, initialPoll, nextPollState } from "@/lib/jobs/poll"
import { safePostingUrl } from "@/lib/jobs/view"
import Link from "next/link"
import { useParams, useRouter } from "next/navigation"
import { useCallback, useEffect, useRef, useState } from "react"

type Detail = {
  id: string
  jobId: string
  status: string
  score: number | null
  alias: string
  summaryText: string
  coverLetterText: string
  answers: unknown
  warnings: string[]
  appliedAt: string | null
  createdAt: string
  hasPdf: boolean
  variantName: string | null
  job: { company: string; title: string; url: string; applyUrl: string | null }
}

type Busy = "applied" | "status" | "pdf" | "prepare" | null

const POLL_MS = 3000

export default function PacketPage() {
  const { id } = useParams<{ id: string }>()
  const [data, setData] = useState<Detail | null>(null)
  const [notFound, setNotFound] = useState(false)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState("")
  const [notice, setNotice] = useState("")
  const [busy, setBusy] = useState<Busy>(null)
  const [statusDraft, setStatusDraft] = useState("")
  const [now, setNow] = useState(() => Date.now())
  const [poll, setPoll] = useState(initialPoll)
  // Set when a render again was refused because it would replace a PDF that is
  // there or was used: the message, and a button to do it anyway.
  const [forceOffer, setForceOffer] = useState("")
  const router = useRouter()
  const request = useRef(0)

  const load = useCallback(async () => {
    const n = ++request.current
    try {
      const res = await fetch(`/api/applications/${encodeURIComponent(id)}`)
      const body = await res.json().catch(() => null)
      if (n !== request.current) return
      const time = Date.now()
      const outcome = loadOutcome(res.status, body, time)
      if (outcome.kind === "gone") {
        // The packet is not there any more: stop asking.
        setNotFound(true)
        setPoll((p) => nextPollState(p, { type: "unmount" }))
        return
      }
      if (outcome.kind === "failed") {
        setError(outcome.message)
        setPoll((p) => nextPollState(p, outcome.event))
        return
      }
      setNow(time)
      setError("")
      setData(body as Detail)
      setStatusDraft((body as Detail).status)
      setPoll((p) => nextPollState(p, outcome.event))
    } catch {
      if (n !== request.current) return
      setPoll((p) => nextPollState(p, { type: "pollFailed" }))
      setError((e) => e || "Could not load this packet")
    } finally {
      if (n === request.current) setLoading(false)
    }
  }, [id])

  // A new packet (after "Prepare again" the page moves to the new one): start
  // from a clean page.
  useEffect(() => {
    setData(null)
    setNotFound(false)
    setLoading(true)
    setError("")
    setNotice("")
    setForceOffer("")
    setPoll(initialPoll)
    load()
  }, [load])

  // While the packet is being written, look again every few seconds.
  useEffect(() => {
    if (!poll.active) return
    const timer = setInterval(load, POLL_MS)
    return () => clearInterval(timer)
  }, [poll.active, load])

  useEffect(
    () => () => setPoll((p) => nextPollState(p, { type: "unmount" })),
    [],
  )

  async function call(
    kind: Exclude<Busy, null>,
    url: string,
    init: RequestInit,
    done: string,
  ) {
    setBusy(kind)
    setNotice("")
    try {
      const res = await fetch(url, init)
      const body = await res.json().catch(() => null)
      if (!res.ok && res.status !== 202) {
        setError(apiErrorText(body, "That did not work"))
        // A render again that was refused, and that the owner may force.
        if (kind === "pdf" && res.status === 409 && body?.needsForce === true) {
          setForceOffer(apiErrorText(body, "This PDF is kept"))
          setError("")
        }
      } else {
        setError("")
        setForceOffer("")
        // "Prepare again" makes a new packet: go to it, not back to the old one.
        const target =
          kind === "prepare" ? preparedTarget(res.status, body) : null
        if (target && target !== id) {
          router.push(`/applications/${target}`)
          return
        }
        setNotice(
          kind === "status" && body?.alreadyApplied === true
            ? `Already marked as applied: nothing was changed. Its status is ${String(body.status ?? "").replace("_", " ")}`
            : done,
        )
        await load()
      }
    } catch {
      setError("Could not reach the server")
    } finally {
      setBusy(null)
    }
  }

  async function copy(label: string, text: string) {
    setNotice(
      (await copyText(text))
        ? `Copied: ${label}`
        : "Could not copy: select the text and copy it yourself",
    )
  }

  if (loading) return <p className="text-sm text-gray-600">Loading…</p>
  if (notFound) {
    return (
      <p className="text-sm">
        {GONE_TEXT}{" "}
        <Link className="underline" href="/applications">
          Back to the applications
        </Link>
      </p>
    )
  }
  if (!data) {
    return (
      <p role="alert" className="text-sm text-red-700">
        {error || "Could not load this packet"}
      </p>
    )
  }

  const actions = packetActions({ ...data, appliedAt: data.appliedAt }, now)
  const info = preparingInfo(data, now)
  const groups = groupWarnings(data.warnings)
  const answers = answerRows(data.answers)
  const applyLink = safePostingUrl(data.job.applyUrl, data.job.url)
  const anyWarning =
    groups.profile.length +
      groups.attention.length +
      groups.style.length +
      groups.other.length >
    0

  return (
    <div className="space-y-5">
      <p>
        <Link className="text-sm underline" href="/applications">
          ← All applications
        </Link>
      </p>

      <header className="space-y-1">
        <h1 className="text-xl font-semibold break-words">{data.job.title}</h1>
        <p className="text-gray-700 break-words">{data.job.company}</p>
        <p className="flex flex-wrap items-center gap-2 text-xs">
          <span className={chip}>{data.status.replace("_", " ")}</span>
          {data.score !== null && (
            <span className={chip}>score {scoreText(data.score)}</span>
          )}
          {data.variantName && (
            <span className={chip}>CV: {data.variantName}</span>
          )}
          {data.appliedAt && (
            <span className={chip}>applied {formatDay(data.appliedAt)}</span>
          )}
        </p>
      </header>

      <div aria-live="polite">
        {notice && <p className="text-sm text-green-700">{notice}</p>}
      </div>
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

      {info.preparing && (
        <section
          aria-live="polite"
          aria-label="Preparing status"
          className="border border-yellow-400 bg-yellow-50 rounded p-3 space-y-2"
        >
          {info.stale ? (
            <>
              <p className="font-semibold">Preparing seems to have stopped</p>
              <p className="text-sm">
                This packet has been “being prepared” for {info.minutes}{" "}
                minutes. The server may have restarted. You can prepare it
                again.
              </p>
              {actions.showPrepareAgain && (
                <button
                  type="button"
                  className={btn}
                  disabled={busy !== null}
                  onClick={() =>
                    call(
                      "prepare",
                      "/api/applications/prepare",
                      {
                        method: "POST",
                        headers: { "content-type": "application/json" },
                        body: JSON.stringify({ jobId: data.jobId }),
                      },
                      "Preparing again",
                    )
                  }
                >
                  Prepare again
                </button>
              )}
            </>
          ) : (
            <>
              <p className="font-semibold">This packet is being prepared</p>
              <p className="text-sm">
                Started {info.minutes} minute{info.minutes === 1 ? "" : "s"}{" "}
                ago. The page updates itself; the texts appear when it is done.
              </p>
            </>
          )}
        </section>
      )}

      {actions.pdfFailed && (
        <section
          role="alert"
          className="border-2 border-red-500 bg-red-50 rounded p-3 space-y-2"
        >
          <p className="font-semibold text-red-800">
            The CV PDF could not be made
          </p>
          <p className="text-sm text-red-900">
            The texts below are fine, but there is no PDF to upload. The server
            log says what kind of failure it was (often the Node version, or
            Tailr not started from the repository root).
          </p>
          <button
            type="button"
            className={btn}
            disabled={busy !== null}
            onClick={() =>
              call(
                "pdf",
                `/api/applications/${encodeURIComponent(data.id)}/pdf`,
                { method: "POST" },
                "The PDF was made",
              )
            }
          >
            {busy === "pdf" ? "Making the PDF…" : "Render the PDF again"}
          </button>
          {forceOffer && (
            <div className="space-y-2 border-t border-red-300 pt-2">
              <p className="text-sm text-red-900">{forceOffer}</p>
              <button
                type="button"
                className={btnGhost}
                disabled={busy !== null}
                onClick={() =>
                  call(
                    "pdf",
                    `/api/applications/${encodeURIComponent(data.id)}/pdf`,
                    {
                      method: "POST",
                      headers: { "content-type": "application/json" },
                      body: JSON.stringify({ force: true }),
                    },
                    "The PDF was made",
                  )
                }
              >
                Render it anyway
              </button>
            </div>
          )}
        </section>
      )}

      {!info.preparing && (
        <>
          <section className="bg-white border-2 border-black rounded p-3 space-y-1">
            <h2 className="text-sm font-semibold">
              Email address for this application
            </h2>
            <p className="flex flex-wrap items-center gap-3">
              <code className="text-lg font-mono break-all">{data.alias}</code>
              {actions.showCopy && (
                <button
                  type="button"
                  className={btnGhost}
                  onClick={() => copy("email address", data.alias)}
                >
                  Copy email address
                </button>
              )}
            </p>
            <p className="text-sm text-gray-700">{ALIAS_NOTE}</p>
          </section>

          <section className="flex flex-wrap items-center gap-3">
            {applyLink ? (
              <a
                className={btnLink}
                href={applyLink}
                target="_blank"
                rel="noopener noreferrer"
              >
                Open application page
              </a>
            ) : (
              <span className="text-sm text-gray-600">
                No safe link to the application page
              </span>
            )}
            {actions.showDownload && (
              <a
                className={btnLink}
                href={`/api/applications/${encodeURIComponent(data.id)}/cv`}
                target="_blank"
                rel="noopener noreferrer"
              >
                Open the CV PDF
              </a>
            )}
            {actions.showMarkApplied && (
              <button
                type="button"
                className={btn}
                disabled={busy !== null}
                onClick={() =>
                  call(
                    "applied",
                    `/api/applications/${encodeURIComponent(data.id)}/applied`,
                    { method: "POST" },
                    "Marked as applied",
                  )
                }
              >
                Mark applied
              </button>
            )}
          </section>
        </>
      )}

      {anyWarning && !info.preparing && (
        <section
          aria-label="Warnings"
          className="border border-orange-400 bg-orange-50 rounded p-3 space-y-2"
        >
          <h2 className="font-semibold">Check before you use this packet</h2>
          {groups.profile.length > 0 && (
            <div>
              <h3 className="text-sm font-semibold text-red-800">
                Not supported by your profile
              </h3>
              <ul className="list-disc pl-5 text-sm text-red-800">
                {groups.profile.map((w) => (
                  <li key={w} className="break-words">
                    {w}
                  </li>
                ))}
              </ul>
            </div>
          )}
          {groups.attention.length > 0 && (
            <div>
              <h3 className="text-sm font-semibold">
                What went wrong in the making
              </h3>
              <ul className="list-disc pl-5 text-sm">
                {groups.attention.map((w) => (
                  <li key={w} className="break-words">
                    {w}
                  </li>
                ))}
              </ul>
            </div>
          )}
          {groups.style.length > 0 && (
            <div>
              <h3 className="text-sm font-semibold">Style</h3>
              <ul className="list-disc pl-5 text-sm">
                {groups.style.map((w) => (
                  <li key={w} className="break-words">
                    {w}
                  </li>
                ))}
              </ul>
            </div>
          )}
          {groups.other.length > 0 && (
            <ul className="list-disc pl-5 text-sm">
              {groups.other.map((w) => (
                <li key={w} className="break-words">
                  {w}
                </li>
              ))}
            </ul>
          )}
        </section>
      )}

      {actions.showCopy && (
        <>
          <TextBlock
            id="summary"
            title="Summary"
            text={data.summaryText}
            onCopy={() => copy("summary", data.summaryText)}
          />
          <TextBlock
            id="cover-letter"
            title="Cover letter"
            text={data.coverLetterText}
            onCopy={() => copy("cover letter", data.coverLetterText)}
          />

          <section className="space-y-2">
            <h2 className="font-semibold">Answers to copy</h2>
            {answers.length === 0 ? (
              <p className="text-sm text-gray-600">No answers were stored.</p>
            ) : (
              <table className="w-full text-sm bg-white border">
                <caption className="sr-only">
                  Answers to copy into the form
                </caption>
                <thead className="bg-gray-50 text-left text-xs text-gray-600">
                  <tr>
                    <th scope="col" className="p-2">
                      Question
                    </th>
                    <th scope="col" className="p-2">
                      Answer
                    </th>
                    <th scope="col" className="p-2">
                      <span className="sr-only">Copy</span>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {answers.map((a) => (
                    <tr key={a.key} className="border-t align-top">
                      <th
                        scope="row"
                        className="p-2 font-normal text-left w-1/3 break-words"
                      >
                        {a.label}
                        {a.draft && (
                          <span className="ml-2 px-1.5 py-0.5 rounded text-xs bg-yellow-200 text-yellow-900 font-semibold">
                            DRAFT
                          </span>
                        )}
                      </th>
                      <td className="p-2 whitespace-pre-wrap break-words">
                        {a.value}
                      </td>
                      <td className="p-2">
                        <button
                          type="button"
                          className={btnGhost}
                          aria-label={`Copy ${a.label}`}
                          onClick={() => copy(a.label, a.value)}
                        >
                          Copy
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </section>
        </>
      )}

      {actions.showStatusSelect && (
        <section className="bg-white border rounded p-3 flex flex-wrap items-end gap-3">
          <label className="block">
            <span className={lbl}>Status</span>
            <select
              className={inp}
              value={statusDraft}
              onChange={(e) => setStatusDraft(e.target.value)}
            >
              {APPLICATION_STATUSES.map((s) => (
                <option key={s} value={s}>
                  {s.replace("_", " ")}
                </option>
              ))}
            </select>
          </label>
          <button
            type="button"
            className={btn}
            disabled={busy !== null || statusDraft === data.status}
            onClick={() =>
              call(
                "status",
                `/api/applications/${encodeURIComponent(data.id)}`,
                {
                  method: "PUT",
                  headers: { "content-type": "application/json" },
                  body: JSON.stringify({ status: statusDraft }),
                },
                "Status saved",
              )
            }
          >
            Save status
          </button>
        </section>
      )}
    </div>
  )
}

function TextBlock({
  id,
  title,
  text,
  onCopy,
}: {
  id: string
  title: string
  text: string
  onCopy: () => void
}) {
  return (
    <section className="space-y-1">
      <div className="flex items-center justify-between gap-3">
        <label htmlFor={id} className="font-semibold">
          {title}
        </label>
        <button
          type="button"
          className={btnGhost}
          onClick={onCopy}
          disabled={!text}
        >
          Copy {title.toLowerCase()}
        </button>
      </div>
      {/* A text area shows the text as plain text and keeps it selectable. */}
      <textarea
        id={id}
        readOnly
        rows={title === "Summary" ? 4 : 12}
        className="w-full border rounded p-2 text-sm bg-white"
        value={text}
      />
      {!text && (
        <p className="text-xs text-gray-600">Nothing was written for this.</p>
      )}
    </section>
  )
}

const inp = "border rounded px-2 py-1 text-sm bg-white"
const lbl = "block text-gray-600 text-xs mb-0.5"
const btn =
  "bg-black text-white px-3 py-1.5 rounded text-sm hover:opacity-90 disabled:opacity-50"
const btnLink =
  "inline-block bg-black text-white px-3 py-1.5 rounded text-sm hover:opacity-90"
const btnGhost =
  "border px-2 py-1 rounded text-xs hover:bg-gray-50 disabled:opacity-50"
const chip = "px-2 py-0.5 rounded text-xs bg-gray-100 text-gray-700"
