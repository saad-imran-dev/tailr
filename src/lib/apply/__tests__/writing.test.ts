import { describe, expect, it, vi } from "vitest"
import type { completeJson } from "../../llm"
import type { ProfileSnapshot } from "../../types"
import {
  BANNED_PHRASES,
  type WritingInput,
  checkCoverLetter,
  checkGrounding,
  finishLetter,
  writeCoverLetter,
  writeMotivation,
  writeSummary,
} from "../writing"

const snapshot: ProfileSnapshot = {
  profile: {
    name: "Ada Lovelace",
    email: "ada@example.com",
    phone: null,
    location: "Padova, Italy",
    summary: "Backend engineer with 3 years of experience in TypeScript.",
    githubUrl: null,
    linkedinUrl: null,
    portfolioUrl: null,
  },
  skills: [
    {
      id: "s1",
      name: "TypeScript",
      category: "Languages",
      proficiency: 5,
      yearsExperience: 3,
      notes: null,
    },
    {
      id: "s2",
      name: "Node.js",
      category: "Frameworks",
      proficiency: 4,
      yearsExperience: 3,
      notes: null,
    },
    {
      id: "s3",
      name: "C++",
      category: "Languages",
      proficiency: 2,
      yearsExperience: 1,
      notes: null,
    },
  ],
  experiences: [
    {
      id: "e1",
      company: "Aperture",
      role: "Software Engineer",
      location: "Remote",
      startDate: "2025-01-01",
      endDate: null,
      bullets: [
        {
          id: "b1",
          text: "Built NestJS services handling 2,000 requests per minute",
          skills: ["NestJS"],
        },
        {
          id: "b2",
          text: "UNRELATED-SECRET-BULLET about payroll exports",
          skills: [],
        },
      ],
    },
  ],
  projects: [],
  education: [
    {
      id: "d1",
      institution: "University of Padova",
      degree: "MSc",
      field: "Computer Science",
      country: "Italy",
      startDate: "2024-09-01",
      endDate: null,
    },
  ],
}

const JD =
  "Acme builds payment tools. You will work with Kubernetes, TypeScript and Node.js. Founded in 2015, 40 engineers."

const input: WritingInput = {
  company: "Acme",
  title: "Backend Engineer",
  description: JD,
  pairs: [
    { requirement: "TypeScript", evidence: "3 years of TypeScript" },
    {
      requirement: "Node.js services",
      evidence: "Built NestJS services handling 2,000 requests per minute",
    },
  ],
  variantSummary: "VARIANT SUMMARY from the owner.",
}

// A fake model that answers with the given replies in order.
const fakeLlm = (...replies: unknown[]) => {
  const queue = [...replies]
  const fn = vi.fn(
    async (req: {
      schema: { parse: (x: unknown) => unknown }
      user: string
      system: string
      model: string
    }) => req.schema.parse(queue.shift()),
  )
  return fn as unknown as typeof completeJson & typeof fn
}

const words = (n: number, head = "") =>
  `${head} ${Array.from({ length: n }, () => "word").join(" ")}`.trim()

const GOOD_SUMMARY =
  "Backend engineer with 3 years of TypeScript. Built NestJS services handling 2,000 requests per minute."

const goodLetter = () =>
  [
    `Dear Hiring Team, I am applying for the Backend Engineer role at Acme. ${words(40)}.`,
    `${words(40)}.`,
    `${words(30)}. Thank you for reading.`,
  ].join("\n\n")

describe("BANNED_PHRASES", () => {
  it("holds the required phrases", () => {
    for (const p of [
      "excited to apply",
      "writing to express my interest",
      "passionate",
      "team player",
      "fast-paced",
      "dynamic environment",
      "synergy",
      "hit the ground running",
    ]) {
      expect(BANNED_PHRASES).toContain(p)
    }
  })
})

