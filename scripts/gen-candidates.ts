import { maskSecrets, runGeneration } from "../src/lib/candidates/build"
import { collectGithub } from "../src/lib/collect/github"
import { collectShortcut } from "../src/lib/collect/shortcut"
import { loadIngestConfig } from "../src/lib/ingest-config"

async function main() {
  const cfg = loadIngestConfig()
  const secrets = [
    process.env.SHORTCUT_API_TOKEN,
    ...cfg.githubAccounts.map((a) =>
      a.tokenEnv ? process.env[a.tokenEnv] : undefined,
    ),
  ]
  try {
    await runGeneration({
      cfg,
      env: process.env,
      collectShortcut: (token) => collectShortcut(token),
      collectGithub: (account) => collectGithub(account),
      log: (line) => console.log(line),
    })
  } catch (err) {
    // Only the message, with any token masked: collectors never put story or PR text in it.
    const message = err instanceof Error ? err.message : "unknown error"
    console.error(
      `Aborted, nothing was written: ${maskSecrets(message, secrets)}`,
    )
    process.exit(1)
  }
}

main()
