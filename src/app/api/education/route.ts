import { guardRequest } from "@/lib/guard-request"
import { prisma } from "@/lib/prisma"
import { NextResponse } from "next/server"

export async function GET(req: Request) {
  const refused = guardRequest(req)
  if (refused) return refused
  const education = await prisma.education.findMany({
    orderBy: { order: "asc" },
  })
  return NextResponse.json(education)
}

export async function POST(req: Request) {
  const refused = guardRequest(req)
  if (refused) return refused
  const data = await req.json()
  const ed = await prisma.education.create({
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
