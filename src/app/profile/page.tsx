"use client"

import { useEffect, useState } from "react"

type Skill = {
  id: string
  name: string
  category: string
  proficiency: number
  yearsExperience: number
  notes: string | null
}

type Bullet = { id: string; text: string; order: number; skills: Skill[] }

type Experience = {
  id: string
  company: string
  role: string
  location: string | null
  startDate: string
  endDate: string | null
  order: number
  bullets: Bullet[]
}

type Project = {
  id: string
  name: string
  description: string
  techUsed: string
  link: string | null
  order: number
  bullets: Bullet[]
}

type Education = {
  id: string
  institution: string
  degree: string
  field: string | null
  country: string | null
  startDate: string
  endDate: string | null
  order: number
}

type Profile = {
  id?: string
  name: string
  email: string
  phone: string | null
  location: string | null
  summary: string
  githubUrl: string | null
  linkedinUrl: string | null
  portfolioUrl: string | null
}

const EMPTY_PROFILE: Profile = {
  name: "",
  email: "",
  phone: "",
  location: "",
  summary: "",
  githubUrl: "",
  linkedinUrl: "",
  portfolioUrl: "",
}

export default function ProfilePage() {
  const [profile, setProfile] = useState<Profile>(EMPTY_PROFILE)
  const [skills, setSkills] = useState<Skill[]>([])
  const [experiences, setExperiences] = useState<Experience[]>([])
  const [projects, setProjects] = useState<Project[]>([])
  const [education, setEducation] = useState<Education[]>([])
  const [loading, setLoading] = useState(true)

  async function loadAll() {
    setLoading(true)
    const [p, s, e, pr, ed] = await Promise.all([
      fetch("/api/profile").then((r) => r.json()),
      fetch("/api/skills").then((r) => r.json()),
      fetch("/api/experiences").then((r) => r.json()),
      fetch("/api/projects").then((r) => r.json()),
      fetch("/api/education").then((r) => r.json()),
    ])
    setProfile(p ?? EMPTY_PROFILE)
    setSkills(s)
    setExperiences(e.map(toExperience))
    setProjects(pr.map(toProject))
    setEducation(ed.map(toEducation))
    setLoading(false)
  }

  useEffect(() => {
    loadAll()
  }, [])

  if (loading) return <p>Loading…</p>

  return (
    <div className="space-y-10">
      <h1 className="text-2xl font-bold">Profile</h1>
      <ProfileForm profile={profile} onSaved={loadAll} />
      <SkillsSection skills={skills} onChanged={loadAll} />
      <ExperiencesSection
        experiences={experiences}
        skills={skills}
        onChanged={loadAll}
      />
      <ProjectsSection
        projects={projects}
        skills={skills}
        onChanged={loadAll}
      />
      <EducationSection education={education} onChanged={loadAll} />
    </div>
  )
}

function toExperience(e: any): Experience {
  return {
    ...e,
    startDate: e.startDate?.slice(0, 10) ?? "",
    endDate: e.endDate ? e.endDate.slice(0, 10) : null,
    bullets: (e.bullets ?? []).map((b: any) => ({
      ...b,
      skills: b.skills ?? [],
    })),
  }
}
function toProject(p: any): Project {
  return {
    ...p,
    bullets: (p.bullets ?? []).map((b: any) => ({
      ...b,
      skills: b.skills ?? [],
    })),
  }
}
function toEducation(e: any): Education {
  return {
    ...e,
    startDate: e.startDate?.slice(0, 10) ?? "",
    endDate: e.endDate ? e.endDate.slice(0, 10) : null,
  }
}

