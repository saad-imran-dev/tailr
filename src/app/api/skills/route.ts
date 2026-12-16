import { guardRequest } from "@/lib/guard-request"
import { prisma } from "@/lib/prisma"
import { NextResponse } from "next/server"

export async function GET(req: Request) {
  const refused = guardRequest(req)
  if (refused) return refused
  const skills = await prisma.skill.findMany({
    orderBy: [{ category: "asc" }, { name: "asc" }],
  })
  return NextResponse.json(skills)
}

export async function POST(req: Request) {
  const refused = guardRequest(req)
  if (refused) return refused
  const data = await req.json()
  const skill = await prisma.skill.create({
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
