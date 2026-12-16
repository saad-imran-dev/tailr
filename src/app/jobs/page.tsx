"use client"

import { apiErrorText } from "@/lib/apply/view"
import { LOST_CONTACT_TEXT, initialPoll, nextPollState } from "@/lib/jobs/poll"
import {
  dismissMessage,
  readinessChecklist,
  requirementViews,
  runStatus,
  safePostingUrl,
  scoreTone,
} from "@/lib/jobs/view"
import Link from "next/link"
import { useCallback, useEffect, useRef, useState } from "react"

type JobScore = {
  score: number
  requirements: unknown
  blockers: string[]
  signals: string[]
  summary: string
  model: string
}

type Job = {
  id: string
  title: string
  company: string
  location: string | null
  remote: boolean | null
  source: string
  ats: string
  url: string
  applyUrl: string | null
  status: string
  liveStatus: string
  postedAt: string | null
  score: JobScore | null
}

type JobsResponse = { ready: boolean; missing: string[]; jobs: Job[] }

type RunState = {
  running: boolean
  lastSummary: unknown
  lastFinishedAt: string | null
  lastFailed: boolean
}
type Runs = { discover: RunState; score: RunState }
type RunKind = keyof Runs

type SearchProfile = { id: string; name: string }

const STATUSES = [
  "shortlisted",
  "scored",
  "new",
  "filtered_out",
  "dismissed",
  "applied",
]

const TONE = {
  high: "bg-green-100 text-green-800",
  mid: "bg-yellow-100 text-yellow-800",
  low: "bg-gray-100 text-gray-700",
}

const idle: RunState = {
  running: false,
  lastSummary: null,
  lastFinishedAt: null,
  lastFailed: false,
}
const POLL_MS = 3000

