import { fetchTopRepos } from "@/lib/github"
import { guardRequest } from "@/lib/guard-request"
import { prisma } from "@/lib/prisma"
import { errorLabel } from "@/lib/safe-error"
import { NextResponse } from "next/server"

export async function POST(req: Request) {
  const refused = guardRequest(req)
  if (refused) return refused
  try {
    const body = await req.json().catch(() => ({}))
    const limit = Number(body?.limit ?? 5)

    const repos = await fetchTopRepos(limit)

    const existing = await prisma.project.findMany({ select: { link: true } })
    const existingLinks = new Set(
      existing.map((p) => p.link).filter((l): l is string => !!l),
    )
    const toImport = repos.filter((r) => !existingLinks.has(r.link))

    if (toImport.length === 0) {
      return NextResponse.json({ imported: 0 })
    }

    const startOrder = await prisma.project.count()
    await prisma.project.createMany({
      data: toImport.map((r, i) => ({
        name: r.name,
        description: r.description,
        techUsed: r.techUsed,
        link: r.link,
        order: startOrder + i,
      })),
    })

    return NextResponse.json({ imported: toImport.length })
  } catch (err) {
    const message = err instanceof Error ? err.message : "Unknown error"
    console.error("[/api/projects/import-github]", errorLabel(err))
    return NextResponse.json({ error: message }, { status: 500 })
  }
}