describe("checkGrounding", () => {
  it("flags a number that is not in the profile", () => {
    const issues = checkGrounding("Cut errors by 73%", snapshot, JD)
    expect(issues).toHaveLength(1)
    expect(issues[0]).toContain("73%")
  })

  it("accepts numbers from bullets, summary and dates, however they are written", () => {
    expect(
      checkGrounding(
        "Handled 2000 requests per minute for 3 years, since 2025.",
        snapshot,
        JD,
      ),
    ).toEqual([])
    expect(checkGrounding("Handled 2,000 requests", snapshot, JD)).toEqual([])
  })

  it("does not take a number from the job description as the candidate's own", () => {
    const issues = checkGrounding("Led 40 engineers", snapshot, JD)
    expect(issues.some((i) => i.includes("40"))).toBe(true)
  })

  it("flags a skill that is in the output and the posting but not in the profile", () => {
    const issues = checkGrounding("I ran Kubernetes clusters", snapshot, JD)
    expect(issues).toHaveLength(1)
    expect(issues[0]).toContain("Kubernetes")
  })

  it("does not flag it when the profile lists it", () => {
    const withK8s: ProfileSnapshot = {
      ...snapshot,
      skills: [
        ...snapshot.skills,
        {
          id: "s9",
          name: "Kubernetes",
          category: "Tools",
          proficiency: 3,
          yearsExperience: 1,
          notes: null,
        },
      ],
    }
    expect(checkGrounding("I ran Kubernetes clusters", withK8s, JD)).toEqual([])
  })

  it("flags a technology the profile lacks even when the posting does not mention it", () => {
    const issues = checkGrounding("I ran Terraform stacks", snapshot, JD)
    expect(issues).toHaveLength(1)
    expect(issues[0]).toContain("Terraform")
  })

  it("knows tokens with a dot, plus or hash and matches case-insensitively", () => {
    expect(
      checkGrounding("Wrote node.js and C++ and typescript", snapshot, JD),
    ).toEqual([])
    const issues = checkGrounding(
      "Wrote C# and ASP.NET",
      snapshot,
      "We use C# and ASP.NET daily",
    )
    expect(issues.join(" ")).toContain("C#")
    expect(issues.join(" ")).toContain("ASP.NET")
  })

  it("ignores common capitalised words, and names it is told to allow", () => {
    const jd = "The Team at Globex wants a Backend Engineer. We value Quality."
    expect(
      checkGrounding("The Team at Globex wants Quality.", snapshot, jd, [
        "Globex",
        "Quality",
      ]),
    ).toEqual([])
    expect(checkGrounding("The Team at Globex.", snapshot, jd)).toHaveLength(1)
  })

  it("reports each problem once", () => {
    const issues = checkGrounding(
      "73% then 73% and Kubernetes, Kubernetes",
      snapshot,
      JD,
    )
    expect(issues).toHaveLength(2)
  })
})

describe("checkCoverLetter", () => {
  const meta = { company: "Acme", title: "Backend Engineer" }

  it("accepts a good letter", () => {
    expect(checkCoverLetter(goodLetter(), meta)).toEqual([])
  })

  it("flags a missing company name and a missing title, in any case", () => {
    expect(
      checkCoverLetter(goodLetter().replaceAll("Acme", "them"), meta).join(" "),
    ).toMatch(/company/i)
    expect(
      checkCoverLetter(
        goodLetter().replaceAll("Backend Engineer", "job"),
        meta,
      ).join(" "),
    ).toMatch(/title/i)
    expect(
      checkCoverLetter(goodLetter().replaceAll("Acme", "ACME"), meta),
    ).toEqual([])
  })

  it.each([
    "[Company]",
    "[name]",
    "[Role]",
    "[position]",
    "{{company}}",
    "TODO",
    "lorem ipsum",
  ])("flags the placeholder %s", (placeholder) => {
    const issues = checkCoverLetter(`${goodLetter()} ${placeholder}`, meta)
    expect(issues.join(" ")).toMatch(/placeholder/i)
  })

  it.each(BANNED_PHRASES)("flags the banned phrase %s", (phrase) => {
    const issues = checkCoverLetter(
      `${goodLetter()} I am ${phrase.toUpperCase()}.`,
      meta,
    )
    expect(issues.join(" ")).toContain(phrase)
  })

  it("flags 80 words and 400 words, not 120 or 250", () => {
    const base = "Acme Backend Engineer"
    const letter = (n: number) => words(n - 3, base)
    expect(checkCoverLetter(letter(80), meta).join(" ")).toMatch(/words/)
    expect(checkCoverLetter(letter(400), meta).join(" ")).toMatch(/words/)
    expect(checkCoverLetter(letter(119), meta).join(" ")).toMatch(/words/)
    expect(checkCoverLetter(letter(120), meta)).toEqual([])
    expect(checkCoverLetter(letter(250), meta)).toEqual([])
    expect(checkCoverLetter(letter(251), meta).join(" ")).toMatch(/words/)
  })

  it("flags more than 3 paragraphs", () => {
    const four = [1, 2, 3, 4]
      .map((i) => words(35, i === 1 ? "Acme Backend Engineer" : ""))
      .join("\n\n")
    expect(checkCoverLetter(four, meta).join(" ")).toMatch(/paragraph/i)
    const three = [1, 2, 3]
      .map((i) => words(45, i === 1 ? "Acme Backend Engineer" : ""))
      .join("\n\n")
    expect(checkCoverLetter(three, meta)).toEqual([])
  })
})

