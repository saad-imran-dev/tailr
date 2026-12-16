import type { ProfileSnapshot, TailoredCV } from "@/lib/types"

export const sampleSnapshot: ProfileSnapshot = {
  profile: {
    name: "Ada Lovelace",
    email: "ada@example.com",
    phone: "+1 555 0100",
    location: "London",
    summary: "Pioneering software engineer.",
    githubUrl: "https://github.com/ada",
    linkedinUrl: null,
    portfolioUrl: null,
  },
  skills: [
    {
      id: "s1",
      name: "TypeScript",
      category: "Languages",
      proficiency: 5,
      yearsExperience: 6,
      notes: null,
    },
  ],
  experiences: [
    {
      id: "e1",
      company: "Analytical Engines",
      role: "Engineer",
      location: "London",
      startDate: "2020-01-01",
      endDate: null,
      bullets: [{ id: "b1", text: "Built things", skills: ["TypeScript"] }],
    },
  ],
  projects: [
    {
      id: "p1",
      name: "Note G",
      description: "First algorithm",
      techUsed: "Math",
      link: null,
      bullets: [{ id: "pb1", text: "Designed algorithm", skills: [] }],
    },
  ],
  education: [
    {
      id: "ed1",
      institution: "Self-taught",
      degree: "N/A",
      field: null,
      country: null,
      startDate: "1830-01-01",
      endDate: null,
    },
  ],
}

export const validTailoredCV: TailoredCV = {
  selectedSummary: "Engineer.",
  selectedSkills: [{ name: "TypeScript", category: "Languages" }],
  selectedExperiences: [
    {
      company: "Analytical Engines",
      role: "Engineer",
      location: "London",
      startDate: "2020-01-01",
      endDate: null,
      bullets: ["Built things"],
    },
  ],
  selectedProjects: [
    {
      name: "Note G",
      description: "First algorithm",
      techUsed: "Math",
      link: null,
      bullets: ["Designed algorithm"],
    },
  ],
  selectedEducation: [
    {
      institution: "Self-taught",
      degree: "N/A",
      field: null,
      country: null,
      startDate: "1830-01-01",
      endDate: null,
    },
  ],
  matchedKeywords: ["TypeScript"],
  missingKeywords: ["Go"],
}
