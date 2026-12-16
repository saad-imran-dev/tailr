import { guardRequest } from "@/lib/guard-request"
import { prisma } from "@/lib/prisma"
import { NextResponse } from "next/server"

export async function GET(req: Request) {
  const refused = guardRequest(req)
  if (refused) return refused
  const projects = await prisma.project.findMany({
    orderBy: { order: "asc" },
    include: {
      bullets: { orderBy: { order: "asc" }, include: { skills: true } },
    },
  })
  return NextResponse.json(projects)
}

export async function POST(req: Request) {
  const refused = guardRequest(req)
  if (refused) return refused
  const data = await req.json()
  const project = await prisma.project.create({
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