describe("writeSummary", () => {
  it("returns a clean first answer without a retry", async () => {
    const llm = fakeLlm({ text: GOOD_SUMMARY })
    const out = await writeSummary(input, snapshot, llm)
    expect(out).toEqual({ text: GOOD_SUMMARY, usedFallback: false })
    expect(llm).toHaveBeenCalledTimes(1)
  })

  it("retries once, with the issues listed, when the first answer has an ungrounded number", async () => {
    const llm = fakeLlm(
      { text: "Backend engineer. Cut errors by 73%." },
      { text: GOOD_SUMMARY },
    )
    const out = await writeSummary(input, snapshot, llm)
    expect(out).toEqual({ text: GOOD_SUMMARY, usedFallback: false })
    expect(llm).toHaveBeenCalledTimes(2)
    const retryUser = (llm.mock.calls[1][0] as { user: string }).user
    expect(retryUser).toContain("73%")
  })

  it("returns the variant summary with usedFallback when the retry fails too", async () => {
    const llm = fakeLlm(
      { text: "Backend engineer. Cut errors by 73%." },
      { text: "Backend engineer. Cut errors by 91%." },
    )
    const out = await writeSummary(input, snapshot, llm)
    expect(out).toEqual({
      text: "VARIANT SUMMARY from the owner.",
      usedFallback: true,
      reason: "checks_failed",
    })
    expect(llm).toHaveBeenCalledTimes(2)
  })

  it("holds the answer to 2 to 4 sentences and 450 characters", async () => {
    const one = "Backend engineer with 3 years of TypeScript."
    const five = "A one. B two. C three. D four. E five."
    const long = `${"Backend engineer with TypeScript. ".repeat(14)}`
    for (const bad of [one, five, long]) {
      const out = await writeSummary(
        input,
        snapshot,
        fakeLlm({ text: bad }, { text: bad }),
      )
      expect(out.usedFallback, bad).toBe(true)
    }
    const four =
      "Backend engineer. Built services. Worked with TypeScript. Based in Padova."
    expect(
      (await writeSummary(input, snapshot, fakeLlm({ text: four })))
        .usedFallback,
    ).toBe(false)
  })

  it("rejects a banned phrase", async () => {
    const bad = "Passionate backend engineer. Built services with TypeScript."
    const out = await writeSummary(
      input,
      snapshot,
      fakeLlm({ text: bad }, { text: bad }),
    )
    expect(out.usedFallback).toBe(true)
  })
})

describe("writeCoverLetter", () => {
  it("returns a clean letter with no warnings and no retry", async () => {
    const llm = fakeLlm({ text: goodLetter() })
    const out = await writeCoverLetter(input, snapshot, llm)
    expect(out).toEqual({ text: goodLetter(), warnings: [] })
    expect(llm).toHaveBeenCalledTimes(1)
  })

  it("retries once and returns the fixed letter", async () => {
    const bad = goodLetter().replaceAll("Acme", "[Company]")
    const llm = fakeLlm({ text: bad }, { text: goodLetter() })
    const out = await writeCoverLetter(input, snapshot, llm)
    expect(out.warnings).toEqual([])
    expect(out.text).toBe(goodLetter())
    expect((llm.mock.calls[1][0] as { user: string }).user).toMatch(
      /placeholder|company/i,
    )
  })

  it("returns the text with warnings when it still fails after the retry", async () => {
    const bad = `${goodLetter()} I am passionate. Cut errors by 73%.`
    const llm = fakeLlm({ text: bad }, { text: bad })
    const out = await writeCoverLetter(input, snapshot, llm)
    expect(llm).toHaveBeenCalledTimes(2)
    expect(out.text).toBe(bad)
    expect(out.warnings.join(" ")).toContain("passionate")
    expect(out.warnings.join(" ")).toContain("73%")
  })

  it("keeps the attempt with fewer problems", async () => {
    const worse = `${goodLetter()} I am passionate. Cut errors by 73%.`
    const better = `${goodLetter()} I am passionate.`
    const out = await writeCoverLetter(
      input,
      snapshot,
      fakeLlm({ text: better }, { text: worse }),
    )
    expect(out.text).toBe(better)
    expect(out.warnings).toHaveLength(1)
  })

  it("does not flag the company or the title as ungrounded", async () => {
    const letter = goodLetter()
      .replace("Acme", "Globex Labs")
      .replace("Backend Engineer", "Platform Engineer")
    const out = await writeCoverLetter(
      {
        ...input,
        company: "Globex Labs",
        title: "Platform Engineer",
        description: "Globex Labs hires a Platform Engineer.",
      },
      snapshot,
      fakeLlm({ text: letter }),
    )
    expect(out.warnings).toEqual([])
  })
})