// ---------------- Profile ----------------
function ProfileForm({
  profile,
  onSaved,
}: { profile: Profile; onSaved: () => void }) {
  const [form, setForm] = useState(profile)
  const [saving, setSaving] = useState(false)

  useEffect(() => setForm(profile), [profile])

  async function save() {
    setSaving(true)
    await fetch("/api/profile", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(form),
    })
    setSaving(false)
    onSaved()
  }

  return (
    <section className="bg-white border rounded p-4 space-y-3">
      <h2 className="font-semibold text-lg">Basics</h2>
      <div className="grid grid-cols-2 gap-3">
        <Field label="Name">
          <input
            className={inp}
            value={form.name}
            onChange={(e) => setForm({ ...form, name: e.target.value })}
          />
        </Field>
        <Field label="Email">
          <input
            className={inp}
            value={form.email}
            onChange={(e) => setForm({ ...form, email: e.target.value })}
          />
        </Field>
        <Field label="Phone">
          <input
            className={inp}
            value={form.phone ?? ""}
            onChange={(e) => setForm({ ...form, phone: e.target.value })}
          />
        </Field>
        <Field label="Location">
          <input
            className={inp}
            value={form.location ?? ""}
            onChange={(e) => setForm({ ...form, location: e.target.value })}
          />
        </Field>
        <Field label="GitHub URL">
          <input
            className={inp}
            value={form.githubUrl ?? ""}
            onChange={(e) => setForm({ ...form, githubUrl: e.target.value })}
          />
        </Field>
        <Field label="LinkedIn URL">
          <input
            className={inp}
            value={form.linkedinUrl ?? ""}
            onChange={(e) => setForm({ ...form, linkedinUrl: e.target.value })}
          />
        </Field>
        <Field label="Portfolio URL" wide>
          <input
            className={inp}
            value={form.portfolioUrl ?? ""}
            onChange={(e) => setForm({ ...form, portfolioUrl: e.target.value })}
          />
        </Field>
      </div>
      <Field label="Summary">
        <textarea
          className={`${inp} h-24`}
          value={form.summary}
          onChange={(e) => setForm({ ...form, summary: e.target.value })}
        />
      </Field>
      <button className={btn} disabled={saving} onClick={save}>
        {saving ? "Saving…" : "Save profile"}
      </button>
    </section>
  )
}

// ---------------- Skills ----------------
function SkillsSection({
  skills,
  onChanged,
}: { skills: Skill[]; onChanged: () => void }) {
  const [newSkill, setNewSkill] = useState({
    name: "",
    category: "Languages",
    proficiency: 3,
    yearsExperience: 1,
    notes: "",
  })

  async function add() {
    if (!newSkill.name.trim()) return
    await fetch("/api/skills", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(newSkill),
    })
    setNewSkill({
      name: "",
      category: "Languages",
      proficiency: 3,
      yearsExperience: 1,
      notes: "",
    })
    onChanged()
  }

  async function update(s: Skill) {
    await fetch(`/api/skills/${s.id}`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(s),
    })
    onChanged()
  }
  async function del(id: string) {
    if (!confirm("Delete skill?")) return
    await fetch(`/api/skills/${id}`, { method: "DELETE" })
    onChanged()
  }

  return (
    <section className="bg-white border rounded p-4 space-y-3">
      <h2 className="font-semibold text-lg">Skills</h2>
      <table className="w-full text-sm">
        <thead className="text-left text-gray-500">
          <tr>
            <th>Name</th>
            <th>Category</th>
            <th>Prof.</th>
            <th>Years</th>
            <th>Notes</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {skills.map((s) => (
            <SkillRow
              key={s.id}
              skill={s}
              onSave={update}
              onDelete={() => del(s.id)}
            />
          ))}
          <tr className="border-t">
            <td>
              <input
                className={inp}
                placeholder="New skill"
                value={newSkill.name}
                onChange={(e) =>
                  setNewSkill({ ...newSkill, name: e.target.value })
                }
              />
            </td>
            <td>
              <input
                className={inp}
                value={newSkill.category}
                onChange={(e) =>
                  setNewSkill({ ...newSkill, category: e.target.value })
                }
              />
            </td>
            <td>
              <input
                type="number"
                min={1}
                max={5}
                className={inp}
                value={newSkill.proficiency}
                onChange={(e) =>
                  setNewSkill({
                    ...newSkill,
                    proficiency: Number(e.target.value),
                  })
                }
              />
            </td>
            <td>
              <input
                type="number"
                step="0.5"
                className={inp}
                value={newSkill.yearsExperience}
                onChange={(e) =>
                  setNewSkill({
                    ...newSkill,
                    yearsExperience: Number(e.target.value),
                  })
                }
              />
            </td>
            <td>
              <input
                className={inp}
                value={newSkill.notes}
                onChange={(e) =>
                  setNewSkill({ ...newSkill, notes: e.target.value })
                }
              />
            </td>
            <td>
              <button className={btn} onClick={add}>
                Add
              </button>
            </td>
          </tr>
        </tbody>
      </table>
    </section>
  )
}

