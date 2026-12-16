import { readCandidates, readState } from "@/lib/candidates/store"
import { guardRequest } from "@/lib/guard-request"
import { prisma } from "@/lib/prisma"
import { NextResponse } from "next/server"

export const dynamic = "force-dynamic"

export async function GET(req: Request) {
  const refused = guardRequest(req)
  if (refused) return refused
  let file: Awaited<ReturnType<typeof readCandidates>>
  let decided: string[]
  try {
    file = await readCandidates()
    decided = (await readState()).decided
  } catch {
    // The store's own message names a file and says what is wrong with it;
    // the page only needs to know it cannot be read.
    return NextResponse.json(
      {
        error:
          "The candidates file could not be read. Run npm run gen:candidates again.",
      },
      { status: 500 },
    )
  }

  const [experiences, projects] = await Promise.all([
    prisma.experience.findMany({
      orderBy: { order: "asc" },
      select: { id: true, company: true, role: true },
    }),
    prisma.project.findMany({
      orderBy: { order: "asc" },
      select: { id: true, name: true },
    }),
  ])

  // markDecided stores the decision before it edits the file, so a candidate
  // can briefly be in both: the decision wins.
  const hidden = new Set(decided)
  return NextResponse.json({
    file: file && {
      ...file,
      candidates: file.candidates.filter((c) => !hidden.has(c.id)),
    },
    targets: { experiences, projects },
  })
}