describe("writeMotivation", () => {
  const motivationInput = {
    company: "Acme",
    title: "Backend Engineer",
    description: JD,
  }

  it("returns null when the model returns null", async () => {
    expect(
      await writeMotivation(motivationInput, snapshot, fakeLlm({ text: null })),
    ).toBeNull()
  })

  it("returns null without asking the model when the posting has no description", async () => {
    const llm = fakeLlm({ text: "x" })
    expect(
      await writeMotivation(
        { ...motivationInput, description: "   " },
        snapshot,
        llm,
      ),
    ).toBeNull()
    expect(llm).not.toHaveBeenCalled()
  })

  it("returns the text, trimmed", async () => {
    const text = "Acme builds payment tools. That fits my TypeScript work."
    expect(
      await writeMotivation(
        motivationInput,
        snapshot,
        fakeLlm({ text: `  ${text}\n` }),
      ),
    ).toBe(text)
  })

  it("allows a number that is in the posting, and drops a draft with a number from nowhere", async () => {
    expect(
      await writeMotivation(
        motivationInput,
        snapshot,
        fakeLlm({ text: "Acme was founded in 2015. It fits my work." }),
      ),
    ).toContain("2015")
    expect(
      await writeMotivation(
        motivationInput,
        snapshot,
        fakeLlm({ text: "Acme has 900 offices. It fits my work." }),
      ),
    ).toBeNull()
  })
})

describe("what the model is sent", () => {
  it("is the posting and the evidence pairs, never the whole profile, on every call", async () => {
    const llm = fakeLlm(
      { text: "Backend engineer. Cut errors by 73%." },
      { text: GOOD_SUMMARY },
      { text: goodLetter().replaceAll("Acme", "[Company]") },
      { text: goodLetter() },
      { text: "Acme builds payment tools. It fits my work." },
    )
    await writeSummary(input, snapshot, llm)
    await writeCoverLetter(input, snapshot, llm)
    await writeMotivation(input, snapshot, llm)
    expect(llm).toHaveBeenCalledTimes(5)
    for (const [req] of llm.mock.calls as unknown as [
      { user: string; system: string; model: string },
    ][]) {
      expect(req.model).toBe("claude-sonnet-5-5")
      const sent = `${req.system}\n${req.user}`
      expect(sent).toContain("Acme")
      expect(sent).not.toContain("UNRELATED-SECRET-BULLET")
      expect(sent).not.toContain("ada@example.com")
      expect(sent).not.toContain("Ada Lovelace")
      expect(sent).not.toContain("University of Padova")
    }
    for (const [req] of (
      llm.mock.calls as unknown as [{ user: string }][]
    ).slice(0, 4)) {
      for (const pair of input.pairs) {
        expect(req.user).toContain(pair.requirement)
        expect(req.user).toContain(pair.evidence)
      }
    }
  })
})

describe("model errors never escape", () => {
  // The message of the thrown error carries things that must not be passed on.
  const LEAK = "sk-ant-LEAKED-KEY and the prompt text"
  const throwing = () =>
    vi.fn(async () => {
      throw new Error(LEAK)
    }) as unknown as typeof completeJson

  it("writeSummary falls back to the variant summary with a reason code and no error text", async () => {
    const out = await writeSummary(input, snapshot, throwing())
    expect(out).toEqual({
      text: "VARIANT SUMMARY from the owner.",
      usedFallback: true,
      reason: "model_error",
    })
    expect(JSON.stringify(out)).not.toContain("LEAKED")
  })

  it("writeSummary falls back when only the retry throws", async () => {
    const queue: unknown[] = [{ text: "Backend engineer. Cut errors by 73%." }]
    const llm = vi.fn(
      async (req: { schema: { parse: (x: unknown) => unknown } }) => {
        if (queue.length === 0) throw new Error(LEAK)
        return req.schema.parse(queue.shift())
      },
    ) as unknown as typeof completeJson
    const out = await writeSummary(input, snapshot, llm)
    expect(out.usedFallback).toBe(true)
    expect(out.reason).toBe("model_error")
    expect(JSON.stringify(out)).not.toContain("LEAKED")
  })

  it("writeCoverLetter returns no text, a warning and a reason code", async () => {
    const out = await writeCoverLetter(input, snapshot, throwing())
    expect(out.text).toBe("")
    expect(out.reason).toBe("model_error")
    expect(out.warnings).toHaveLength(1)
    expect(JSON.stringify(out)).not.toContain("LEAKED")
  })

  it("writeCoverLetter keeps the first attempt, with its problems, when only the retry throws", async () => {
    const bad = `${goodLetter()} I am passionate.`
    let calls = 0
    const llm = vi.fn(
      async (req: { schema: { parse: (x: unknown) => unknown } }) => {
        calls++
        if (calls > 1) throw new Error(LEAK)
        return req.schema.parse({ text: bad })
      },
    ) as unknown as typeof completeJson
    const out = await writeCoverLetter(input, snapshot, llm)
    expect(out.text).toBe(bad)
    expect(out.warnings.join(" ")).toContain("passionate")
    expect(out.reason).toBe("model_error")
    expect(JSON.stringify(out)).not.toContain("LEAKED")
  })

  it("writeMotivation returns null", async () => {
    expect(
      await writeMotivation(
        { company: "Acme", title: "Dev", description: JD },
        snapshot,
        throwing(),
      ),
    ).toBeNull()
  })

  it("a wrapper that throws a non-Error value is handled too", async () => {
    const llm = vi.fn(async () => {
      throw "plain string"
    }) as unknown as typeof completeJson
    expect((await writeSummary(input, snapshot, llm)).reason).toBe(
      "model_error",
    )
  })
})

