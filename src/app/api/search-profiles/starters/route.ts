import { guardRequest } from "@/lib/guard-request"
import { prisma } from "@/lib/prisma"
import { STARTER_PROFILES } from "@/lib/search-profiles"
import { NextResponse } from "next/server"

export async function POST(req: Request) {
  const refused = guardRequest(req)
  if (refused) return refused
  const existing = await prisma.searchProfile.findMany({
    select: { name: true },
  })
  const have = new Set(existing.map((p) => p.name))
  const created: string[] = []
  for (const starter of STARTER_PROFILES) {
    if (have.has(starter.name)) continue
    await prisma.searchProfile.create({ data: starter })
    created.push(starter.name)
  }
  return NextResponse.json({ created })
}
