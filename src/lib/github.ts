const GITHUB_API = "https://api.github.com"

type GitHubRepo = {
  name: string
  description: string | null
  html_url: string
  language: string | null
  topics?: string[]
  fork: boolean
  stargazers_count: number
}

export type ImportedProject = {
  name: string
  description: string
  techUsed: string
  link: string
}

/**
 * Fetch the authenticated user's own repositories, sorted by star count,
 * and return the top `limit` (excluding forks) mapped to Project fields.
 * Requires GITHUB_TOKEN in the environment.
 */
export async function fetchTopRepos(limit: number): Promise<ImportedProject[]> {
  const token = process.env.GITHUB_TOKEN
  if (!token) {
    throw new Error("GITHUB_TOKEN is not set. Add it to your .env file.")
  }

  const res = await fetch(
    `${GITHUB_API}/user/repos?affiliation=owner&per_page=100&sort=updated`,
    {
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
      },
    },
  )

  if (!res.ok) {
    const body = await res.text()
    throw new Error(`GitHub API error (${res.status}): ${body}`)
  }

  const repos: GitHubRepo[] = await res.json()

  return repos
    .filter((r) => !r.fork)
    .sort((a, b) => b.stargazers_count - a.stargazers_count)
    .slice(0, limit)
    .map((r) => ({
      name: r.name,
      description: r.description ?? "",
      techUsed:
        r.topics && r.topics.length > 0
          ? r.topics.join(", ")
          : (r.language ?? ""),
      link: r.html_url,
    }))
}