describe("what the prompts say", () => {
  it("asks for English in all three system prompts", async () => {
    const llm = fakeLlm(
      { text: GOOD_SUMMARY },
      { text: goodLetter() },
      { text: "Acme builds payment tools. It fits my work." },
    )
    await writeSummary(input, snapshot, llm)
    await writeCoverLetter(input, snapshot, llm)
    await writeMotivation(input, snapshot, llm)
    for (const [req] of llm.mock.calls as unknown as [{ system: string }][]) {
      expect(req.system).toMatch(/Write in English/)
    }
  })

  it("lists the recorded metrics when the snapshot has them, and only them", async () => {
    const withMetrics: ProfileSnapshot = {
      ...snapshot,
      experiences: [
        {
          ...snapshot.experiences[0],
          bullets: [
            {
              ...snapshot.experiences[0].bullets[0],
              metric: "40% fewer errors",
            },
            { ...snapshot.experiences[0].bullets[1], metric: null },
          ],
        },
      ],
    }
    const llm = fakeLlm({ text: GOOD_SUMMARY })
    await writeSummary(input, withMetrics, llm)
    const sent = llm.mock.calls[0][0].user
    expect(sent).toContain("Results the candidate has recorded")
    expect(sent).toContain("40% fewer errors")
    expect(sent).not.toContain("UNRELATED-SECRET-BULLET")

    const plain = fakeLlm({ text: GOOD_SUMMARY })
    await writeSummary(input, snapshot, plain)
    expect(plain.mock.calls[0][0].user).not.toContain("recorded")
  })

  it("accepts a number that is only in a recorded metric", async () => {
    const withMetrics: ProfileSnapshot = {
      ...snapshot,
      experiences: [
        {
          ...snapshot.experiences[0],
          bullets: [
            {
              ...snapshot.experiences[0].bullets[0],
              metric: "40% fewer errors",
            },
          ],
        },
      ],
    }
    const text =
      "Backend engineer with 3 years of TypeScript. Cut errors by 40%."
    const llm = fakeLlm({ text })
    expect(await writeSummary(input, withMetrics, llm)).toEqual({
      text,
      usedFallback: false,
    })
    const without = fakeLlm({ text }, { text })
    expect((await writeSummary(input, snapshot, without)).usedFallback).toBe(
      true,
    )
  })
})

describe("m8: the greeting and the sign-off are part of the letter", () => {
  const meta = { company: "Acme", title: "Backend Engineer" }
  const body = (n: number, head = "") => `${head} ${words(n)}.`.trim()

  const inside = [
    `Dear Hiring Manager,\n${body(40, "I am applying for the Backend Engineer role at Acme.")}`,
    body(40),
    `${body(30)}\nKind regards,\nAda Lovelace`,
  ].join("\n\n")

  it("accepts a letter whose greeting and sign-off sit inside its three paragraphs", () => {
    expect(checkCoverLetter(inside, meta)).toEqual([])
  })

  it("counts them as paragraphs when they stand alone: greeting, three paragraphs and sign-off are five", () => {
    const apart = [
      "Dear Hiring Manager,",
      body(40, "I am applying for the Backend Engineer role at Acme."),
      body(40),
      body(30),
      "Kind regards,\nAda Lovelace",
    ].join("\n\n")
    expect(checkCoverLetter(apart, meta).join(" ")).toMatch(/5 paragraphs/)
  })

  it("counts their words in the word limit", () => {
    const sixWordsShort = [
      body(40, "I am applying for the Backend Engineer role at Acme."),
      body(40),
      body(24),
    ].join("\n\n")
    expect(checkCoverLetter(sixWordsShort, meta).join(" ")).toMatch(/words/)
    expect(
      checkCoverLetter(
        `Dear Hiring Manager,\n${sixWordsShort}\nKind regards,\nAda Lovelace`,
        meta,
      ),
    ).toEqual([])
  })

  it("checks names for grounding, and puts the candidate's own name under the sign-off", async () => {
    const mine = await writeCoverLetter(
      input,
      snapshot,
      fakeLlm({ text: inside }),
    )
    expect(mine.warnings).toEqual([])
    // A foreign name under the sign-off is replaced by the candidate's.
    const signed = inside.replace("Ada Lovelace", "Maria Rossi")
    const fixed = await writeCoverLetter(
      input,
      snapshot,
      fakeLlm({ text: signed }),
    )
    expect(fixed.text).not.toContain("Rossi")
    expect(fixed.text).toContain("Ada Lovelace")
    // A foreign name in the body is still caught.
    const inBody = inside.replace(
      "I am applying for",
      "Maria Rossi recommended that I apply. I am applying for",
    )
    const out = await writeCoverLetter(
      input,
      snapshot,
      fakeLlm({ text: inBody }, { text: inBody }),
    )
    expect(out.warnings.join(" ")).toContain("Rossi")
  })

  it("tells the model where they go", async () => {
    const llm = fakeLlm({ text: inside })
    await writeCoverLetter(input, snapshot, llm)
    expect(llm.mock.calls[0][0].system).toMatch(
      /greeting.*sign-off.*count in the word limit and in the paragraph limit/s,
    )
  })
})

