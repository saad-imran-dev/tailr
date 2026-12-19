import {
  ScoreBusyError,
  formatSummary,
  runScoring,
} from "../src/lib/jobs/score-runner"
import { ReadinessError } from "../src/lib/readiness"

async function main() {
  try {
    for (const line of formatSummary(await runScoring())) console.log(line)
  } catch (err) {
    if (err instanceof ReadinessError) {
      console.error("Not ready to score. Missing:")
      for (const item of err.missing) console.error(`  - ${item}`)
    } else if (err instanceof ScoreBusyError) {
      console.error(err.message)
    } else {
      // Only the kind of failure: the message can carry connection details.
      console.error("Scoring failed.")
    }
    process.exit(1)
  }
}

main()
