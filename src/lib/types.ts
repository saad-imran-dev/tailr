export type ProfileSnapshot = {
  profile: {
    name: string
    email: string
    phone: string | null
    location: string | null
    summary: string
    githubUrl: string | null
    linkedinUrl: string | null
    portfolioUrl: string | null
  } | null
  skills: {
    id: string
    name: string
    category: string
    proficiency: number
    yearsExperience: number
    notes: string | null
  }[]
  experiences: {
    id: string
    company: string
    role: string
    location: string | null
    startDate: string
    endDate: string | null
    bullets: {
      id: string
      text: string
      skills: string[]
      // Only when the snapshot was loaded with includeMetrics (never for Gemini).
      metric?: string | null
    }[]
  }[]
  projects: {
    id: string
    name: string
    description: string
    techUsed: string
    link: string | null
    bullets: {
      id: string
      text: string
      skills: string[]
      // Only when the snapshot was loaded with includeMetrics (never for Gemini).
      metric?: string | null
    }[]
  }[]
  education: {
    id: string
    institution: string
    degree: string
    field: string | null
    country: string | null
    startDate: string
    endDate: string | null
  }[]
  languages?: { name: string; proficiency: string | null }[]
}

export type TailoredCV = {
  selectedSummary: string
  selectedSkills: { name: string; category: string }[]
  selectedExperiences: {
    company: string
    role: string
    location: string | null
    startDate: string
    endDate: string | null
    bullets: string[]
  }[]
  selectedProjects: {
    name: string
    description: string
    techUsed: string
    link: string | null
    bullets: string[]
  }[]
  selectedEducation: {
    institution: string
    degree: string
    field: string | null
    country: string | null
    startDate: string
    endDate: string | null
  }[]
  matchedKeywords: string[]
  missingKeywords: string[]
}