describe("over-long model output is rejected before grounding", () => {
  const tooLongSummary =
    `${"Backend engineer with TypeScript. ".repeat(14)}`.trim()
  const hugeText = `${"Alpha Beta Gamma ".repeat(70_000)}`

  it("writeSummary: an over-long answer is a failed attempt with a retry, and grounding never sees it", async () => {
    // It also holds an ungrounded number: if grounding had run, the retry text
    // would have been judged by that and the reason would be checks_failed.
    const bad = `${tooLongSummary} Cut errors by 73%.`
    const llm = fakeLlm({ text: bad }, { text: bad })
    const out = await writeSummary(input, snapshot, llm)
    expect(out).toEqual({
      text: "VARIANT SUMMARY from the owner.",
      usedFallback: true,
      reason: "too_long",
    })
    expect(llm).toHaveBeenCalledTimes(2)
  })

  it("writeSummary: the retry prompt for an over-long answer lists the length only, not grounding problems", async () => {
    const bad = `${tooLongSummary} Cut errors by 73%.`
    const llm = fakeLlm({ text: bad }, { text: GOOD_SUMMARY })
    await writeSummary(input, snapshot, llm)
    const problems = llm.mock.calls[1][0].user.split("It had these problems")[1]
    expect(problems).toMatch(/characters; it must have at most 450/)
    expect(problems).not.toMatch(/not in the profile/)
  })

  it("writeSummary: an over-long first answer followed by a good one is used", async () => {
    const out = await writeSummary(
      input,
      snapshot,
      fakeLlm({ text: tooLongSummary }, { text: GOOD_SUMMARY }),
    )
    expect(out).toEqual({ text: GOOD_SUMMARY, usedFallback: false })
  })

  it("writeSummary: a 1 MB answer is rejected at once and the retry prompt stays small", async () => {
    const llm = fakeLlm({ text: hugeText }, { text: GOOD_SUMMARY })
    const start = performance.now()
    const out = await writeSummary(input, snapshot, llm)
    expect(performance.now() - start).toBeLessThan(5000)
    expect(out).toEqual({ text: GOOD_SUMMARY, usedFallback: false })
    expect(llm.mock.calls[1][0].user.length).toBeLessThan(20_000)
  })

  it("writeCoverLetter: two over-long answers give no text, the reason too_long and no error text", async () => {
    const long = `${goodLetter()} ${words(300)}.`
    const llm = fakeLlm({ text: long }, { text: long })
    const out = await writeCoverLetter(input, snapshot, llm)
    expect(out.text).toBe("")
    expect(out.reason).toBe("too_long")
    expect(out.warnings).toHaveLength(1)
    expect(out.warnings[0]).toMatch(/too long/i)
    expect(llm).toHaveBeenCalledTimes(2)
  })

  it("writeCoverLetter: an over-long first answer followed by a good one is used", async () => {
    const out = await writeCoverLetter(
      input,
      snapshot,
      fakeLlm(
        { text: `${goodLetter()} ${words(300)}.` },
        { text: goodLetter() },
      ),
    )
    expect(out).toEqual({ text: goodLetter(), warnings: [] })
  })

  it("writeCoverLetter: a good first answer with problems is kept when the retry is over-long", async () => {
    const flawed = `${goodLetter()} I am passionate.`
    const out = await writeCoverLetter(
      input,
      snapshot,
      fakeLlm({ text: flawed }, { text: `${goodLetter()} ${words(300)}.` }),
    )
    expect(out.text).toBe(flawed)
    expect(out.warnings.join(" ")).toContain("passionate")
  })

  it("writeCoverLetter: a 1 MB answer is rejected at once", async () => {
    const start = performance.now()
    const out = await writeCoverLetter(
      input,
      snapshot,
      fakeLlm({ text: hugeText }, { text: hugeText }),
    )
    expect(performance.now() - start).toBeLessThan(5000)
    expect(out.reason).toBe("too_long")
    expect(out.text).toBe("")
  })

  it("writeMotivation: a draft over the length limit is dropped even when everything in it is grounded", async () => {
    const grounded = "Acme builds payment tools. ".repeat(60).trim()
    expect(grounded.length).toBeGreaterThan(1200)
    expect(grounded.length).toBeLessThan(20_000)
    expect(
      await writeMotivation(
        { company: "Acme", title: "Dev", description: JD },
        snapshot,
        fakeLlm({ text: grounded }),
      ),
    ).toBeNull()
    const short = "Acme builds payment tools. That fits my work."
    expect(
      await writeMotivation(
        { company: "Acme", title: "Dev", description: JD },
        snapshot,
        fakeLlm({ text: short }),
      ),
    ).toBe(short)
  })

  it("writeMotivation: an over-long draft is dropped before grounding", async () => {
    const start = performance.now()
    const out = await writeMotivation(
      { company: "Acme", title: "Dev", description: JD },
      snapshot,
      fakeLlm({ text: hugeText }),
    )
    expect(performance.now() - start).toBeLessThan(5000)
    expect(out).toBeNull()
  })
})

