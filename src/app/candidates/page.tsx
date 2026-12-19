"use client"

import {
  type CardState,
  type Intent,
  decisionBody,
  finishDecision,
  initialCard,
  startDecision,
} from "@/lib/candidates/decision"
import type { Candidate } from "@/lib/candidates/draft"
import {
  type ReviewTargets,
  parseSkillsField,
  suggestTarget,
} from "@/lib/candidates/review"
import type { CandidatesFile } from "@/lib/candidates/store"
import { useEffect, useRef, useState } from "react"

type Loaded = { file: CandidatesFile | null; targets: ReviewTargets }

export default function CandidatesPage() {
  const [data, setData] = useState<Loaded | null>(null)
  const [error, setError] = useState("")
  const [loading, setLoading] = useState(true)
  // Cards put away for this session only: nothing is changed in the data.
  const [hidden, setHidden] = useState<Set<string>>(new Set())

  async function load() {
    setLoading(true)
    try {
      const res = await fetch("/api/candidates")
      const body = await res.json()
      if (!res.ok) {
        setError(body.error ?? "Could not load candidates")
        return
      }
      setError("")
      setData(body)
    } catch {
      setError("Could not load candidates")
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    load()
  }, [])

  // A decided card leaves the list without reloading, so the cards still being
  // edited keep their text.
  function removeCandidate(id: string) {
    setData((prev) =>
      prev?.file
        ? {
            ...prev,
            file: {
              ...prev.file,
              candidates: prev.file.candidates.filter((c) => c.id !== id),
            },
          }
        : prev,
    )
  }

  function hideCandidate(id: string) {
    setHidden((prev) => new Set(prev).add(id))
  }

  if (loading) return <p>Loading…</p>
  if (error) return <p className="text-sm text-red-600">{error}</p>
  if (!data) return null

  if (!data.file) {
    return (
      <div className="space-y-4">
        <h1 className="text-2xl font-bold">Candidates</h1>
        <section className="bg-white border rounded p-4 text-sm space-y-2">
          <p>No candidates have been generated yet.</p>
          <p>
            Run <code className="bg-gray-100 px-1">npm run gen:candidates</code>{" "}
            in a terminal, then reload this page.
          </p>
        </section>
      </div>
    )
  }

  const { file, targets } = data
  const visible = file.candidates.filter((c) => !hidden.has(c.id))
  const hiddenCount = file.candidates.length - visible.length
  return (
    <div className="space-y-6">
      <h1 className="text-2xl font-bold">Candidates</h1>
      <p className="text-sm text-gray-600">
        Generated {new Date(file.generatedAt).toLocaleString()}. Edit the text,
        skills and metric, pick where it belongs, then accept it as a bullet or
        reject it.
      </p>

      <section className="bg-white border rounded p-4 space-y-2">
        <h2 className="font-semibold text-lg">Activity</h2>
        <table className="w-full text-sm">
          <thead className="text-left text-gray-500">
            <tr>
              <th>Metric</th>
              <th>Value</th>
              <th>Source</th>
            </tr>
          </thead>
          <tbody>
            {file.activityMetrics.map((m) => (
              <tr key={`${m.source}-${m.label}`} className="border-t">
                <td>{m.label}</td>
                <td className="font-medium">{m.value}</td>
                <td className="text-gray-500">{m.source}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {file.activityMetrics.length === 0 && (
          <p className="text-sm text-gray-500">No activity was collected.</p>
        )}
      </section>

      {file.warnings.length > 0 && (
        <section className="bg-yellow-50 border border-yellow-300 rounded p-4 text-sm space-y-1">
          <h2 className="font-semibold">Warnings</h2>
          <ul className="list-disc pl-5">
            {file.warnings.map((w) => (
              <li key={w}>{w}</li>
            ))}
          </ul>
        </section>
      )}

      <section className="space-y-4">
        <h2 className="font-semibold text-lg">{visible.length} to review</h2>
        {hiddenCount > 0 && (
          <p className="text-sm text-gray-500">
            {hiddenCount} hidden for this session. Reload the page to see them
            again.
          </p>
        )}
        {visible.length === 0 && hiddenCount === 0 && (
          <p className="text-sm text-gray-500">
            Nothing left to review. Run{" "}
            <code className="bg-gray-100 px-1">npm run gen:candidates</code> for
            a fresh set.
          </p>
        )}
        {visible.map((c) => (
          <CandidateCard
            key={c.id}
            candidate={c}
            targets={targets}
            onDecided={() => removeCandidate(c.id)}
            onHide={() => hideCandidate(c.id)}
          />
        ))}
      </section>
    </div>
  )
}

function CandidateCard({
  candidate,
  targets,
  onDecided,
  onHide,
}: {
  candidate: Candidate
  targets: ReviewTargets
  onDecided: () => void
  onHide: () => void
}) {
  const [text, setText] = useState(candidate.text)
  // The skills field keeps exactly what is typed (commas and spaces included)
  // and is only split into names when the bullet is accepted.
  const [skillsText, setSkillsText] = useState(candidate.skills.join(", "))
  const [metric, setMetric] = useState("")
  const [target, setTarget] = useState(() => {
    const t = suggestTarget(candidate.suggestedTarget, targets)
    return t ? `${t.kind}:${t.id}` : ""
  })
  // The decision state lives in a ref as well as in state: a second click in
  // the same moment reads the ref, which already says "saving", so it cannot send
  // a second request (and so cannot create a second bullet).
  const stateRef = useRef<CardState>(initialCard)
  const [card, setCard] = useState<CardState>(initialCard)
  function setState(next: CardState) {
    stateRef.current = next
    setCard(next)
  }
  const busy = card.phase === "saving"

  async function decide(intent: Intent) {
    const started = startDecision(stateRef.current, intent)
    if (!started) return
    setState(started.state)
    const [kind, id] = target.split(":")
    const body = decisionBody(intent, candidate.id, {
      text,
      skills: parseSkillsField(skillsText),
      metric: metric.trim() ? metric : null,
      target: { kind, id },
    })
    let status: number | null = null
    let error: string | undefined
    let bulletCreated: boolean | undefined
    try {
      const res = await fetch("/api/candidates/decide", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      })
      status = res.status
      if (!res.ok) {
        const result = await res.json().catch(() => ({}))
        error = typeof result.error === "string" ? result.error : undefined
        bulletCreated = result.bulletCreated === true ? true : undefined
      }
    } catch {
      // no answer: status stays null
    }
    const next = finishDecision(stateRef.current, intent, {
      status,
      error,
      bulletCreated,
    })
    setState(next)
    if (next.phase === "done") onDecided()
  }

  return (
    <div className="bg-white border rounded p-4 space-y-3">
      <div className="flex items-center gap-2 text-xs text-gray-500">
        <span>{candidate.theme}</span>
        {candidate.redacted && (
          <span
            className="bg-yellow-100 text-yellow-800 border border-yellow-300 rounded px-1.5 py-0.5"
            title="Client names or secrets were removed from the input or the output"
          >
            redacted
          </span>
        )}
      </div>

      <Field label="Bullet text">
        <textarea
          className={`${inp} h-20`}
          value={text}
          onChange={(e) => setText(e.target.value)}
        />
      </Field>

      <div className="grid grid-cols-2 gap-3">
        <Field label="Skills (comma-separated)">
          <input
            className={inp}
            value={skillsText}
            onChange={(e) => setSkillsText(e.target.value)}
          />
        </Field>
        <Field label="Metric (optional)">
          <input
            className={inp}
            placeholder="e.g. 40% fewer errors"
            value={metric}
            onChange={(e) => setMetric(e.target.value)}
          />
        </Field>
      </div>

      <Field label="Add to">
        <select
          className={inp}
          value={target}
          onChange={(e) => setTarget(e.target.value)}
        >
          <option value="">Choose where it belongs…</option>
          <optgroup label="Experience">
            {targets.experiences.map((e) => (
              <option key={e.id} value={`experience:${e.id}`}>
                {e.role} · {e.company}
              </option>
            ))}
          </optgroup>
          <optgroup label="Projects">
            {targets.projects.map((p) => (
              <option key={p.id} value={`project:${p.id}`}>
                {p.name}
              </option>
            ))}
          </optgroup>
        </select>
        {candidate.suggestedTarget && (
          <span className="text-xs text-gray-500">
            Suggested: {candidate.suggestedTarget.hint}
          </span>
        )}
      </Field>

      {candidate.sourceRefs.length > 0 && (
        <div className="text-xs text-gray-600 flex flex-wrap gap-x-3 gap-y-1">
          <span>Sources:</span>
          {candidate.sourceRefs.map((r) =>
            r.url && /^https?:\/\//i.test(r.url) ? (
              <a
                key={`${r.type}-${r.ref}`}
                href={r.url}
                target="_blank"
                rel="noreferrer"
                className="underline"
              >
                {r.ref}
              </a>
            ) : (
              <span key={`${r.type}-${r.ref}`}>{r.ref}</span>
            ),
          )}
        </div>
      )}

      {card.error && <p className="text-sm text-red-600">{card.error}</p>}
      <div className="flex gap-2">
        {/* A bullet exists whose decision is not saved: only a retry, also while it runs */}
        {card.bulletCreated ? (
          <button
            type="button"
            className={btn}
            disabled={busy}
            onClick={() => decide("retry")}
          >
            Retry saving decision
          </button>
        ) : (
          <>
            <button
              type="button"
              className={btn}
              disabled={busy || !target || !text.trim()}
              onClick={() => decide("accept")}
            >
              Accept
            </button>
            <button
              type="button"
              className={btnDanger}
              disabled={busy}
              onClick={() => decide("reject")}
            >
              Reject
            </button>
          </>
        )}
        <button
          type="button"
          className={btnGhost}
          disabled={busy}
          onClick={onHide}
        >
          Hide
        </button>
      </div>
    </div>
  )
}

function Field({
  label,
  children,
}: { label: string; children: React.ReactNode }) {
  return (
    <label className="block text-sm">
      <span className="block text-gray-600 text-xs mb-0.5">{label}</span>
      {children}
    </label>
  )
}

const inp = "border rounded px-2 py-1 text-sm w-full bg-white"
const btn =
  "bg-black text-white px-3 py-1.5 rounded text-sm hover:opacity-90 disabled:opacity-50"
const btnGhost =
  "border px-3 py-1.5 rounded text-sm hover:bg-gray-50 disabled:opacity-50"
const btnDanger =
  "bg-red-600 text-white px-3 py-1.5 rounded text-sm hover:opacity-90 disabled:opacity-50"
