import { readFileSync } from "node:fs"
import { PrismaClient } from "@prisma/client"
import { z } from "zod"

const seedSchema = z.array(
  z.object({
    company: z.string().min(1),
    ats: z.enum(["greenhouse", "lever", "ashby"]),
    slug: z.string().regex(/^[A-Za-z0-9._-]+$/),
  }),
)

const prisma = new PrismaClient()

async function main() {
  const portals = seedSchema.parse(
    JSON.parse(readFileSync("data/portals.seed.json", "utf8")),
  )
  for (const p of portals) {
    await prisma.companyPortal.upsert({
      where: { ats_slug: { ats: p.ats, slug: p.slug } },
      update: { company: p.company },
      create: p,
    })
  }
  const total = await prisma.companyPortal.count()
  console.log(`Seeded ${portals.length} portals; CompanyPortal rows: ${total}`)
}

main()
  .catch((e) => {
    console.error(e)
    process.exit(1)
  })
  .finally(async () => {
    await prisma.$disconnect()
  })