function SkillRow({
  skill,
  onSave,
  onDelete,
}: { skill: Skill; onSave: (s: Skill) => void; onDelete: () => void }) {
  const [s, setS] = useState(skill)
  useEffect(() => setS(skill), [skill])
  return (
    <tr>
      <td>
        <input
          className={inp}
          value={s.name}
          onChange={(e) => setS({ ...s, name: e.target.value })}
        />
      </td>
      <td>
        <input
          className={inp}
          value={s.category}
          onChange={(e) => setS({ ...s, category: e.target.value })}
        />
      </td>
      <td>
        <input
          type="number"
          min={1}
          max={5}
          className={inp}
          value={s.proficiency}
          onChange={(e) => setS({ ...s, proficiency: Number(e.target.value) })}
        />
      </td>
      <td>
        <input
          type="number"
          step="0.5"
          className={inp}
          value={s.yearsExperience}
          onChange={(e) =>
            setS({ ...s, yearsExperience: Number(e.target.value) })
          }
        />
      </td>
      <td>
        <input
          className={inp}
          value={s.notes ?? ""}
          onChange={(e) => setS({ ...s, notes: e.target.value })}
        />
      </td>
      <td className="flex gap-1">
        <button className={btnSm} onClick={() => onSave(s)}>
          Save
        </button>
        <button className={btnDanger} onClick={onDelete}>
          ×
        </button>
      </td>
    </tr>
  )
}

// ---------------- Experiences ----------------
function ExperiencesSection({
  experiences,
  skills,
  onChanged,
}: { experiences: Experience[]; skills: Skill[]; onChanged: () => void }) {
  async function add() {
    await fetch("/api/experiences", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        company: "New Company",
        role: "Role",
        location: "",
        startDate: new Date().toISOString().slice(0, 10),
        endDate: null,
        order: experiences.length,
      }),
    })
    onChanged()
  }

  return (
    <section className="bg-white border rounded p-4 space-y-3">
      <div className="flex justify-between items-center">
        <h2 className="font-semibold text-lg">Experience</h2>
        <button className={btn} onClick={add}>
          + Add experience
        </button>
      </div>
      <div className="space-y-4">
        {experiences.map((e) => (
          <ExperienceCard
            key={e.id}
            experience={e}
            skills={skills}
            onChanged={onChanged}
          />
        ))}
      </div>
    </section>
  )
}

function ExperienceCard({
  experience,
  skills,
  onChanged,
}: { experience: Experience; skills: Skill[]; onChanged: () => void }) {
  const [e, setE] = useState(experience)
  const [newBullet, setNewBullet] = useState("")
  useEffect(() => setE(experience), [experience])

  async function save() {
    await fetch(`/api/experiences/${e.id}`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(e),
    })
    onChanged()
  }
  async function del() {
    if (!confirm("Delete experience?")) return
    await fetch(`/api/experiences/${e.id}`, { method: "DELETE" })
    onChanged()
  }
  async function addBullet() {
    if (!newBullet.trim()) return
    await fetch(`/api/experiences/${e.id}/bullets`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        text: newBullet,
        order: e.bullets.length,
        skillIds: [],
      }),
    })
    setNewBullet("")
    onChanged()
  }

  return (
    <div className="border rounded p-3 space-y-2 bg-gray-50">
      <div className="grid grid-cols-2 gap-2">
        <Field label="Company">
          <input
            className={inp}
            value={e.company}
            onChange={(ev) => setE({ ...e, company: ev.target.value })}
          />
        </Field>
        <Field label="Role">
          <input
            className={inp}
            value={e.role}
            onChange={(ev) => setE({ ...e, role: ev.target.value })}
          />
        </Field>
        <Field label="Location">
          <input
            className={inp}
            value={e.location ?? ""}
            onChange={(ev) => setE({ ...e, location: ev.target.value })}
          />
        </Field>
        <Field label="Order">
          <input
            type="number"
            className={inp}
            value={e.order}
            onChange={(ev) => setE({ ...e, order: Number(ev.target.value) })}
          />
        </Field>
        <Field label="Start">
          <input
            type="date"
            className={inp}
            value={e.startDate}
            onChange={(ev) => setE({ ...e, startDate: ev.target.value })}
          />
        </Field>
        <Field label="End (blank = current)">
          <input
            type="date"
            className={inp}
            value={e.endDate ?? ""}
            onChange={(ev) => setE({ ...e, endDate: ev.target.value || null })}
          />
        </Field>
      </div>
      <div className="flex gap-2">
        <button className={btnSm} onClick={save}>
          Save
        </button>
        <button className={btnDanger} onClick={del}>
          Delete
        </button>
      </div>
      <div className="space-y-1">
        <div className="text-sm font-medium text-gray-600">Bullets</div>
        {e.bullets.map((b) => (
          <BulletRow
            key={b.id}
            bullet={b}
            skills={skills}
            endpoint={`/api/experience-bullets/${b.id}`}
            onChanged={onChanged}
          />
        ))}
        <div className="flex gap-2">
          <input
            className={`${inp} flex-1`}
            placeholder="New bullet"
            value={newBullet}
            onChange={(ev) => setNewBullet(ev.target.value)}
          />
          <button className={btnSm} onClick={addBullet}>
            + Add bullet
          </button>
        </div>
      </div>
    </div>
  )
}

