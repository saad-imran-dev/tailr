import { guardRequest } from "@/lib/guard-request"
import { prisma } from "@/lib/prisma"
import { NextResponse } from "next/server"

export async function GET(req: Request) {
  const refused = guardRequest(req)
  if (refused) return refused
  const experiences = await prisma.experience.findMany({
    orderBy: { order: "asc" },
    include: {
      bullets: { orderBy: { order: "asc" }, include: { skills: true } },
    },
  })
  return NextResponse.json(experiences)
}

export async function POST(req: Request) {
  const refused = guardRequest(req)
  if (refused) return refused
  const data = await req.json()
  const exp = await prisma.experience.create({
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