describe("a posting made of digits does not stall any writer", () => {
  const digits = "7".repeat(100_000)
  const posting = `Acme builds payment tools. ${digits}`
  const longInput = { ...input, description: posting }
  const timed = async <T>(run: () => Promise<T>) => {
    const start = performance.now()
    const result = await run()
    return { result, ms: performance.now() - start }
  }

  it("writeSummary, with the retry path", async () => {
    const bad = "Backend engineer. Cut errors by 73%."
    const { result, ms } = await timed(() =>
      writeSummary(
        longInput,
        snapshot,
        fakeLlm({ text: bad }, { text: GOOD_SUMMARY }),
      ),
    )
    expect(ms).toBeLessThan(5000)
    expect(result.text).toBe(GOOD_SUMMARY)
  })

  it("writeCoverLetter, with the retry path", async () => {
    const { result, ms } = await timed(() =>
      writeCoverLetter(
        longInput,
        snapshot,
        fakeLlm(
          { text: goodLetter().replaceAll("Acme", "[Company]") },
          { text: goodLetter() },
        ),
      ),
    )
    expect(ms).toBeLessThan(5000)
    expect(result.text).toBe(goodLetter())
  })

  it("writeMotivation", async () => {
    const { result, ms } = await timed(() =>
      writeMotivation(
        { company: "Acme", title: "Dev", description: posting },
        snapshot,
        fakeLlm({ text: "Acme builds payment tools. That fits my work." }),
      ),
    )
    expect(ms).toBeLessThan(5000)
    expect(result).toBe("Acme builds payment tools. That fits my work.")
  })

  // A place the posting names is known to the checks; one named past the first
  // 6000 characters (what the prompt shows) is not, though it is under the
  // 20,000 characters that groundingIssues reads.
  const withFarPlace = {
    ...input,
    description: `${"Acme builds payment tools. ".repeat(300)} The office is in Milan.`,
  }

  it("writeSummary: the checks do not see a place named past the prompt's part of the posting", async () => {
    expect(withFarPlace.description.length).toBeGreaterThan(8000)
    const first = `${GOOD_SUMMARY} Based near Milan.`
    const llm = fakeLlm({ text: first }, { text: GOOD_SUMMARY })
    const out = await writeSummary(withFarPlace, snapshot, llm)
    expect(llm).toHaveBeenCalledTimes(2)
    expect(out.text).toBe(GOOD_SUMMARY)
  })

  it("writeCoverLetter: the same", async () => {
    const first = `${goodLetter()} I would welcome a role in Milan.`
    const llm = fakeLlm({ text: first }, { text: goodLetter() })
    const out = await writeCoverLetter(withFarPlace, snapshot, llm)
    expect(llm).toHaveBeenCalledTimes(2)
    expect(out.text).toBe(goodLetter())
  })

  it("the checks see only the part of the posting that the prompt shows", async () => {
    // A figure beyond the first 6000 characters is not in what the model was
    // given, so it cannot make a text grounded.
    const farOut = `${"Acme builds payment tools. ".repeat(300)} Kubernetes is used with 4242 engineers.`
    const out = await writeMotivation(
      { company: "Acme", title: "Dev", description: farOut },
      snapshot,
      fakeLlm({ text: "Acme uses Kubernetes with 4242 engineers." }),
    )
    expect(out).toBeNull()
  })
})

