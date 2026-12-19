import { markDecided, readCandidates, readState } from "@/lib/candidates/store"
import { guardRequest } from "@/lib/guard-request"
import { prisma } from "@/lib/prisma"
import { NextResponse } from "next/server"
import { z } from "zod"

const head = z.object({
  id: z.string().min(1),
  action: z.enum(["accept", "reject"]),
})

const acceptBody = head.extend({
  text: z.string().max(2000).optional(),
  skills: z.array(z.string().max(80)).max(20).optional(),
  metric: z.string().max(200).nullable().optional(),
  target: z.object({
    kind: z.enum(["experience", "project"]),
    id: z.string().min(1),
  }),
})

// bulletCreated is sent only where it matters: whether accepting got as far as
// creating the bullet. The page follows this field, never the wording.
const fail = (
  error: string,
  status: number,
  extra: { bulletCreated?: boolean } = {},
) => NextResponse.json({ error, ...extra }, { status })

const isDuplicateKey = (err: unknown) =>
  (err as { code?: string } | null)?.code === "P2002"

// Candidates being decided right now. The decided check and the write are
// separate steps, so without this a double click could run both and create the
// bullet twice.
const inFlight = new Set<string>()

export async function POST(req: Request) {
  const refused = guardRequest(req)
  if (refused) return refused
  let json: unknown
  try {
    json = await req.json()
  } catch {
    return fail("Send a JSON body", 400)
  }
  const parsedHead = head.safeParse(json)
  if (!parsedHead.success) return fail("id and action are required", 400)
  const { id, action } = parsedHead.data

  if (inFlight.has(id))
    return fail("This candidate is already being decided", 409)
  inFlight.add(id)
  try {
    return await decide(id, action, json)
  } finally {
    inFlight.delete(id)
  }
}

async function decide(id: string, action: "accept" | "reject", json: unknown) {
  // Accepting needs a valid body; rejecting only needs the id.
  const accepted = action === "accept" ? acceptBody.safeParse(json) : null
  if (accepted && !accepted.success) {
    const field = accepted.error.issues[0]?.path.join(".") || "body"
    return fail(
      `Invalid ${field}: accepting needs a target and valid text, skills and metric`,
      400,
    )
  }
  const edited = accepted?.success ? accepted.data : null
  if (edited && edited.text !== undefined && edited.text.trim() === "") {
    return fail("The bullet text cannot be empty", 400)
  }

  // Checked before anything is created, so a second accept cannot add a second bullet.
  if ((await readState()).decided.includes(id)) {
    return fail("This candidate was already decided", 409)
  }
  const candidate = (await readCandidates())?.candidates.find(
    (c) => c.id === id,
  )
  if (!candidate) return fail("Unknown candidate", 404)

  if (action === "reject" || !edited) {
    await markDecided(id)
    return NextResponse.json({ ok: true })
  }

  const text = (edited.text ?? candidate.text).trim()
  const metric = edited.metric?.trim() ? edited.metric.trim() : null
  const { target } = edited

  const parent =
    target.kind === "experience"
      ? await prisma.experience.findUnique({
          where: { id: target.id },
          select: { id: true, _count: { select: { bullets: true } } },
        })
      : await prisma.project.findUnique({
          where: { id: target.id },
          select: { id: true, _count: { select: { bullets: true } } },
        })
  if (!parent) return fail("Target not found", 404)

  const requested = dedupe(edited.skills ?? [])
  let bullet: unknown
  for (let attempt = 1; ; attempt++) {
    const data = {
      text,
      metric,
      order: parent._count.bullets,
      skills: { connectOrCreate: await skillConnections(requested) },
    }
    try {
      bullet =
        target.kind === "experience"
          ? await prisma.experienceBullet.create({
              data: { experienceId: parent.id, ...data },
              include: { skills: true },
            })
          : await prisma.projectBullet.create({
              data: { projectId: parent.id, ...data },
              include: { skills: true },
            })
      break
    } catch (err) {
      // A concurrent request created the same new skill first: look again, once.
      if (isDuplicateKey(err) && attempt === 1) continue
      // Prisma messages can quote the data, so only the error code is logged.
      console.error(
        "[/api/candidates/decide] create failed",
        (err as { code?: string })?.code,
      )
      return fail("Could not create the bullet", 500, { bulletCreated: false })
    }
  }

  try {
    await markDecided(id)
  } catch {
    return fail(
      "The bullet was created but the decision could not be saved. Do not accept it again: refresh the page and check the profile.",
      500,
      { bulletCreated: true },
    )
  }
  return NextResponse.json({ ok: true, bullet })
}

function dedupe(names: string[]): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const raw of names) {
    const name = raw.trim()
    if (name && !seen.has(name.toLowerCase())) {
      seen.add(name.toLowerCase())
      out.push(name)
    }
  }
  return out
}

// Skill names are unique, but only case-sensitively in the database: "go" next
// to "Go" would create a duplicate. Match existing names case-insensitively
// (as the LinkedIn import does) and connect to that spelling.
async function skillConnections(names: string[]) {
  if (names.length === 0) return []
  const existing = new Map(
    (await prisma.skill.findMany({ select: { name: true } })).map((s) => [
      s.name.trim().toLowerCase(),
      s.name,
    ]),
  )
  const connections = new Map<
    string,
    {
      where: { name: string }
      create: {
        name: string
        category: string
        proficiency: number
        yearsExperience: number
      }
    }
  >()
  for (const name of names) {
    const canonical = existing.get(name.toLowerCase()) ?? name
    if (!connections.has(canonical.toLowerCase())) {
      connections.set(canonical.toLowerCase(), {
        where: { name: canonical },
        create: {
          name: canonical,
          category: "Other",
          proficiency: 2,
          yearsExperience: 0,
        },
      })
    }
  }
  return [...connections.values()]
}
