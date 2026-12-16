"use client"

import type { TailoredCV } from "@/lib/types"
import { CVTemplate } from "@/templates/cv-template"
import { useRef, useState } from "react"

type ProfileHeader = {
  name: string
  email: string
  phone: string | null
  location: string | null
  githubUrl: string | null
  linkedinUrl: string | null
  portfolioUrl: string | null
}

export default function GeneratePage() {
  const [jd, setJd] = useState("")
  const [company, setCompany] = useState("")
  const [jobTitle, setJobTitle] = useState("")
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [profile, setProfile] = useState<ProfileHeader | null>(null)
  const [tailored, setTailored] = useState<TailoredCV | null>(null)
  const [coverLetter, setCoverLetter] = useState("")
  const [saving, setSaving] = useState(false)
  const [saved, setSaved] = useState<string | null>(null)
  const cvRef = useRef<HTMLDivElement>(null)

  async function generate() {
    setLoading(true)
    setError(null)
    setProfile(null)
    setTailored(null)
    setCoverLetter("")
    setSaved(null)
    try {
      const res = await fetch("/api/tailor", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ jobDescription: jd }),
      })
      const data = await res.json()
      if (!res.ok) {
        setError(data?.error ?? "Failed to generate")
      } else {
        setProfile(data.profile)
        setTailored(data.tailored)
        setCoverLetter(data.coverLetter ?? "")
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Network error")
    } finally {
      setLoading(false)
    }
  }

  async function save() {
    if (!tailored) return
    setSaving(true)
    setSaved(null)
    setError(null)
    try {
      const res = await fetch("/api/save", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          company,
          jobTitle,
          cvHtml: cvRef.current?.innerHTML ?? "",
          coverLetter,
        }),
      })
      const data = await res.json()
      if (!res.ok) {
        setError(data?.error ?? "Failed to save")
      } else {
        setSaved(
          `Saved ${data.cv}${data.coverLetter ? ` and ${data.coverLetter}` : ""} to ${data.savedTo}`,
        )
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Network error")
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="space-y-6">
      <div className="no-print space-y-3">
        <h1 className="text-2xl font-bold">Generate CV</h1>
        <p className="text-sm text-gray-600">
          Paste a job description. Tailr will select and lightly rephrase
          relevant parts of your profile.
        </p>
        <div className="grid grid-cols-2 gap-3">
          <label className="block text-sm">
            <span className="block text-gray-600 text-xs mb-0.5">Company</span>
            <input
              className={inp}
              placeholder="e.g. Acme Inc"
              value={company}
              onChange={(e) => setCompany(e.target.value)}
            />
          </label>
          <label className="block text-sm">
            <span className="block text-gray-600 text-xs mb-0.5">
              Job title
            </span>
            <input
              className={inp}
              placeholder="e.g. Senior Backend Engineer"
              value={jobTitle}
              onChange={(e) => setJobTitle(e.target.value)}
            />
          </label>
        </div>
        <textarea
          className="w-full h-48 border rounded p-3 text-sm bg-white"
          placeholder="Paste the job description here…"
          value={jd}
          onChange={(e) => setJd(e.target.value)}
        />
        <div className="flex gap-2 items-center">
          <button
            className="bg-black text-white px-4 py-2 rounded text-sm hover:opacity-90 disabled:opacity-50"
            disabled={loading || !jd.trim()}
            onClick={generate}
          >
            {loading ? "Generating…" : "Generate"}
          </button>
          {tailored && (
            <button
              className="border px-4 py-2 rounded text-sm hover:bg-gray-100"
              onClick={() => window.print()}
            >
              Print / Save as PDF
            </button>
          )}
          {tailored && (
            <button
              className="bg-black text-white px-4 py-2 rounded text-sm hover:opacity-90 disabled:opacity-50"
              disabled={saving}
              onClick={save}
            >
              {saving ? "Saving…" : "Save to folder"}
            </button>
          )}
        </div>
        {saved && (
          <div className="border border-green-300 bg-green-50 text-green-800 p-3 rounded text-sm">
            {saved}
          </div>
        )}
        {error && (
          <div className="border border-red-300 bg-red-50 text-red-700 p-3 rounded text-sm">
            {error}
          </div>
        )}
      </div>

      {tailored && profile && (
        <div className="space-y-4">
          <KeywordPanel
            matched={tailored.matchedKeywords}
            missing={tailored.missingKeywords}
          />
          <EditWindow
            tailored={tailored}
            coverLetter={coverLetter}
            onChangeTailored={setTailored}
            onChangeCoverLetter={setCoverLetter}
          />
          <div className="flex flex-wrap gap-4 items-start">
            <div className="print-area" ref={cvRef}>
              <CVTemplate profile={profile} tailored={tailored} />
            </div>
            {coverLetter && (
              <div className="no-print flex-1 min-w-[300px] bg-white border rounded p-4">
                <h2 className="text-sm font-semibold mb-2">Cover Letter</h2>
                <p className="whitespace-pre-wrap text-sm leading-relaxed text-gray-800">
                  {coverLetter}
                </p>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  )
}

// ---------------- Edit window ----------------
function EditWindow({
  tailored,
  coverLetter,
  onChangeTailored,
  onChangeCoverLetter,
}: {
  tailored: TailoredCV
  coverLetter: string
  onChangeTailored: (t: TailoredCV) => void
  onChangeCoverLetter: (s: string) => void
}) {
  function patch(p: Partial<TailoredCV>) {
    onChangeTailored({ ...tailored, ...p })
  }

  return (
    <details className="no-print bg-white border rounded" open>
      <summary className="cursor-pointer select-none px-4 py-3 font-semibold text-sm">
        Edit content
      </summary>
      <div className="px-4 pb-4 space-y-5">
        <p className="text-xs text-gray-500">
          Tweak the generated content below. The preview and the saved files
          update live.
        </p>

        {/* Summary */}
        <label className="block text-sm">
          <span className="block text-gray-600 text-xs mb-0.5">Summary</span>
          <textarea
            className={`${inp} h-20`}
            value={tailored.selectedSummary}
            onChange={(e) => patch({ selectedSummary: e.target.value })}
          />
        </label>

        {/* Skills */}
        <div>
          <div className="text-gray-600 text-xs mb-1">
            Skills (one line per category — “Category: name, name”)
          </div>
          <textarea
            className={`${inp} h-24 font-mono`}
            value={skillsToText(tailored.selectedSkills)}
            onChange={(e) =>
              patch({ selectedSkills: textToSkills(e.target.value) })
            }
          />
        </div>

        {/* Experiences */}
        {tailored.selectedExperiences.length > 0 && (
          <div className="space-y-3">
            <div className="text-gray-600 text-xs">Experience</div>
            {tailored.selectedExperiences.map((exp, i) => (
              <div
                key={i}
                className="border rounded p-3 bg-gray-50 grid grid-cols-2 gap-2"
              >
                <label className="block text-sm">
                  <span className="block text-gray-600 text-xs mb-0.5">
                    Role
                  </span>
                  <input
                    className={inp}
                    value={exp.role}
                    onChange={(e) =>
                      patch({
                        selectedExperiences: replaceAt(
                          tailored.selectedExperiences,
                          i,
                          { ...exp, role: e.target.value },
                        ),
                      })
                    }
                  />
                </label>
                <label className="block text-sm">
                  <span className="block text-gray-600 text-xs mb-0.5">
                    Company
                  </span>
                  <input
                    className={inp}
                    value={exp.company}
                    onChange={(e) =>
                      patch({
                        selectedExperiences: replaceAt(
                          tailored.selectedExperiences,
                          i,
                          { ...exp, company: e.target.value },
                        ),
                      })
                    }
                  />
                </label>
                <label className="block text-sm col-span-2">
                  <span className="block text-gray-600 text-xs mb-0.5">
                    Bullets (one per line)
                  </span>
                  <textarea
                    className={`${inp} h-24`}
                    value={exp.bullets.join("\n")}
                    onChange={(e) =>
                      patch({
                        selectedExperiences: replaceAt(
                          tailored.selectedExperiences,
                          i,
                          { ...exp, bullets: linesToArray(e.target.value) },
                        ),
                      })
                    }
                  />
                </label>
              </div>
            ))}
          </div>
        )}

        {/* Projects */}
        {tailored.selectedProjects.length > 0 && (
          <div className="space-y-3">
            <div className="text-gray-600 text-xs">Projects</div>
            {tailored.selectedProjects.map((proj, i) => (
              <div key={i} className="border rounded p-3 bg-gray-50 space-y-2">
                <label className="block text-sm">
                  <span className="block text-gray-600 text-xs mb-0.5">
                    Name
                  </span>
                  <input
                    className={inp}
                    value={proj.name}
                    onChange={(e) =>
                      patch({
                        selectedProjects: replaceAt(
                          tailored.selectedProjects,
                          i,
                          { ...proj, name: e.target.value },
                        ),
                      })
                    }
                  />
                </label>
                <label className="block text-sm">
                  <span className="block text-gray-600 text-xs mb-0.5">
                    Description
                  </span>
                  <textarea
                    className={`${inp} h-16`}
                    value={proj.description}
                    onChange={(e) =>
                      patch({
                        selectedProjects: replaceAt(
                          tailored.selectedProjects,
                          i,
                          { ...proj, description: e.target.value },
                        ),
                      })
                    }
                  />
                </label>
                <label className="block text-sm">
                  <span className="block text-gray-600 text-xs mb-0.5">
                    Bullets (one per line)
                  </span>
                  <textarea
                    className={`${inp} h-20`}
                    value={proj.bullets.join("\n")}
                    onChange={(e) =>
                      patch({
                        selectedProjects: replaceAt(
                          tailored.selectedProjects,
                          i,
                          { ...proj, bullets: linesToArray(e.target.value) },
                        ),
                      })
                    }
                  />
                </label>
              </div>
            ))}
          </div>
        )}

        {/* Cover letter */}
        <label className="block text-sm">
          <span className="block text-gray-600 text-xs mb-0.5">
            Cover letter
          </span>
          <textarea
            className={`${inp} h-56`}
            value={coverLetter}
            onChange={(e) => onChangeCoverLetter(e.target.value)}
          />
        </label>
      </div>
    </details>
  )
}

function replaceAt<T>(arr: T[], i: number, value: T): T[] {
  return arr.map((v, j) => (j === i ? value : v))
}

function linesToArray(text: string): string[] {
  return text
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean)
}

function skillsToText(skills: { name: string; category: string }[]): string {
  const byCategory: Record<string, string[]> = {}
  for (const s of skills) {
    if (!byCategory[s.category]) byCategory[s.category] = []
    byCategory[s.category].push(s.name)
  }
  return Object.entries(byCategory)
    .map(([cat, names]) => `${cat}: ${names.join(", ")}`)
    .join("\n")
}

function textToSkills(text: string): { name: string; category: string }[] {
  const out: { name: string; category: string }[] = []
  for (const line of text.split("\n")) {
    const idx = line.indexOf(":")
    if (idx === -1) continue
    const category = line.slice(0, idx).trim()
    if (!category) continue
    for (const name of line.slice(idx + 1).split(",")) {
      const n = name.trim()
      if (n) out.push({ name: n, category })
    }
  }
  return out
}

function KeywordPanel({
  matched,
  missing,
}: { matched: string[]; missing: string[] }) {
  return (
    <div className="no-print grid grid-cols-2 gap-3">
      <div className="bg-white border rounded p-3">
        <div className="text-sm font-semibold text-green-700 mb-2">
          Matched keywords ({matched.length})
        </div>
        <div className="flex flex-wrap gap-1">
          {matched.map((k) => (
            <span
              key={k}
              className="text-xs bg-green-100 text-green-800 px-2 py-0.5 rounded"
            >
              {k}
            </span>
          ))}
          {matched.length === 0 && (
            <span className="text-xs text-gray-500">None</span>
          )}
        </div>
      </div>
      <div className="bg-white border rounded p-3">
        <div className="text-sm font-semibold text-amber-700 mb-2">
          Missing keywords ({missing.length})
        </div>
        <div className="flex flex-wrap gap-1">
          {missing.map((k) => (
            <span
              key={k}
              className="text-xs bg-amber-100 text-amber-800 px-2 py-0.5 rounded"
            >
              {k}
            </span>
          ))}
          {missing.length === 0 && (
            <span className="text-xs text-gray-500">None</span>
          )}
        </div>
      </div>
    </div>
  )
}

const inp = "border rounded px-2 py-1 text-sm w-full bg-white"
