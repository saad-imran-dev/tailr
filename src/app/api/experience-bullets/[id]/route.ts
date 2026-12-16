import { guardRequest } from "@/lib/guard-request"
import { prisma } from "@/lib/prisma"
import { NextResponse } from "next/server"

export async function PUT(
  req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const refused = guardRequest(req)
  if (refused) return refused
  const { id } = await params
  const data = await req.json()
  const skillIds: string[] = Array.isArray(data.skillIds) ? data.skillIds : []
  const bullet = await prisma.experienceBullet.update({
    where: { id },
    data: {
      text: data.text,
      metric: data.metric,
      order: Number(data.order ?? 0),
      skills: { set: skillIds.map((sid) => ({ id: sid })) },
    },
    include: { skills: true },
  })
  return NextResponse.json(bullet)
}

export async function DELETE(
  _req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const refused = guardRequest(_req)
  if (refused) return refused
  const { id } = await params
  await prisma.experienceBullet.delete({ where: { id } })
  return NextResponse.json({ ok: true })
}
