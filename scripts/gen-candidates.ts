import { runCli } from "../src/lib/candidates/build"
import { collectGithub } from "../src/lib/collect/github"
import { collectShortcut } from "../src/lib/collect/shortcut"
import { requireIngestConfig } from "../src/lib/ingest-config"

async function main() {
  const code = await runCli({
    loadConfig: () => requireIngestConfig(),
    env: process.env,
    collectShortcut: (token) => collectShortcut(token),
    collectGithub: (account) => collectGithub(account),
    log: (line) => console.log(line),
    error: (line) => console.error(line),
  })
  if (code !== 0) process.exit(code)
}

main()