function BulletRow({
  bullet,
  skills,
  endpoint,
  onChanged,
}: {
  bullet: Bullet
  skills: Skill[]
  endpoint: string
  onChanged: () => void
}) {
  const [text, setText] = useState(bullet.text)
  const [skillIds, setSkillIds] = useState<string[]>(
    bullet.skills.map((s) => s.id),
  )
  useEffect(() => {
    setText(bullet.text)
    setSkillIds(bullet.skills.map((s) => s.id))
  }, [bullet])

  async function save() {
    await fetch(endpoint, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ text, order: bullet.order, skillIds }),
    })
    onChanged()
  }
  async function del() {
    if (!confirm("Delete bullet?")) return
    await fetch(endpoint, { method: "DELETE" })
    onChanged()
  }

  function toggle(id: string) {
    setSkillIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id],
    )
  }

  return (
    <div className="border rounded p-2 bg-white">
      <textarea
        className={`${inp} w-full h-16`}
        value={text}
        onChange={(e) => setText(e.target.value)}
      />
      <div className="flex flex-wrap gap-1 mt-1">
        {skills.map((s) => (
          <label
            key={s.id}
            className={`text-xs px-2 py-0.5 border rounded cursor-pointer ${skillIds.includes(s.id) ? "bg-black text-white" : "bg-white"}`}
          >
            <input
              type="checkbox"
              className="hidden"
              checked={skillIds.includes(s.id)}
              onChange={() => toggle(s.id)}
            />
            {s.name}
          </label>
        ))}
      </div>
      <div className="flex gap-1 mt-1">
        <button className={btnSm} onClick={save}>
          Save
        </button>
        <button className={btnDanger} onClick={del}>
          ×
        </button>
      </div>
    </div>
  )
}

// ---------------- Projects ----------------
function ProjectsSection({
  projects,
  skills,
  onChanged,
}: { projects: Project[]; skills: Skill[]; onChanged: () => void }) {
  const [importing, setImporting] = useState(false)
  async function add() {
    await fetch("/api/projects", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        name: "New Project",
        description: "Description",
        techUsed: "",
        link: "",
        order: projects.length,
      }),
    })
    onChanged()
  }
  async function importFromGithub() {
    setImporting(true)
    try {
      const res = await fetch("/api/projects/import-github", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ limit: 5 }),
      })
      const data = await res.json()
      if (!res.ok) {
        alert(data.error ?? "Import failed")
        return
      }
      alert(`Imported ${data.imported} project(s) from GitHub.`)
      onChanged()
    } finally {
      setImporting(false)
    }
  }
  return (
    <section className="bg-white border rounded p-4 space-y-3">
      <div className="flex justify-between items-center">
        <h2 className="font-semibold text-lg">Projects</h2>
        <div className="flex gap-2">
          <button
            className={btn}
            onClick={importFromGithub}
            disabled={importing}
          >
            {importing ? "Importing…" : "Import from GitHub"}
          </button>
          <button className={btn} onClick={add}>
            + Add project
          </button>
        </div>
      </div>
      <div className="space-y-4">
        {projects.map((p) => (
          <ProjectCard
            key={p.id}
            project={p}
            skills={skills}
            onChanged={onChanged}
          />
        ))}
      </div>
    </section>
  )
}

