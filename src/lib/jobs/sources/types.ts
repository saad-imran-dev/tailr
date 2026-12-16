export type RawJob = {
  source: string
  externalId: string
  url: string
  applyUrl: string | null
  company: string
  title: string
  location: string | null
  remote: boolean | null
  description: string
  postedAt: Date | null
  salary: {
    min: number | null
    max: number | null
    currency: string | null
  } | null
}

export type SourceResult = { jobs: RawJob[]; errors: string[] }
