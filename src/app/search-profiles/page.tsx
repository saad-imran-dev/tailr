"use client"

import { parseListField } from "@/lib/search-profiles"
import { useEffect, useState } from "react"

type SearchProfile = {
  id: string
  name: string
  enabled: boolean
  jobTypes: string[]
  countries: string[]
  locations: string[]
  remote: string
  queries: string[]
  excludeKeywords: string[]
  excludeCompanies: string[]
  languages: string[]
  maxHoursPerWeek: number | null
  requireSponsorshipSignal: boolean
  workRightsAuthorized: string | null
  workRightsNeedsSponsorship: string | null
  availabilityAnswer: string | null
  salaryFloor: number | null
  salaryAnswer: string | null
  minScore: number
  cvVariantIds: string[]
}

type CvVariant = { id: string; name: string }

const JOB_TYPES = ["internship", "part_time", "student_job", "full_time"]
const REMOTE = ["any", "onsite", "hybrid", "remote"]

const LIST_KEYS = [
  "countries",
  "locations",
  "queries",
  "excludeKeywords",
  "excludeCompanies",
] as const
type ListKey = (typeof LIST_KEYS)[number]

const toListText = (p: SearchProfile) =>
  Object.fromEntries(LIST_KEYS.map((k) => [k, p[k].join("\n")])) as Record<
    ListKey,
    string
  >

const orNull = (v: string | null) => (v?.trim() ? v.trim() : null)
const numOrNull = (v: string) => (v.trim() === "" ? null : Number(v))

export default function SearchProfilesPage() {
  const [profiles, setProfiles] = useState<SearchProfile[]>([])
  const [variants, setVariants] = useState<CvVariant[]>([])
  const [newName, setNewName] = useState("")
  const [error, setError] = useState("")
  const [loading, setLoading] = useState(true)

  async function loadAll() {
    setLoading(true)
    const [p, v] = await Promise.all([
      fetch("/api/search-profiles").then((r) => r.json()),
      fetch("/api/cv-variants").then((r) => r.json()),
    ])
    setProfiles(p)
    setVariants(v)
    setLoading(false)
  }

  useEffect(() => {
    loadAll()
  }, [])

  async function add() {
    if (!newName.trim()) return
    const res = await fetch("/api/search-profiles", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: newName }),
    })
    if (!res.ok) {
      setError((await res.json()).error ?? "Could not add profile")
      return
    }
    setError("")
    setNewName("")
    loadAll()
  }

  async function addStarters() {
    await fetch("/api/search-profiles/starters", { method: "POST" })
    loadAll()
  }

  if (loading) return <p>Loading…</p>

  return (
    <div className="space-y-6">
      <h1 className="text-2xl font-bold">Search profiles</h1>
      <section className="bg-white border rounded p-4 space-y-2">
        <div className="flex gap-2">
          <input
            className={`${inp} flex-1`}
            placeholder="Profile name"
            value={newName}
            onChange={(e) => setNewName(e.target.value)}
          />
          <button className={btn} onClick={add}>
            Add profile
          </button>
          <button className={btn} onClick={addStarters}>
            Add starter profiles
          </button>
        </div>
        {error && <p className="text-sm text-red-600">{error}</p>}
      </section>
      {profiles.map((p) => (
        <ProfileCard
          key={p.id}
          profile={p}
          variants={variants}
          onChanged={loadAll}
        />
      ))}
    </div>
  )
}