function ProjectCard({
  project,
  skills,
  onChanged,
}: { project: Project; skills: Skill[]; onChanged: () => void }) {
  const [p, setP] = useState(project)
  const [newBullet, setNewBullet] = useState("")
  useEffect(() => setP(project), [project])

  async function save() {
    await fetch(`/api/projects/${p.id}`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(p),
    })
    onChanged()
  }
  async function del() {
    if (!confirm("Delete project?")) return
    await fetch(`/api/projects/${p.id}`, { method: "DELETE" })
    onChanged()
  }
  async function addBullet() {
    if (!newBullet.trim()) return
    await fetch(`/api/projects/${p.id}/bullets`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        text: newBullet,
        order: p.bullets.length,
        skillIds: [],
      }),
    })
    setNewBullet("")
    onChanged()
  }

  return (
    <div className="border rounded p-3 space-y-2 bg-gray-50">
      <div className="grid grid-cols-2 gap-2">
        <Field label="Name">
          <input
            className={inp}
            value={p.name}
            onChange={(e) => setP({ ...p, name: e.target.value })}
          />
        </Field>
        <Field label="Link">
          <input
            className={inp}
            value={p.link ?? ""}
            onChange={(e) => setP({ ...p, link: e.target.value })}
          />
        </Field>
        <Field label="Tech used" wide>
          <input
            className={inp}
            value={p.techUsed}
            onChange={(e) => setP({ ...p, techUsed: e.target.value })}
          />
        </Field>
        <Field label="Order">
          <input
            type="number"
            className={inp}
            value={p.order}
            onChange={(e) => setP({ ...p, order: Number(e.target.value) })}
          />
        </Field>
      </div>
      <Field label="Description">
        <textarea
          className={`${inp} h-20`}
          value={p.description}
          onChange={(e) => setP({ ...p, description: e.target.value })}
        />
      </Field>
      <div className="flex gap-2">
        <button className={btnSm} onClick={save}>
          Save
        </button>
        <button className={btnDanger} onClick={del}>
          Delete
        </button>
      </div>
      <div className="space-y-1">
        <div className="text-sm font-medium text-gray-600">Bullets</div>
        {p.bullets.map((b) => (
          <BulletRow
            key={b.id}
            bullet={b}
            skills={skills}
            endpoint={`/api/project-bullets/${b.id}`}
            onChanged={onChanged}
          />
        ))}
        <div className="flex gap-2">
          <input
            className={`${inp} flex-1`}
            placeholder="New bullet"
            value={newBullet}
            onChange={(e) => setNewBullet(e.target.value)}
          />
          <button className={btnSm} onClick={addBullet}>
            + Add bullet
          </button>
        </div>
      </div>
    </div>
  )
}

// ---------------- Education ----------------
function EducationSection({
  education,
  onChanged,
}: { education: Education[]; onChanged: () => void }) {
  async function add() {
    await fetch("/api/education", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        institution: "Institution",
        degree: "Degree",
        field: "",
        country: "",
        startDate: new Date().toISOString().slice(0, 10),
        endDate: null,
        order: education.length,
      }),
    })
    onChanged()
  }
  return (
    <section className="bg-white border rounded p-4 space-y-3">
      <div className="flex justify-between items-center">
        <h2 className="font-semibold text-lg">Education</h2>
        <button className={btn} onClick={add}>
          + Add education
        </button>
      </div>
      <div className="space-y-3">
        {education.map((ed) => (
          <EducationCard key={ed.id} education={ed} onChanged={onChanged} />
        ))}
      </div>
    </section>
  )
}

function EducationCard({
  education,
  onChanged,
}: { education: Education; onChanged: () => void }) {
  const [e, setE] = useState(education)
  useEffect(() => setE(education), [education])
  async function save() {
    await fetch(`/api/education/${e.id}`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(e),
    })
    onChanged()
  }
  async function del() {
    if (!confirm("Delete education?")) return
    await fetch(`/api/education/${e.id}`, { method: "DELETE" })
    onChanged()
  }
  return (
    <div className="border rounded p-3 bg-gray-50 grid grid-cols-2 gap-2">
      <Field label="Institution">
        <input
          className={inp}
          value={e.institution}
          onChange={(ev) => setE({ ...e, institution: ev.target.value })}
        />
      </Field>
      <Field label="Degree">
        <input
          className={inp}
          value={e.degree}
          onChange={(ev) => setE({ ...e, degree: ev.target.value })}
        />
      </Field>
      <Field label="Field">
        <input
          className={inp}
          value={e.field ?? ""}
          onChange={(ev) => setE({ ...e, field: ev.target.value })}
        />
      </Field>
      <Field label="Country">
        <input
          className={inp}
          value={e.country ?? ""}
          onChange={(ev) => setE({ ...e, country: ev.target.value })}
        />
      </Field>
      <Field label="Order">
        <input
          type="number"
          className={inp}
          value={e.order}
          onChange={(ev) => setE({ ...e, order: Number(ev.target.value) })}
        />
      </Field>
      <Field label="Start">
        <input
          type="date"
          className={inp}
          value={e.startDate}
          onChange={(ev) => setE({ ...e, startDate: ev.target.value })}
        />
      </Field>
      <Field label="End">
        <input
          type="date"
          className={inp}
          value={e.endDate ?? ""}
          onChange={(ev) => setE({ ...e, endDate: ev.target.value || null })}
        />
      </Field>
      <div className="col-span-2 flex gap-2">
        <button className={btnSm} onClick={save}>
          Save
        </button>
        <button className={btnDanger} onClick={del}>
          Delete
        </button>
      </div>
    </div>
  )
}

// ---------------- Shared ----------------
function Field({
  label,
  children,
  wide,
}: { label: string; children: React.ReactNode; wide?: boolean }) {
  return (
    <label className={`block text-sm ${wide ? "col-span-2" : ""}`}>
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
