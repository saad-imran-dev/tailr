import { PrismaClient } from "@prisma/client"
import { assertSeedable } from "../src/lib/seed-guard"

const prisma = new PrismaClient()

async function main() {
  const existingRows = (
    await Promise.all([
      prisma.profile.count(),
      prisma.experience.count(),
      prisma.project.count(),
      prisma.skill.count(),
      prisma.education.count(),
    ])
  ).reduce((a, b) => a + b, 0)
  assertSeedable(existingRows, process.argv)

  // Wipe (idempotent)
  await prisma.experienceBullet.deleteMany()
  await prisma.projectBullet.deleteMany()
  await prisma.experience.deleteMany()
  await prisma.project.deleteMany()
  await prisma.education.deleteMany()
  await prisma.skill.deleteMany()
  await prisma.profile.deleteMany()

  await prisma.profile.create({
    data: {
      name: "Jane Doe",
      email: "jane@example.com",
      phone: "+1 555 123 4567",
      location: "Remote",
      summary:
        "Full-stack engineer with 6 years of experience building reliable web products. Strong in TypeScript, React, and Node.js, with a track record of shipping user-facing features end-to-end.",
      githubUrl: "https://github.com/janedoe",
      linkedinUrl: "https://linkedin.com/in/janedoe",
      portfolioUrl: "https://janedoe.dev",
    },
  })

  const skills = await Promise.all(
    [
      {
        name: "TypeScript",
        category: "Languages",
        proficiency: 5,
        yearsExperience: 6,
      },
      {
        name: "JavaScript",
        category: "Languages",
        proficiency: 5,
        yearsExperience: 8,
      },
      {
        name: "Python",
        category: "Languages",
        proficiency: 4,
        yearsExperience: 4,
      },
      {
        name: "SQL",
        category: "Languages",
        proficiency: 4,
        yearsExperience: 6,
      },
      {
        name: "React",
        category: "Frameworks",
        proficiency: 5,
        yearsExperience: 6,
      },
      {
        name: "Next.js",
        category: "Frameworks",
        proficiency: 5,
        yearsExperience: 4,
      },
      {
        name: "Node.js",
        category: "Frameworks",
        proficiency: 5,
        yearsExperience: 6,
      },
      {
        name: "NestJS",
        category: "Frameworks",
        proficiency: 4,
        yearsExperience: 3,
      },
      {
        name: "PostgreSQL",
        category: "Tools",
        proficiency: 4,
        yearsExperience: 5,
      },
      { name: "Prisma", category: "Tools", proficiency: 4, yearsExperience: 3 },
      { name: "Docker", category: "Tools", proficiency: 4, yearsExperience: 4 },
      { name: "AWS", category: "Tools", proficiency: 3, yearsExperience: 4 },
      {
        name: "Communication",
        category: "Soft Skills",
        proficiency: 5,
        yearsExperience: 8,
      },
      {
        name: "Mentorship",
        category: "Soft Skills",
        proficiency: 4,
        yearsExperience: 4,
      },
    ].map((s) => prisma.skill.create({ data: s })),
  )

  const skillByName = Object.fromEntries(skills.map((s) => [s.name, s]))

  await prisma.experience.create({
    data: {
      company: "Acme Corp",
      role: "Senior Software Engineer",
      location: "Remote",
      startDate: new Date("2022-03-01"),
      endDate: null,
      order: 0,
      bullets: {
        create: [
          {
            text: "Led migration of the legacy dashboard from CRA to Next.js App Router, cutting load times by 45%.",
            order: 0,
            skills: {
              connect: [
                { id: skillByName["Next.js"].id },
                { id: skillByName["React"].id },
                { id: skillByName["TypeScript"].id },
              ],
            },
          },
          {
            text: "Designed and shipped a Postgres-backed audit log used by 12 internal services.",
            order: 1,
            skills: {
              connect: [
                { id: skillByName["PostgreSQL"].id },
                { id: skillByName["Node.js"].id },
                { id: skillByName["Prisma"].id },
              ],
            },
          },
          {
            text: "Mentored 3 junior engineers and ran the team's bi-weekly architecture review.",
            order: 2,
            skills: {
              connect: [
                { id: skillByName["Mentorship"].id },
                { id: skillByName["Communication"].id },
              ],
            },
          },
        ],
      },
    },
  })

  await prisma.experience.create({
    data: {
      company: "Beta Labs",
      role: "Software Engineer",
      location: "London, UK",
      startDate: new Date("2019-06-01"),
      endDate: new Date("2022-02-28"),
      order: 1,
      bullets: {
        create: [
          {
            text: "Built a real-time collaboration feature in React + WebSockets, adopted by 80% of paying customers.",
            order: 0,
            skills: {
              connect: [
                { id: skillByName["React"].id },
                { id: skillByName["Node.js"].id },
                { id: skillByName["TypeScript"].id },
              ],
            },
          },
          {
            text: "Containerised the deployment with Docker and migrated CI to GitHub Actions, halving deploy time.",
            order: 1,
            skills: {
              connect: [
                { id: skillByName["Docker"].id },
                { id: skillByName["AWS"].id },
              ],
            },
          },
        ],
      },
    },
  })

  await prisma.project.create({
    data: {
      name: "Tailr",
      description:
        "AI-tailored CV generator built with Next.js, Prisma, and the Anthropic API.",
      techUsed: "Next.js, TypeScript, Prisma, PostgreSQL, Anthropic",
      link: "https://github.com/janedoe/tailr",
      order: 0,
      bullets: {
        create: [
          {
            text: "Designed a tailoring pipeline that selects and rephrases profile content for a given job description.",
            order: 0,
            skills: {
              connect: [
                { id: skillByName["TypeScript"].id },
                { id: skillByName["Next.js"].id },
              ],
            },
          },
        ],
      },
    },
  })

  await prisma.education.create({
    data: {
      institution: "University of Example",
      degree: "BSc",
      field: "Computer Science",
      startDate: new Date("2014-09-01"),
      endDate: new Date("2018-06-30"),
      order: 0,
    },
  })

  console.log("Seed complete.")
}

main()
  .catch((e) => {
    console.error(e)
    process.exit(1)
  })
  .finally(async () => {
    await prisma.$disconnect()
  })
