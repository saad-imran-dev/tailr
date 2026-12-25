"use client"

import { useEffect, useState } from "react"

type Variant = {
  id: string
  name: string
  summary: string
  skillOrder: string[]
  experienceBulletIds: string[]
  projectIds: string[]
  poolBulletIds: string[]
  bulletQuotas: Record<string, number>
  skillQuota: number
}

type Bullet = { id: string; text: string }
type Experience = {
  id: string
  company: string
  role: string
  bullets: Bullet[]
}
type Project = { id: string; name: string }

export default function CvVariantsPage() {
  const [variants, setVariants] = useState<Variant[]>([])
  const [experiences, setExperiences] = useState<Experience[]>([])
  const [projects, setProjects] = useState<Project[]>([])
  const [newName, setNewName] = useState("")
  const [error, setError] = useState("")
  const [loading, setLoading] = useState(true)

  async function loadAll() {
    setLoading(true)
    const [v, e, p] = await Promise.all([
      fetch("/api/cv-variants").then((r) => r.json()),
      fetch("/api/experiences").then((r) => r.json()),
      fetch("/api/projects").then((r) => r.json()),
    ])
    setVariants(v)
    setExperiences(e)
    setProjects(p)
    setLoading(false)
  }

  useEffect(() => {
    loadAll()
  }, [])

  async function add() {
    if (!newName.trim()) return
    const res = await fetch("/api/cv-variants", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: newName }),
    })
    if (!res.ok) {
      setError((await res.json()).error ?? "Could not add variant")
      return
    }
    setError("")
    setNewName("")
    loadAll()
  }

  if (loading) return <p>Loading…</p>

  return (
    <div className="space-y-6">
      <h1 className="text-2xl font-bold">CV variants</h1>
      <section className="bg-white border rounded p-4 space-y-2">
        <div className="flex gap-2">
          <input
            className={`${inp} flex-1`}
            placeholder="Variant name (e.g. Backend)"
            value={newName}
            onChange={(e) => setNewName(e.target.value)}
          />
          <button className={btn} onClick={add}>
            Add variant
          </button>
        </div>
        {error && <p className="text-sm text-red-600">{error}</p>}
      </section>
      {variants.map((v) => (
        <VariantCard
          key={v.id}
          variant={v}
          experiences={experiences}
          projects={projects}
          onChanged={loadAll}
        />
      ))}
    </div>
  )
}

