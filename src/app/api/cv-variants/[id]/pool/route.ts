import { generatePool } from "@/lib/apply/pool"
import { guardRequest } from "@/lib/guard-request"
import { prisma } from "@/lib/prisma"
import { loadProfileSnapshot } from "@/lib/profile-snapshot"
import { NextResponse } from "next/server"

// Replaces the variant's pool and bullet quotas with the generated ones (its
// default selection plus the bullets that fit its skills). Anything the owner
// edited there is overwritten: the page asks first.
export async function POST(
  req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const refused = guardRequest(req)
  if (refused) return refused
  const { id } = await params
  const variant = await prisma.cvVariant.findUnique({ where: { id } })
  if (!variant) {
    return NextResponse.json({ error: "No such variant" }, { status: 404 })
  }
  const generated = generatePool(variant, await loadProfileSnapshot())
  return NextResponse.json(
    await prisma.cvVariant.update({ where: { id }, data: generated }),
  )
}
