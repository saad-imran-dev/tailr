"use client"

import { useState } from "react"

type Counts = { created: number; skipped: number }
type Summary = Record<
  "experiences" | "education" | "skills" | "certifications" | "languages",
  Counts
>

const LABELS: [keyof Summary, string][] = [
  ["experiences", "Experience"],
  ["education", "Education"],
  ["skills", "Skills"],
  ["certifications", "Certifications"],
  ["languages", "Languages"],
]

export default function ImportPage() {
  const [file, setFile] = useState<File | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")
  const [summary, setSummary] = useState<Summary | null>(null)

  async function upload() {
    if (!file) return
    setBusy(true)
    setError("")
    setSummary(null)
    const body = new FormData()
    body.append("file", file)
    try {
      const res = await fetch("/api/import/linkedin", { method: "POST", body })
      const data = await res.json()
      if (!res.ok) {
        setError(data.error ?? "Import failed")
        return
      }
      setSummary(data)
    } catch {
      setError("Import failed")
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="space-y-6">
      <h1 className="text-2xl font-bold">Import from LinkedIn</h1>
      <section className="bg-white border rounded p-4 space-y-3">
        <p className="text-sm text-gray-600">
          Upload the ZIP from LinkedIn's "Get a copy of your data". Rows you
          already have are skipped, so importing twice is safe, and nothing you
          have written is changed.
        </p>
        <div className="flex gap-2 items-center">
          <input
            type="file"
            accept=".zip,application/zip"
            className="text-sm"
            onChange={(e) => setFile(e.target.files?.[0] ?? null)}
          />
          <button className={btn} disabled={!file || busy} onClick={upload}>
            {busy ? "Importing…" : "Import"}
          </button>
        </div>
        {error && <p className="text-sm text-red-600">{error}</p>}
      </section>
      {summary && (
        <section className="bg-white border rounded p-4 space-y-3">
          <h2 className="font-semibold text-lg">Imported</h2>
          <table className="w-full text-sm">
            <thead className="text-left text-gray-500">
              <tr>
                <th>Section</th>
                <th>Created</th>
                <th>Skipped</th>
              </tr>
            </thead>
            <tbody>
              {LABELS.map(([key, label]) => (
                <tr key={key} className="border-t">
                  <td>{label}</td>
                  <td>{summary[key].created}</td>
                  <td>{summary[key].skipped}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      )}
    </div>
  )
}

const btn =
  "bg-black text-white px-3 py-1.5 rounded text-sm hover:opacity-90 disabled:opacity-50"
