import { guardRequest } from "@/lib/guard-request"
import { prisma } from "@/lib/prisma"
import { NextResponse } from "next/server"
import { z } from "zod"

const createSchema = z.object({ name: z.string().trim().min(1) })

export async function GET(req: Request) {
  const refused = guardRequest(req)
  if (refused) return refused
  const variants = await prisma.cvVariant.findMany({
    orderBy: { name: "asc" },
  })
  return NextResponse.json(variants)
}

export async function POST(req: Request) {
  const refused = guardRequest(req)
  if (refused) return refused
  const parsed = createSchema.safeParse(await req.json())
  if (!parsed.success) {
    return NextResponse.json({ error: "name is required" }, { status: 400 })
  }
  const [profile, skills, bullets, projects] = await Promise.all([
    prisma.profile.findFirst(),
    prisma.skill.findMany({
      orderBy: [{ category: "asc" }, { name: "asc" }],
      select: { name: true },
    }),
    prisma.experienceBullet.findMany({ select: { id: true } }),
    prisma.project.findMany({ select: { id: true } }),
  ])
  try {
    const variant = await prisma.cvVariant.create({
      data: {
        name: parsed.data.name,
        summary: profile?.summary ?? "",
        skillOrder: skills.map((s) => s.name),
        experienceBulletIds: bullets.map((b) => b.id),
        projectIds: projects.map((p) => p.id),
      },
    })
    return NextResponse.json(variant)
  } catch (err) {
    if ((err as { code?: string }).code === "P2002") {
      return NextResponse.json(
        { error: "A variant with that name already exists" },
        { status: 409 },
      )
    }
    throw err
  }
}