function VariantCard({
  variant,
  experiences,
  projects,
  onChanged,
}: {
  variant: Variant
  experiences: Experience[]
  projects: Project[]
  onChanged: () => void
}) {
  const [v, setV] = useState(variant)
  const [skillsText, setSkillsText] = useState(variant.skillOrder.join("\n"))
  const [error, setError] = useState("")
  useEffect(() => {
    setV(variant)
    setSkillsText(variant.skillOrder.join("\n"))
  }, [variant])

  async function save() {
    const res = await fetch(`/api/cv-variants/${v.id}`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        name: v.name,
        summary: v.summary,
        skillOrder: skillsText
          .split("\n")
          .map((s) => s.trim())
          .filter(Boolean),
        experienceBulletIds: v.experienceBulletIds,
        projectIds: v.projectIds,
        poolBulletIds: v.poolBulletIds,
        bulletQuotas: v.bulletQuotas,
        skillQuota: v.skillQuota,
      }),
    })
    if (!res.ok) {
      setError((await res.json()).error ?? "Save failed")
      return
    }
    setError("")
    onChanged()
  }
  async function generate() {
    if (
      !confirm(
        "Replace the pool and the bullet quotas with generated ones? Your edits to them are lost.",
      )
    )
      return
    const res = await fetch(`/api/cv-variants/${v.id}/pool`, { method: "POST" })
    if (!res.ok) {
      setError((await res.json()).error ?? "Could not generate the pool")
      return
    }
    setError("")
    onChanged()
  }
  async function del() {
    if (!confirm("Delete variant?")) return
    await fetch(`/api/cv-variants/${v.id}`, { method: "DELETE" })
    onChanged()
  }

  function toggle(key: "projectIds", id: string) {
    setV((prev) => ({
      ...prev,
      [key]: prev[key].includes(id)
        ? prev[key].filter((x) => x !== id)
        : [...prev[key], id],
    }))
  }
  // A default bullet is always in the pool: turning one on adds it to the pool,
  // and taking a bullet out of the pool takes it out of the defaults too.
  const inPool = (id: string) =>
    v.poolBulletIds.includes(id) || v.experienceBulletIds.includes(id)
  function toggleDefault(id: string) {
    setV((prev) => {
      const on = prev.experienceBulletIds.includes(id)
      return {
        ...prev,
        experienceBulletIds: on
          ? prev.experienceBulletIds.filter((x) => x !== id)
          : [...prev.experienceBulletIds, id],
        poolBulletIds: prev.poolBulletIds.includes(id)
          ? prev.poolBulletIds
          : [...prev.poolBulletIds, id],
      }
    })
  }
  function togglePool(id: string) {
    setV((prev) => {
      const on =
        prev.poolBulletIds.includes(id) || prev.experienceBulletIds.includes(id)
      return {
        ...prev,
        poolBulletIds: on
          ? prev.poolBulletIds.filter((x) => x !== id)
          : [...prev.poolBulletIds, id],
        experienceBulletIds: on
          ? prev.experienceBulletIds.filter((x) => x !== id)
          : prev.experienceBulletIds,
      }
    })
  }
  const quotaOf = (e: Experience) =>
    v.bulletQuotas[e.id] ??
    e.bullets.filter((b) => v.experienceBulletIds.includes(b.id)).length

  return (
    <section className="bg-white border rounded p-4 space-y-3">
      <Field label="Name">
        <input
          className={inp}
          value={v.name}
          onChange={(e) => setV({ ...v, name: e.target.value })}
        />
      </Field>
      <Field label="Summary">
        <textarea
          className={`${inp} h-24`}
          value={v.summary}
          onChange={(e) => setV({ ...v, summary: e.target.value })}
        />
      </Field>
      <Field label="Skill order (one skill per line)">
        <textarea
          className={`${inp} h-32`}
          value={skillsText}
          onChange={(e) => setSkillsText(e.target.value)}
        />
      </Field>
      <Field label="Skills to show (the job's skills first, then this order)">
        <input
          type="number"
          min={1}
          max={60}
          className={`${inp} w-24`}
          value={v.skillQuota}
          onChange={(e) =>
            setV({ ...v, skillQuota: Math.max(1, Number(e.target.value) || 1) })
          }
        />
      </Field>
      <div className="space-y-2">
        <div className="flex items-center gap-3">
          <div className="text-sm font-medium text-gray-600">Bullets</div>
          <button className={btnSm} onClick={generate}>
            Generate pool
          </button>
        </div>
        <p className="text-xs text-gray-500">
          Each job ranks the pool and shows the top number for each role. The
          default is what shows when a job gives nothing to rank by, and wins a
          tie.
        </p>
        {experiences.map((e) => (
          <div key={e.id} className="border rounded p-2 bg-gray-50 space-y-1">
            <div className="text-sm font-medium">
              {e.role} · {e.company}
            </div>
            <label className="flex items-center gap-2 text-xs text-gray-600">
              Bullets to show
              <input
                type="number"
                min={0}
                max={50}
                className={`${inp} w-16`}
                value={quotaOf(e)}
                onChange={(ev) =>
                  setV({
                    ...v,
                    bulletQuotas: {
                      ...v.bulletQuotas,
                      [e.id]: Math.max(0, Number(ev.target.value) || 0),
                    },
                  })
                }
              />
              of {e.bullets.filter((b) => inPool(b.id)).length} in the pool
            </label>
            {e.bullets.map((b) => (
              <div key={b.id} className="flex gap-3 text-sm">
                <label className="flex gap-1 text-xs text-gray-600 shrink-0">
                  <input
                    type="checkbox"
                    checked={inPool(b.id)}
                    onChange={() => togglePool(b.id)}
                  />
                  pool
                </label>
                <label className="flex gap-1 text-xs text-gray-600 shrink-0">
                  <input
                    type="checkbox"
                    checked={v.experienceBulletIds.includes(b.id)}
                    onChange={() => toggleDefault(b.id)}
                  />
                  default
                </label>
                <span>{b.text}</span>
              </div>
            ))}
          </div>
        ))}
      </div>
      <div className="space-y-1">
        <div className="text-sm font-medium text-gray-600">
          Projects (all of these are shown, as they are)
        </div>
        {projects.map((p) => (
          <label key={p.id} className="flex gap-2 text-sm">
            <input
              type="checkbox"
              checked={v.projectIds.includes(p.id)}
              onChange={() => toggle("projectIds", p.id)}
            />
            {p.name}
          </label>
        ))}
      </div>
      {error && <p className="text-sm text-red-600">{error}</p>}
      <div className="flex gap-2">
        <button className={btnSm} onClick={save}>
          Save
        </button>
        <button className={btnDanger} onClick={del}>
          Delete
        </button>
      </div>
    </section>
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
const btn = "bg-black text-white px-3 py-1.5 rounded text-sm hover:opacity-90"
const btnSm = "bg-black text-white px-2 py-1 rounded text-xs hover:opacity-90"
const btnDanger =
  "bg-red-600 text-white px-2 py-1 rounded text-xs hover:opacity-90"
