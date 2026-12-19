import { z } from "zod"

export const parseListField = (text: string): string[] =>
  text
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)

const list = z.array(z.string().trim().min(1))
const optionalText = z.string().nullish()

export const SearchProfileInput = z.object({
  name: z.string().trim().min(1),
  enabled: z.boolean().default(true),
  jobTypes: z
    .array(z.enum(["internship", "part_time", "student_job", "full_time"]))
    .default([]),
  countries: list.default([]),
  locations: list.default([]),
  remote: z.enum(["onsite", "hybrid", "remote", "any"]).default("any"),
  queries: list.default([]),
  excludeKeywords: list.default([]),
  excludeCompanies: list.default([]),
  languages: z.array(z.literal("en")).min(1).default(["en"]),
  maxHoursPerWeek: z.number().int().min(1).max(60).nullish(),
  requireSponsorshipSignal: z.boolean().default(false),
  workRightsAuthorized: optionalText,
  workRightsNeedsSponsorship: optionalText,
  availabilityAnswer: optionalText,
  salaryFloor: z.number().int().min(0).nullish(),
  salaryAnswer: optionalText,
  minScore: z.number().min(1).max(5).default(3),
  cvVariantIds: list.default([]),
})

export type SearchProfileInput = z.infer<typeof SearchProfileInput>

const GENERIC_QUERIES = [
  "backend engineer",
  "full stack developer",
  "software engineer intern",
]

export const STARTER_PROFILES: SearchProfileInput[] = [
  {
    name: "italy-internship-parttime",
    jobTypes: ["internship", "part_time", "student_job"],
    locations: ["Milan", "Rome", "Turin", "Italy"],
    countries: ["Italy"],
    maxHoursPerWeek: 20,
  },
  {
    name: "italy-fulltime-sponsor",
    jobTypes: ["full_time"],
    locations: ["Italy"],
    countries: ["Italy"],
    requireSponsorshipSignal: true,
  },
  {
    name: "eu-fulltime-sponsor",
    jobTypes: ["full_time"],
    locations: ["Germany", "Netherlands", "Spain", "Ireland"],
    countries: ["Germany", "Netherlands", "Spain", "Ireland"],
    requireSponsorshipSignal: true,
  },
  {
    name: "remote-foreign",
    jobTypes: ["full_time"],
    remote: "remote",
  },
].map((p) => SearchProfileInput.parse({ queries: GENERIC_QUERIES, ...p }))
