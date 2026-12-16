"use client"

import {
  dimensionTitle,
  insightsNote,
  isInsights,
  rowView,
} from "@/lib/insights-view"
import type { InsightsAnswer } from "@/lib/insights-view"
import { useEffect, useState } from "react"

// What the applications say. Counts come with what they are counted over; a
// percentage appears only next to them and only for a group of 20 or more.
export default function InsightsPage() {
  const [data, setData] = useState<InsightsAnswer | null>(null)
  const [error, setError] = useState("")
  const [loading, setLoading] = useState(true)

  useEffect(() => {
    let alive = true
    fetch("/api/insights")
      .then(async (res) => {
        const body: unknown = await res.json().catch(() => null)
        if (!alive) return
        if (res.ok && isInsights(body)) setData(body)
        else setError("Could not load the insights.")
      })
      .catch(() => {
        if (alive) setError("Could not load the insights.")
      })
      .finally(() => {
        if (alive) setLoading(false)
      })
    return () => {
      alive = false
    }
  }, [])

  const overall = data ? rowView(data.overall) : null

  return (
    <div className="space-y-5">
      <h1 className="text-xl font-semibold">Insights</h1>
      <p className="text-sm text-gray-600">
        A reply means a message from a person about the application: anything
        other than an automatic acknowledgement. Interviews, offers and
        rejections count what mail changed, what you accepted in the inbox and
        what you set yourself; a status you correct stops counting, and a
        pending or dismissed suggestion is not counted. Days to the first reply
        are measured from the day you marked the packet applied to the earliest
        reply after it. A group of fewer than 20 applications is marked as not
        enough data and shows counts only.
      </p>
      <p className="text-sm text-gray-600">{insightsNote()}</p>

      {error && (
        <p role="alert" className="text-sm text-red-700">
          {error}
        </p>
      )}
      {loading && <p className="text-sm text-gray-600">Loading…</p>}

      {data && data.overall.applied === 0 && (
        <p className="text-sm text-gray-600">
          No applications marked applied yet. Prepare a packet, apply by hand
          and press “Mark applied”; the counts appear here as replies come in.
        </p>
      )}

      {data && overall && data.overall.applied > 0 && (
        <section
          aria-labelledby="h-overall"
          className="bg-white border rounded p-3"
        >
          <h2 id="h-overall" className="font-semibold mb-2">
            All applications
          </h2>
          <dl className="grid grid-cols-2 gap-x-6 gap-y-1 text-sm sm:grid-cols-3">
            <Item label="Applied" value={overall.applied} />
            <Item label="Replied" value={overall.replied} />
            <Item
              label="Interviews, screens, assessments"
              value={overall.interviews}
            />
            <Item label="Offers" value={overall.offers} />
            <Item label="Rejections" value={overall.rejections} />
            <Item label="Marked no response" value={overall.noResponse} />
            <Item label="Days to first reply (median)" value={overall.days} />
          </dl>
          {overall.badge && (
            <p className="mt-2 text-xs text-orange-800">{overall.badge}</p>
          )}
        </section>
      )}

      {data &&
        data.overall.applied > 0 &&
        Object.entries(data.dimensions).map(([dim, rows]) => (
          <section key={dim} aria-labelledby={`h-${dim}`}>
            <h2 id={`h-${dim}`} className="font-semibold mb-2">
              {dimensionTitle(dim)}
            </h2>
            <div className="overflow-x-auto">
              <table className="w-full text-sm bg-white border">
                <caption className="sr-only">{dimensionTitle(dim)}</caption>
                <thead className="bg-gray-50 text-left text-xs text-gray-600">
                  <tr>
                    <th scope="col" className="p-2">
                      Group
                    </th>
                    <th scope="col" className="p-2">
                      Applied
                    </th>
                    <th scope="col" className="p-2">
                      Replied
                    </th>
                    <th scope="col" className="p-2">
                      Interviews
                    </th>
                    <th scope="col" className="p-2">
                      Offers
                    </th>
                    <th scope="col" className="p-2">
                      Rejections
                    </th>
                    <th scope="col" className="p-2">
                      No response
                    </th>
                    <th scope="col" className="p-2">
                      Days to first reply
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r) => {
                    const v = rowView(r)
                    return (
                      <tr key={r.key} className="border-t align-top">
                        <th
                          scope="row"
                          className="p-2 text-left font-medium break-words"
                        >
                          {v.key}
                          {v.badge && (
                            <span className="ml-2 px-2 py-0.5 rounded text-xs bg-orange-100 text-orange-800">
                              {v.badge}
                            </span>
                          )}
                        </th>
                        <td className="p-2">{v.applied}</td>
                        <td className="p-2">{v.replied}</td>
                        <td className="p-2">{v.interviews}</td>
                        <td className="p-2">{v.offers}</td>
                        <td className="p-2">{v.rejections}</td>
                        <td className="p-2">{v.noResponse}</td>
                        <td className="p-2">{v.days}</td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
          </section>
        ))}
    </div>
  )
}

function Item({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <dt className="text-xs text-gray-600">{label}</dt>
      <dd>{value}</dd>
    </div>
  )
}