function ProfileCard({
  profile,
  variants,
  onChanged,
}: {
  profile: SearchProfile
  variants: CvVariant[]
  onChanged: () => void
}) {
  const [p, setP] = useState(profile)
  const [listText, setListText] = useState(toListText(profile))
  const [error, setError] = useState("")
  useEffect(() => {
    setP(profile)
    setListText(toListText(profile))
  }, [profile])

  const missingRights =
    !p.workRightsAuthorized?.trim() || !p.workRightsNeedsSponsorship?.trim()

  async function save() {
    const res = await fetch(`/api/search-profiles/${p.id}`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        name: p.name,
        enabled: p.enabled,
        jobTypes: p.jobTypes,
        countries: parseListField(listText.countries),
        locations: parseListField(listText.locations),
        remote: p.remote,
        queries: parseListField(listText.queries),
        excludeKeywords: parseListField(listText.excludeKeywords),
        excludeCompanies: parseListField(listText.excludeCompanies),
        languages: p.languages,
        maxHoursPerWeek: p.maxHoursPerWeek,
        requireSponsorshipSignal: p.requireSponsorshipSignal,
        workRightsAuthorized: orNull(p.workRightsAuthorized),
        workRightsNeedsSponsorship: orNull(p.workRightsNeedsSponsorship),
        availabilityAnswer: orNull(p.availabilityAnswer),
        salaryFloor: p.salaryFloor,
        salaryAnswer: orNull(p.salaryAnswer),
        minScore: p.minScore,
        cvVariantIds: p.cvVariantIds,
      }),
    })
    if (!res.ok) {
      setError((await res.json()).error ?? "Save failed")
      return
    }
    setError("")
    onChanged()
  }
  async function del() {
    if (!confirm("Delete search profile?")) return
    await fetch(`/api/search-profiles/${p.id}`, { method: "DELETE" })
    onChanged()
  }

  function toggle(key: "jobTypes" | "cvVariantIds", value: string) {
    setP((prev) => ({
      ...prev,
      [key]: prev[key].includes(value)
        ? prev[key].filter((x) => x !== value)
        : [...prev[key], value],
    }))
  }

  const listField = (label: string, key: ListKey) => (
    <Field label={`${label} (one per line)`}>
      <textarea
        className={`${inp} h-24`}
        value={listText[key]}
        onChange={(e) => setListText({ ...listText, [key]: e.target.value })}
      />
    </Field>
  )

  return (
    <section className="bg-white border rounded p-4 space-y-3">
      {missingRights && (
        <p className="text-sm bg-yellow-50 border border-yellow-300 rounded px-2 py-1">
          Work-rights answers are missing. Fill in both before this profile
          counts towards readiness.
        </p>
      )}
      <div className="grid grid-cols-2 gap-3">
        <Field label="Name">
          <input
            className={inp}
            value={p.name}
            onChange={(e) => setP({ ...p, name: e.target.value })}
          />
        </Field>
        <label className="flex items-end gap-2 text-sm">
          <input
            type="checkbox"
            checked={p.enabled}
            onChange={(e) => setP({ ...p, enabled: e.target.checked })}
          />
          Enabled
        </label>
        <div className="col-span-2 flex flex-wrap gap-3 text-sm">
          {JOB_TYPES.map((t) => (
            <label key={t} className="flex gap-1">
              <input
                type="checkbox"
                checked={p.jobTypes.includes(t)}
                onChange={() => toggle("jobTypes", t)}
              />
              {t}
            </label>
          ))}
        </div>
        <Field label="Remote">
          <select
            className={inp}
            value={p.remote}
            onChange={(e) => setP({ ...p, remote: e.target.value })}
          >
            {REMOTE.map((r) => (
              <option key={r}>{r}</option>
            ))}
          </select>
        </Field>
        <Field label="Min score (1-5)">
          <input
            type="number"
            step="0.1"
            min={1}
            max={5}
            className={inp}
            value={p.minScore}
            onChange={(e) => setP({ ...p, minScore: Number(e.target.value) })}
          />
        </Field>
        {listField("Countries", "countries")}
        {listField("Locations", "locations")}
        {listField("Queries", "queries")}
        {listField("Exclude keywords", "excludeKeywords")}
        {listField("Exclude companies", "excludeCompanies")}
        <Field label="Languages">
          <input className={inp} value={p.languages.join(", ")} disabled />
        </Field>
        <Field label="Max hours per week">
          <input
            type="number"
            className={inp}
            value={p.maxHoursPerWeek ?? ""}
            onChange={(e) =>
              setP({ ...p, maxHoursPerWeek: numOrNull(e.target.value) })
            }
          />
        </Field>
        <Field label="Salary floor">
          <input
            type="number"
            className={inp}
            value={p.salaryFloor ?? ""}
            onChange={(e) =>
              setP({ ...p, salaryFloor: numOrNull(e.target.value) })
            }
          />
        </Field>
        <label className="flex items-end gap-2 text-sm">
          <input
            type="checkbox"
            checked={p.requireSponsorshipSignal}
            onChange={(e) =>
              setP({ ...p, requireSponsorshipSignal: e.target.checked })
            }
          />
          Require a sponsorship signal
        </label>
        <Field label="Work rights: authorized to work?">
          <input
            className={inp}
            value={p.workRightsAuthorized ?? ""}
            onChange={(e) =>
              setP({ ...p, workRightsAuthorized: e.target.value })
            }
          />
        </Field>
        <Field label="Work rights: needs sponsorship?">
          <input
            className={inp}
            value={p.workRightsNeedsSponsorship ?? ""}
            onChange={(e) =>
              setP({ ...p, workRightsNeedsSponsorship: e.target.value })
            }
          />
        </Field>
        <Field label="Availability answer">
          <input
            className={inp}
            value={p.availabilityAnswer ?? ""}
            onChange={(e) => setP({ ...p, availabilityAnswer: e.target.value })}
          />
        </Field>
        <Field label="Salary answer">
          <input
            className={inp}
            value={p.salaryAnswer ?? ""}
            onChange={(e) => setP({ ...p, salaryAnswer: e.target.value })}
          />
        </Field>
      </div>
      <div className="space-y-1">
        <div className="text-sm font-medium text-gray-600">CV variants</div>
        <div className="flex flex-wrap gap-3 text-sm">
          {variants.map((v) => (
            <label key={v.id} className="flex gap-1">
              <input
                type="checkbox"
                checked={p.cvVariantIds.includes(v.id)}
                onChange={() => toggle("cvVariantIds", v.id)}
              />
              {v.name}
            </label>
          ))}
        </div>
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
