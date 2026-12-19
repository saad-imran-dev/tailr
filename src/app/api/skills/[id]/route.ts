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
  const skill = await prisma.skill.update({
    where: { id },
    data: {
      name: data.name,
      category: data.category,
      proficiency: Number(data.proficiency),
      yearsExperience: Number(data.yearsExperience),
      notes: data.notes || null,
    },
  })
  return NextResponse.json(skill)
}

export async function DELETE(
  _req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const refused = guardRequest(_req)
  if (refused) return refused
  const { id } = await params
  await prisma.skill.delete({ where: { id } })
  return NextResponse.json({ ok: true })
}
