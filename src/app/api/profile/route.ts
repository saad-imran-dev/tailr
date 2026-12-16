import { guardRequest } from "@/lib/guard-request"
import { prisma } from "@/lib/prisma"
import { NextResponse } from "next/server"

export async function GET(req: Request) {
  const refused = guardRequest(req)
  if (refused) return refused
  const profile = await prisma.profile.findFirst()
  return NextResponse.json(profile)
}

export async function PUT(req: Request) {
  const refused = guardRequest(req)
  if (refused) return refused
  const data = await req.json()
  const existing = await prisma.profile.findFirst()
  const fields = {
    name: data.name ?? "",
    email: data.email ?? "",
    phone: data.phone || null,
    location: data.location || null,
    summary: data.summary ?? "",
    githubUrl: data.githubUrl || null,
    linkedinUrl: data.linkedinUrl || null,
    portfolioUrl: data.portfolioUrl || null,
  }
  const profile = existing
    ? await prisma.profile.update({ where: { id: existing.id }, data: fields })
    : await prisma.profile.create({ data: fields })
  return NextResponse.json(profile)
}
