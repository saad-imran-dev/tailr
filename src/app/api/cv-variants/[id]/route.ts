import { guardRequest } from "@/lib/guard-request"
import { prisma } from "@/lib/prisma"
import { NextResponse } from "next/server"
import { z } from "zod"

const updateSchema = z.object({
  name: z.string().trim().min(1).optional(),
  summary: z.string().optional(),
  skillOrder: z.array(z.string()).optional(),
  experienceBulletIds: z.array(z.string()).optional(),
  projectIds: z.array(z.string()).optional(),
  poolBulletIds: z.array(z.string()).optional(),
  // Bullets to show per role, by experience id.
  bulletQuotas: z
    .record(z.string(), z.number().int().min(0).max(50))
    .optional(),
  skillQuota: z.number().int().min(1).max(60).optional(),
})

export async function PUT(
  req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const refused = guardRequest(req)
  if (refused) return refused
  const { id } = await params
  const parsed = updateSchema.safeParse(await req.json())
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid variant" }, { status: 400 })
  }
  try {
    const variant = await prisma.cvVariant.update({
      where: { id },
      data: parsed.data,
    })
    return NextResponse.json(variant)
  } catch (err) {
    if ((err as { code?: string }).code === "P2002") {
      return NextResponse.json(
        { error: "A variant with that name already exists" },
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
  await prisma.cvVariant.delete({ where: { id } })
  return NextResponse.json({ ok: true })
}
