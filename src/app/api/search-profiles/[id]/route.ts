import { guardRequest } from "@/lib/guard-request"
import { prisma } from "@/lib/prisma"
import { SearchProfileInput } from "@/lib/search-profiles"
import { NextResponse } from "next/server"

export async function PUT(
  req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const refused = guardRequest(req)
  if (refused) return refused
  const { id } = await params
  const parsed = SearchProfileInput.partial().safeParse(await req.json())
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Invalid search profile", issues: parsed.error.issues },
      { status: 400 },
    )
  }
  try {
    const profile = await prisma.searchProfile.update({
      where: { id },
      data: parsed.data,
    })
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

export async function DELETE(
  _req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const refused = guardRequest(_req)
  if (refused) return refused
  const { id } = await params
  await prisma.searchProfile.delete({ where: { id } })
  return NextResponse.json({ ok: true })
}
