"use client"

import type { TailoredCV } from "@/lib/types"
import { CVTemplate } from "@/templates/cv-template"
import { useState } from "react"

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
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [result, setResult] = useState<{
    profile: ProfileHeader
    tailored: TailoredCV
    coverLetter: string
  } | null>(null)

  async function generate() {
    setLoading(true)
    setError(null)
    setResult(null)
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
        setResult(data)
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Network error")
    } finally {
      setLoading(false)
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
          {result && (
            <button
              className="border px-4 py-2 rounded text-sm hover:bg-gray-100"
              onClick={() => window.print()}
            >
              Print / Save as PDF
            </button>
          )}
        </div>
        {error && (
          <div className="border border-red-300 bg-red-50 text-red-700 p-3 rounded text-sm">
            {error}
          </div>
        )}
      </div>

      {result && (
        <div className="space-y-4">
          <KeywordPanel
            matched={result.tailored.matchedKeywords}
            missing={result.tailored.missingKeywords}
          />
          <div className="flex flex-wrap gap-4 items-start">
            <div className="print-area">
              <CVTemplate
                profile={result.profile}
                tailored={result.tailored}
              />
            </div>
            {result.coverLetter && (
              <div className="no-print flex-1 min-w-[300px] bg-white border rounded p-4">
                <h2 className="text-sm font-semibold mb-2">Cover Letter</h2>
                <p className="whitespace-pre-wrap text-sm leading-relaxed text-gray-800">
                  {result.coverLetter}
                </p>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  )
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
