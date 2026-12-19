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
  const project = await prisma.project.update({
    where: { id },
    data: {
      name: data.name,
      description: data.description,
      techUsed: data.techUsed,
      link: data.link || null,
      order: Number(data.order ?? 0),
    },
  })
  return NextResponse.json(project)
}

export async function DELETE(
  _req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const refused = guardRequest(_req)
  if (refused) return refused
  const { id } = await params
  await prisma.project.delete({ where: { id } })
  return NextResponse.json({ ok: true })
}
