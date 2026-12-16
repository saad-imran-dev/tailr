import { guardRequest } from "@/lib/guard-request"
import { prisma } from "@/lib/prisma"
import { SearchProfileInput } from "@/lib/search-profiles"
import { NextResponse } from "next/server"

export async function GET(req: Request) {
  const refused = guardRequest(req)
  if (refused) return refused
  const profiles = await prisma.searchProfile.findMany({
    orderBy: { name: "asc" },
  })
  return NextResponse.json(profiles)
}

export async function POST(req: Request) {
  const refused = guardRequest(req)
  if (refused) return refused
  const parsed = SearchProfileInput.safeParse(await req.json())
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Invalid search profile", issues: parsed.error.issues },
      { status: 400 },
    )
  }
  try {
    const profile = await prisma.searchProfile.create({ data: parsed.data })
    return NextResponse.json(profile)
  } catch (err) {
    if ((err as { code?: string }).code === "P2002") {
      return NextResponse.json(
        { error: "A search profile with that name already exists" },
        { status: 409 },
      )
    }
    throw err
  }
}
