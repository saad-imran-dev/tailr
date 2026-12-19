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
  const exp = await prisma.experience.update({
    where: { id },
    data: {
      company: data.company,
      role: data.role,
      location: data.location || null,
      startDate: new Date(data.startDate),
      endDate: data.endDate ? new Date(data.endDate) : null,
      order: Number(data.order ?? 0),
    },
  })
  return NextResponse.json(exp)
}

export async function DELETE(
  _req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const refused = guardRequest(_req)
  if (refused) return refused
  const { id } = await params
  await prisma.experience.delete({ where: { id } })
  return NextResponse.json({ ok: true })
}
