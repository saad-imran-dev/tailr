import "./globals.css"
import Link from "next/link"
import type { ReactNode } from "react"

export const metadata = {
  title: "Tailr",
  description: "AI-tailored CV generator",
}

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>
        <nav className="no-print bg-white border-b">
          <div className="max-w-5xl mx-auto px-6 py-3 flex items-center gap-6">
            <Link href="/" className="font-bold text-lg">
              Tailr
            </Link>
            <Link
              href="/profile"
              className="text-sm text-gray-700 hover:text-black"
            >
              Profile
            </Link>
            <Link
              href="/import"
              className="text-sm text-gray-700 hover:text-black"
            >
              Import
            </Link>
            <Link
              href="/candidates"
              className="text-sm text-gray-700 hover:text-black"
            >
              Candidates
            </Link>
            <Link
              href="/cv-variants"
              className="text-sm text-gray-700 hover:text-black"
            >
              CV variants
            </Link>
            <Link
              href="/search-profiles"
              className="text-sm text-gray-700 hover:text-black"
            >
              Search profiles
            </Link>
            <Link
              href="/jobs"
              className="text-sm text-gray-700 hover:text-black"
            >
              Jobs
            </Link>
            <Link
              href="/applications"
              className="text-sm text-gray-700 hover:text-black"
            >
              Applications
            </Link>
            <Link
              href="/inbox"
              className="text-sm text-gray-700 hover:text-black"
            >
              Inbox
            </Link>
            <Link
              href="/insights"
              className="text-sm text-gray-700 hover:text-black"
            >
              Insights
            </Link>
            <Link
              href="/generate"
              className="text-sm text-gray-700 hover:text-black"
            >
              Generate CV
            </Link>
          </div>
        </nav>
        <main className="max-w-5xl mx-auto px-6 py-6">{children}</main>
      </body>
    </html>
  )
}