export default function JobsPage() {
  const [data, setData] = useState<JobsResponse | null>(null)
  const [profiles, setProfiles] = useState<SearchProfile[]>([])
  const [profileId, setProfileId] = useState("")
  const [status, setStatus] = useState("shortlisted")
  const [minScore, setMinScore] = useState("")
  // Raw text, exactly as typed: it is only trimmed when a request is made.
  const [q, setQ] = useState("")
  const [expanded, setExpanded] = useState<Set<string>>(new Set())
  const [runs, setRuns] = useState<Runs>({ discover: idle, score: idle })
  const [error, setError] = useState("")
  const [notice, setNotice] = useState("")
  const [loading, setLoading] = useState(true)
  const [poll, setPoll] = useState(initialPoll)
  const requestId = useRef(0)
  const runsRequest = useRef(0)
  const pollInFlight = useRef(false)

  const load = useCallback(async () => {
    const id = ++requestId.current
    const params = new URLSearchParams({ status })
    if (profileId) params.set("profileId", profileId)
    if (minScore.trim()) params.set("minScore", minScore.trim())
    if (q.trim()) params.set("q", q.trim())
    try {
      const res = await fetch(`/api/jobs?${params}`)
      const body = await res.json()
      if (id !== requestId.current) return // a newer request is on its way
      if (!res.ok) {
        setError(body.error ?? "Could not load jobs")
        return
      }
      setError("")
      setData(body)
    } catch {
      if (id === requestId.current) setError("Could not load jobs")
    } finally {
      if (id === requestId.current) setLoading(false)
    }
  }, [status, profileId, minScore, q])

  // Filters reload the list; the text box waits for a pause in typing.
  useEffect(() => {
    const timer = setTimeout(load, 300)
    return () => clearTimeout(timer)
  }, [load])

  useEffect(() => {
    fetch("/api/search-profiles")
      .then((r) => r.json())
      .then((list) => Array.isArray(list) && setProfiles(list))
      .catch(() => {})
  }, [])

  // The state of the runs, or null when the server could not be reached. An
  // answer that arrives after a newer one is dropped.
  const fetchRuns = useCallback(async (): Promise<Runs | null> => {
    const id = ++runsRequest.current
    try {
      const res = await fetch("/api/jobs/runs")
      if (!res.ok) return null
      const body = (await res.json()) as Runs
      if (id !== runsRequest.current) return null
      setRuns(body)
      return body
    } catch {
      return null
    }
  }, [])

  const anyRunning = (r: Runs) => r.discover.running || r.score.running

  // One look at the runs: feeds the poll state machine, which decides whether to
  // go on (a run is going), or to stop (it ended, or the server stopped answering).
  const look = useCallback(async () => {
    if (pollInFlight.current) return
    pollInFlight.current = true
    try {
      const body = await fetchRuns()
      setPoll((p) =>
        nextPollState(
          p,
          body
            ? { type: "pollOk", running: anyRunning(body) }
            : { type: "pollFailed" },
        ),
      )
    } finally {
      pollInFlight.current = false
    }
  }, [fetchRuns])

  // Once on opening the page: a run already going is picked up.
  useEffect(() => {
    look()
  }, [look])

  // Poll while the machine says so; the interval is cleared whenever it stops and
  // when the page goes away. When polling ends normally, show what the run found.
  const wasActive = useRef(false)
  useEffect(() => {
    if (wasActive.current && !poll.active && !poll.lost) load()
    wasActive.current = poll.active
    if (!poll.active) return
    const timer = setInterval(look, POLL_MS)
    return () => {
      clearInterval(timer)
    }
  }, [poll.active, poll.lost, look, load])

  // When the page goes away the poll machine is told, so the state it holds
  // (and the interval its effect clears) agree. A separate effect, because the
  // polling effect's own cleanup also runs on every filter change.
  useEffect(
    () => () => {
      setPoll((p) => nextPollState(p, { type: "unmount" }))
    },
    [],
  )

  async function start(kind: RunKind) {
    setNotice("")
    setError("")
    try {
      const res = await fetch(
        `/api/jobs/${kind === "score" ? "score" : "discover"}`,
        {
          method: "POST",
        },
      )
      const body = await res.json().catch(() => ({}))
      if (res.status === 409 && Array.isArray(body.missing)) {
        // not ready: the list shows the checklist
        await load()
        return
      }
      if (res.status === 409 && body.running) {
        setNotice("A run is already in progress.")
      } else if (!res.ok) {
        setError(body.error ?? "Could not start the run")
        return
      }
      setRuns((r) => ({ ...r, [kind]: { ...r[kind], running: true } }))
      setPoll((p) => nextPollState(p, { type: "startClicked" }))
      look()
    } catch {
      setError("Could not start the run")
    }
  }

  // The packet prepared from each job: its application id, and whether it is
  // still being written. Preparing again returns the same packet.
  const [packets, setPackets] = useState<
    Record<string, { id: string | null; busy: boolean; preparing: boolean }>
  >({})

  async function preparePacket(jobId: string) {
    setError("")
    setPackets((p) => ({
      ...p,
      [jobId]: { id: p[jobId]?.id ?? null, busy: true, preparing: false },
    }))
    let id: string | null = packets[jobId]?.id ?? null
    let preparing = false
    try {
      const res = await fetch("/api/applications/prepare", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ jobId }),
      })
      const body = await res.json().catch(() => null)
      if (res.status === 409 && Array.isArray(body?.missing)) {
        setError(
          `Not ready to prepare a packet. Missing: ${body.missing.filter((m: unknown) => typeof m === "string").join(", ")}`,
        )
      } else if (res.status === 202) {
        id = typeof body?.applicationId === "string" ? body.applicationId : id
        preparing = true
      } else if (res.ok) {
        id = typeof body?.id === "string" ? body.id : id
      } else {
        setError(apiErrorText(body, "Could not prepare the packet"))
      }
    } catch {
      setError("Could not reach the server")
    }
    setPackets((p) => ({ ...p, [jobId]: { id, busy: false, preparing } }))
  }

  async function dismiss(id: string) {
    setError("")
    let status: number | null = null
    let body: unknown = null
    try {
      const res = await fetch(`/api/jobs/${encodeURIComponent(id)}/dismiss`, {
        method: "POST",
      })
      status = res.status
      body = await res.json().catch(() => null)
    } catch {
      // no answer: status stays null
    }
    const message = dismissMessage(status, body)
    if (message) {
      setError(message) // the card stays
      return
    }
    setData((d) => d && { ...d, jobs: d.jobs.filter((j) => j.id !== id) })
  }

  function toggle(id: string) {
    setExpanded((prev) => {
      const next = new Set(prev)
      if (!next.delete(id)) next.add(id)
      return next
    })
  }

  const notReady = data !== null && !data.ready
  // The buttons are back when contact was lost: the run may be over or dead.
  const busy = (kind: RunKind) => runs[kind].running && !poll.lost
  const cannotStart = (kind: RunKind) => busy(kind) || notReady || data === null

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between gap-4">
        <h1 className="text-2xl font-bold">Jobs</h1>
        <div className="flex gap-2">
          <button
            type="button"
            className={btn}
            disabled={cannotStart("discover")}
            onClick={() => start("discover")}
          >
            {busy("discover") ? "Discovering…" : "Discover now"}
          </button>
          <button
            type="button"
            className={btn}
            disabled={cannotStart("score")}
            onClick={() => start("score")}
          >
            {busy("score") ? "Scoring…" : "Score new"}
          </button>
        </div>
      </div>

      {error && (
        <p role="alert" className="text-sm text-red-600">
          {error}
        </p>
      )}
      {notice && (
        <output className="block text-sm text-gray-600">{notice}</output>
      )}
      {poll.lost && (
        <p role="alert" className="text-sm text-red-600">
          {LOST_CONTACT_TEXT}
        </p>
      )}
      {notReady && (
        <p className="text-sm text-gray-600">
          Discover now and Score new are off until the checklist below is done.
        </p>
      )}

      <RunSummaries runs={runs} lost={poll.lost} />

      {loading ? (
        <output className="block">Loading…</output>
      ) : data && !data.ready ? (
        <Checklist missing={data.missing} />
      ) : (
        <>
          <section className="bg-white border rounded p-4 grid grid-cols-1 sm:grid-cols-4 gap-3">
            <label className="block">
              <span className={lbl}>Search profile</span>
              <select
                className={inp}
                value={profileId}
                onChange={(e) => setProfileId(e.target.value)}
              >
                <option value="">All</option>
                {profiles.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            </label>
            <label className="block">
              <span className={lbl}>Status</span>
              <select
                className={inp}
                value={status}
                onChange={(e) => setStatus(e.target.value)}
              >
                {STATUSES.map((s) => (
                  <option key={s} value={s}>
                    {s}
                  </option>
                ))}
              </select>
            </label>
            <label className="block">
              <span className={lbl}>Minimum score (1 to 5)</span>
              <input
                className={inp}
                inputMode="decimal"
                placeholder="any"
                value={minScore}
                onChange={(e) => setMinScore(e.target.value)}
              />
            </label>
            <label className="block">
              <span className={lbl}>Title, company or location</span>
              <input
                className={inp}
                value={q}
                onChange={(e) => setQ(e.target.value)}
              />
            </label>
          </section>

          {data && data.jobs.length === 0 ? (
            <p className="text-sm text-gray-600">
              No jobs here yet. Try “Discover now”, then “Score new”.
            </p>
          ) : (
            <div className="space-y-3">
              {data?.jobs.map((job) => (
                <JobRow
                  key={job.id}
                  job={job}
                  open={expanded.has(job.id)}
                  onToggle={() => toggle(job.id)}
                  onDismiss={() => dismiss(job.id)}
                  packet={packets[job.id]}
                  onPrepare={() => preparePacket(job.id)}
                />
              ))}
            </div>
          )}
        </>
      )}

      <footer className="text-xs text-gray-500 border-t pt-3">
        Remote listings from Remotive and{" "}
        <a
          className="underline"
          href="https://remoteok.com"
          target="_blank"
          rel="noopener noreferrer"
        >
          RemoteOK
        </a>
      </footer>
    </div>
  )
}