describe("a redaction placeholder in the evidence", () => {
  const redacted: WritingInput = {
    ...input,
    pairs: [
      {
        requirement: "Insurance platforms",
        evidence:
          "Built the quote flow for an insurance carrier client, covering address checks",
      },
    ],
    variantSummary: "Backend work for an insurance carrier client.",
  }
  const system = (llm: ReturnType<typeof fakeLlm>) =>
    (llm.mock.calls[0][0] as { system: string }).system
  const user = (llm: ReturnType<typeof fakeLlm>) =>
    (llm.mock.calls[0][0] as { user: string }).user

  it("is not shown to the model for the summary: the work is described as a client's", async () => {
    const llm = fakeLlm({ text: GOOD_SUMMARY })
    await writeSummary(redacted, snapshot, llm)
    expect(user(llm)).not.toMatch(/insurance carrier client/i)
    expect(user(llm)).toContain("for a client, covering address checks")
    expect(user(llm)).toContain("Backend work for a client.")
  })

  it("is not shown to the model for the letter either", async () => {
    const llm = fakeLlm({ text: goodLetter() })
    await writeCoverLetter(redacted, snapshot, llm)
    expect(user(llm)).not.toMatch(/insurance carrier client/i)
  })

  it("is named in the rules, so the model knows never to write it", async () => {
    const llm = fakeLlm({ text: GOOD_SUMMARY })
    await writeSummary(redacted, snapshot, llm)
    expect(system(llm)).toMatch(/never write.*\[redacted\]/i)
  })

  it("still fails a text that carries it, whatever the model was shown", async () => {
    const bad = `${GOOD_SUMMARY} Quote flow for an insurance carrier client.`
    const llm = fakeLlm({ text: bad }, { text: bad })
    const out = await writeSummary(redacted, snapshot, llm)
    expect(out.usedFallback).toBe(true)
    expect(out.reason).toBe("checks_failed")
  })
})

describe("finishLetter", () => {
  const body = "I am applying for the role.\n\nMy work fits it.\n\nThank you."

  it("puts the candidate's name under the sign-off", () => {
    const text = `Dear Team,\n${body}\nKind regards,\nThe Candidate`
    expect(finishLetter(text, "Ada Lovelace")).toBe(
      `Dear Team,\n${body}\nKind regards,\nAda Lovelace`,
    )
  })

  it("removes the blank lines around the greeting and the sign-off, and keeps the body's", () => {
    const text = `Dear Team,\n\n${body}\n\nBest regards,\n\nSomeone`
    expect(finishLetter(text, "Ada Lovelace")).toBe(
      `Dear Team,\n${body}\nBest regards,\nAda Lovelace`,
    )
  })

  it("makes the paragraph count the body's, not the greeting's and the sign-off's", () => {
    const out = finishLetter(
      `Dear Team,\n\n${body}\n\nKind regards,\n\nThe Candidate`,
      "Ada Lovelace",
    )
    expect(out.split(/\n\s*\n/)).toHaveLength(3)
  })

  it("leaves what follows the sign-off alone when no name is known", () => {
    const text = `Dear Team,\n${body}\nKind regards,\nThe Candidate`
    expect(finishLetter(text, null)).toBe(text)
    expect(finishLetter(text, "  ")).toBe(text)
  })

  it("replaces only the name line, and keeps any line after it", () => {
    const text = `Dear Team,\n${body}\nKind regards,\nThe Candidate\nMilan, Italy`
    expect(finishLetter(text, "Ada Lovelace")).toBe(
      `Dear Team,\n${body}\nKind regards,\nAda Lovelace\nMilan, Italy`,
    )
  })

  it("changes nothing in a letter with no sign-off", () => {
    const text = `Dear Team,\n${body}`
    expect(finishLetter(text, "Ada Lovelace")).toBe(text)
  })
})

describe("the letter's sign-off in writeCoverLetter", () => {
  const signed = (name: string) =>
    `${goodLetter().replace("Dear Hiring Team, ", "Dear Hiring Team,\n\n")}\n\nKind regards,\n\n${name}`

  it("is the candidate's name, and the letter then passes the paragraph limit", async () => {
    const llm = fakeLlm({ text: signed("The Candidate") })
    const out = await writeCoverLetter(input, snapshot, llm)
    expect(out.text.endsWith("Kind regards,\nAda Lovelace")).toBe(true)
    expect(out.warnings).toEqual([])
    expect(llm).toHaveBeenCalledTimes(1)
  })

  it("never reaches the model: not in the prompt, not in the retry", async () => {
    const llm = fakeLlm(
      {
        text: signed("The Candidate").replace(
          "Thank you for reading.",
          "Cut errors by 73%.",
        ),
      },
      { text: signed("The Candidate") },
    )
    await writeCoverLetter(input, snapshot, llm)
    expect(llm).toHaveBeenCalledTimes(2)
    for (const call of llm.mock.calls) {
      expect((call[0] as { user: string }).user).not.toContain("Ada Lovelace")
    }
  })
})
