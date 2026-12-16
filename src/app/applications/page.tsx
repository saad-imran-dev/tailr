"use client"

import { APPLICATION_STATUSES } from "@/lib/apply/status"
import {
  type ListRow,
  apiErrorText,
  listRow,
  pollEventFor,
  pollRunning,
} from "@/lib/apply/view"
import { LOST_CONTACT_TEXT, initialPoll, nextPollState } from "@/lib/jobs/poll"
import Link from "next/link"
import { useCallback, useEffect, useRef, useState } from "react"

type ApiRow = {
  id: string
  status: string
  score: number | null
  variantName: string | null
  appliedAt: string | null
  createdAt: string
  warnings: string[]
  job: { company: string; title: string }
}

const POLL_MS = 3000
// "Applied" is set on each packet's own page: it also records the date and
// updates the job.
const BULK_STATUSES = APPLICATION_STATUSES.filter((s) => s !== "applied")

export default function ApplicationsPage() {
  const [rows, setRows] = useState<ListRow[]>([])
  const [filter, setFilter] = useState("")
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [bulkStatus, setBulkStatus] = useState<string>("no_response")
  const [error, setError] = useState("")
  const [notice, setNotice] = useState("")
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [poll, setPoll] = useState(initialPoll)
  const request = useRef(0)

  const load = useCallback(async () => {
    const id = ++request.current
    const qs = filter ? `?status=${encodeURIComponent(filter)}` : ""
    try {
      const res = await fetch(`/api/applications${qs}`)
      const body = await res.json()
      if (id !== request.current) return
      if (!res.ok) {
        setError(apiErrorText(body, "Could not load the applications"))
        // An answer that is not ok is a failed poll (three stop the polling).
        setPoll((p) => nextPollState(p, pollEventFor(res.status, false)))
        return
      }
      const now = Date.now()
      const list: ListRow[] = (body as ApiRow[]).map((a) => listRow(a, now))
      setError("")
      setRows(list)
      // Rows that were removed are no longer selected.
      setSelected(
        (prev) =>
          new Set([...prev].filter((s) => list.some((r) => r.id === s))),
      )
      setPoll((p) =>
        nextPollState(
          p,
          pollEventFor(
            res.status,
            (body as ApiRow[]).some((a) => pollRunning(a, now)),
          ),
        ),
      )
    } catch {
      if (id !== request.current) return
      // The first look is not a poll: only a poll counts as a failed contact.
      setPoll((p) => nextPollState(p, { type: "pollFailed" }))
      setError((e) => e || "Could not load the applications")
    } finally {
      if (id === request.current) setLoading(false)
    }
  }, [filter])

  useEffect(() => {
    load()
  }, [load])

  // While some packet is being written, look again every few seconds.
  useEffect(() => {
    if (!poll.active) return
    const timer = setInterval(load, POLL_MS)
    return () => clearInterval(timer)
  }, [poll.active, load])

  useEffect(
    () => () => setPoll((p) => nextPollState(p, { type: "unmount" })),
    [],
  )

  function toggle(id: string) {
    setSelected((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  const allSelected = rows.length > 0 && rows.every((r) => selected.has(r.id))

  async function applyBulk() {
    if (selected.size === 0) return
    setBusy(true)
    setNotice("")
    try {
      const res = await fetch("/api/applications/bulk-status", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ ids: [...selected], status: bulkStatus }),
      })
      const body = await res.json().catch(() => null)
      if (!res.ok) {
        setError(apiErrorText(body, "Could not set the status"))
      } else {
        setError("")
        setNotice(
          `Set ${(body as { updated: number }).updated} packet(s) to ${bulkStatus.replace("_", " ")}`,
        )
        setSelected(new Set())
        await load()
      }
    } catch {
      setError("Could not set the status")
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="space-y-4">
      <h1 className="text-xl font-semibold">Applications</h1>

      <p aria-live="polite" className="text-sm text-green-700">
        {notice}
      </p>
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

      <section className="bg-white border rounded p-3 flex flex-wrap items-end gap-4">
        <label className="block">
          <span className={lbl}>Status</span>
          <select
            className={inp}
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
          >
            <option value="">All</option>
            {APPLICATION_STATUSES.map((s) => (
              <option key={s} value={s}>
                {s.replace("_", " ")}
              </option>
            ))}
          </select>
        </label>
        <label className="block">
          <span className={lbl}>Set the selected to</span>
          <select
            className={inp}
            value={bulkStatus}
            onChange={(e) => setBulkStatus(e.target.value)}
          >
            {BULK_STATUSES.map((s) => (
              <option key={s} value={s}>
                {s.replace("_", " ")}
              </option>
            ))}
          </select>
        </label>
        <button
          type="button"
          className={btn}
          disabled={busy || selected.size === 0}
          onClick={applyBulk}
        >
          Set status ({selected.size})
        </button>
      </section>

      {loading ? (
        <p className="text-sm text-gray-600">Loading…</p>
      ) : rows.length === 0 ? (
        <p className="text-sm text-gray-600">
          No packets here yet. Open{" "}
          <Link className="underline" href="/jobs">
            Jobs
          </Link>{" "}
          and use “Prepare packet” on a shortlisted job.
        </p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-sm bg-white border">
            <caption className="sr-only">Application packets</caption>
            <thead className="bg-gray-50 text-left text-xs text-gray-600">
              <tr>
                <th scope="col" className="p-2 w-8">
                  <input
                    type="checkbox"
                    aria-label="Select all packets"
                    checked={allSelected}
                    onChange={() =>
                      setSelected(
                        allSelected
                          ? new Set()
                          : new Set(rows.map((r) => r.id)),
                      )
                    }
                  />
                </th>
                <th scope="col" className="p-2">
                  Job
                </th>
                <th scope="col" className="p-2">
                  Score
                </th>
                <th scope="col" className="p-2">
                  CV variant
                </th>
                <th scope="col" className="p-2">
                  Status
                </th>
                <th scope="col" className="p-2">
                  Applied
                </th>
                <th scope="col" className="p-2">
                  Packet
                </th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id} className="border-t align-top">
                  <td className="p-2">
                    <input
                      type="checkbox"
                      aria-label={`Select ${r.company}, ${r.title}`}
                      checked={selected.has(r.id)}
                      onChange={() => toggle(r.id)}
                    />
                  </td>
                  <td className="p-2 min-w-0">
                    <span className="font-medium break-words">{r.title}</span>
                    <span className="block text-gray-600 break-words">
                      {r.company}
                    </span>
                  </td>
                  <td className="p-2">{r.scoreText}</td>
                  <td className="p-2 break-words">{r.variantName}</td>
                  <td className="p-2">
                    <span className={chip}>{r.status.replace("_", " ")}</span>
                  </td>
                  <td className="p-2 whitespace-nowrap">{r.appliedDay}</td>
                  <td className="p-2 space-y-1">
                    <Link className="underline" href={`/applications/${r.id}`}>
                      Open packet
                    </Link>
                    {r.preparing && (
                      <span
                        className={`${chip} ml-2 bg-yellow-100 text-yellow-800`}
                      >
                        {r.stale ? "Preparing stopped" : "Being prepared"}
                      </span>
                    )}
                    {r.attention && (
                      <span
                        className={`${chip} ml-2 bg-orange-100 text-orange-800`}
                      >
                        {r.warningCount} warning
                        {r.warningCount === 1 ? "" : "s"}
                      </span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  )
}

const inp = "border rounded px-2 py-1 text-sm bg-white"
const lbl = "block text-gray-600 text-xs mb-0.5"
const btn =
  "bg-black text-white px-3 py-1.5 rounded text-sm hover:opacity-90 disabled:opacity-50"
const chip = "px-2 py-0.5 rounded text-xs bg-gray-100 text-gray-700"