function Checklist({ missing }: { missing: string[] }) {
  return (
    <section className="bg-white border rounded p-4 space-y-2">
      <h2 className="font-semibold">Before jobs can be found and scored</h2>
      <ul className="space-y-1 text-sm">
        {readinessChecklist(missing).map((item) => (
          <li key={item.label} className="flex flex-wrap gap-x-2">
            <span>☐ {item.label}</span>
            {item.links.map((l) => (
              <Link key={l.href} href={l.href} className="underline">
                {l.text}
              </Link>
            ))}
          </li>
        ))}
      </ul>
    </section>
  )
}

function RunSummaries({ runs, lost }: { runs: Runs; lost: boolean }) {
  const kinds: [RunKind, string][] = [
    ["discover", "Discovery"],
    ["score", "Scoring"],
  ]
  return (
    <div aria-live="polite" className="space-y-1 text-sm text-gray-700">
      {kinds.map(([kind, label]) => {
        const state = runs[kind]
        // Contact lost: what the last answer said about a run going is stale.
        const status = runStatus(kind, {
          ...state,
          running: state.running && !lost,
        })
        if (status.kind === "running")
          return <p key={kind}>{label}: running…</p>
        if (status.kind === "failed") {
          return <p key={kind}>{label}: last run failed</p>
        }
        if (status.kind === "none") return null
        return (
          <div key={kind}>
            <p className="font-medium">
              {label}, last run
              {status.finishedAt
                ? ` (${new Date(status.finishedAt).toLocaleString()})`
                : ""}
            </p>
            <ul className="text-gray-600">
              {status.lines.map((line) => (
                <li key={line}>{line}</li>
              ))}
            </ul>
          </div>
        )
      })}
    </div>
  )
}

