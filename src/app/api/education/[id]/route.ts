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
  const ed = await prisma.education.update({
    where: { id },
    data: {
      institution: data.institution,
      degree: data.degree,
      field: data.field || null,
      country: data.country || null,
      startDate: new Date(data.startDate),
      endDate: data.endDate ? new Date(data.endDate) : null,
      order: Number(data.order ?? 0),
    },
  })
  return NextResponse.json(ed)
}

export async function DELETE(
  _req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const refused = guardRequest(_req)
  if (refused) return refused
  const { id } = await params
  await prisma.education.delete({ where: { id } })
  return NextResponse.json({ ok: true })
}