function JobRow({
  job,
  open,
  onToggle,
  onDismiss,
  packet,
  onPrepare,
}: {
  job: Job
  open: boolean
  onToggle: () => void
  onDismiss: () => void
  packet: { id: string | null; busy: boolean; preparing: boolean } | undefined
  onPrepare: () => void
}) {
  const link = safePostingUrl(job.applyUrl, job.url)
  const score = job.score
  const requirements = requirementViews(score?.requirements)
  return (
    <article className="bg-white border rounded p-4 space-y-2">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 className="font-semibold break-words">{job.title}</h2>
          <p className="text-sm text-gray-700 break-words">{job.company}</p>
          <p className="text-xs text-gray-500">
            {[job.location, job.remote ? "Remote" : null]
              .filter(Boolean)
              .join(" · ") || "No location"}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2 text-xs">
          {score && (
            <span
              className={`px-2 py-0.5 rounded font-semibold ${TONE[scoreTone(score.score)]}`}
            >
              {score.score.toFixed(1)}
            </span>
          )}
          <span className={chip}>{job.ats}</span>
          <span className={chip}>{job.source}</span>
          <span className={chip}>{job.liveStatus}</span>
          {job.status !== "shortlisted" && (
            <span className={chip}>{job.status}</span>
          )}
        </div>
      </div>

      {score && score.signals.length > 0 && (
        <div className="flex flex-wrap gap-1">
          {score.signals.map((s) => (
            <span
              key={s}
              className="px-2 py-0.5 rounded text-xs bg-orange-100 text-orange-800"
            >
              {s}
            </span>
          ))}
        </div>
      )}

      {score && score.blockers.length > 0 && (
        <ul className="text-sm text-red-700 list-disc pl-5">
          {score.blockers.map((b) => (
            <li key={b} className="break-words">
              {b}
            </li>
          ))}
        </ul>
      )}

      <div className="flex flex-wrap items-center gap-2">
        {link ? (
          <a
            className={btnSm}
            href={link}
            target="_blank"
            rel="noopener noreferrer"
          >
            Open posting
          </a>
        ) : (
          <span className="text-xs text-gray-500">No safe link</span>
        )}
        {job.status !== "dismissed" && job.status !== "applied" && (
          <button type="button" className={btnGhost} onClick={onDismiss}>
            Dismiss
          </button>
        )}
        {score && job.status !== "dismissed" && (
          <button
            type="button"
            className={btnGhost}
            onClick={onPrepare}
            disabled={packet?.busy}
          >
            {packet?.busy ? "Preparing…" : "Prepare packet"}
          </button>
        )}
        {packet?.id && (
          <Link className={btnSm} href={`/applications/${packet.id}`}>
            {packet.preparing ? "Open packet (being prepared)" : "Open packet"}
          </Link>
        )}
        {score && (
          <button
            type="button"
            className={btnGhost}
            onClick={onToggle}
            aria-expanded={open}
            aria-controls={`requirements-${job.id}`}
          >
            {open ? "Hide" : "Show"} requirements ({requirements.length})
          </button>
        )}
      </div>

      {score && open && (
        <div
          id={`requirements-${job.id}`}
          className="border-t pt-2 space-y-2 text-sm"
        >
          {score.summary && (
            <p className="text-gray-700 break-words">{score.summary}</p>
          )}
          <ul className="space-y-1">
            {requirements.map((r, i) => (
              // The list has no ids and can repeat a text: position is the key.
              <li key={i} className="break-words">
                <span
                  className={
                    r.state === "covered"
                      ? "text-green-700"
                      : r.state === "partial"
                        ? "text-yellow-700"
                        : r.state === "missing"
                          ? "text-red-700"
                          : "text-gray-500"
                  }
                >
                  <span aria-hidden="true">
                    {r.state === "covered"
                      ? "✓"
                      : r.state === "partial"
                        ? "◐"
                        : r.state === "missing"
                          ? "✗"
                          : "–"}
                  </span>
                  <span className="sr-only">
                    {r.state === "covered"
                      ? "Covered:"
                      : r.state === "partial"
                        ? "Partly covered:"
                        : r.state === "missing"
                          ? "Missing:"
                          : "Not judged:"}
                  </span>
                </span>{" "}
                {r.text}
                {r.core && <span className={`${chip} ml-1`}>core</span>}
                {!r.must && (
                  <span className={`${chip} ml-1`}>nice to have</span>
                )}
                {r.state === "not_judged" && (
                  <span className="ml-1 text-xs text-gray-500">not judged</span>
                )}
                {r.partialLabel && (
                  <span className="ml-1 text-xs text-yellow-700">
                    {r.partialLabel}
                  </span>
                )}
                {r.note && (
                  <span className="block pl-5 text-xs text-gray-500">
                    {r.note}
                  </span>
                )}
                {(r.state === "covered" || r.state === "partial") &&
                  r.evidence && (
                    <span className="block pl-5 text-xs text-gray-600">
                      {r.evidence}
                    </span>
                  )}
                {r.gaps.map((g) => (
                  <span key={g} className="block pl-5 text-xs text-red-700">
                    {g}
                  </span>
                ))}
              </li>
            ))}
          </ul>
        </div>
      )}
    </article>
  )
}

const inp = "border rounded px-2 py-1 text-sm w-full bg-white"
const lbl = "block text-gray-600 text-xs mb-0.5"
const btn =
  "bg-black text-white px-3 py-1.5 rounded text-sm hover:opacity-90 disabled:opacity-50"
const btnSm = "bg-black text-white px-2 py-1 rounded text-xs hover:opacity-90"
const btnGhost = "border px-2 py-1 rounded text-xs hover:bg-gray-50"
const chip = "px-2 py-0.5 rounded text-xs bg-gray-100 text-gray-700"
