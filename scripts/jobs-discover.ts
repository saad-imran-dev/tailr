import {
  DiscoveryBusyError,
  formatSummary,
  runDiscovery,
} from "../src/lib/jobs/discover"
import { ReadinessError } from "../src/lib/readiness"

async function main() {
  try {
    for (const line of formatSummary(await runDiscovery())) console.log(line)
  } catch (err) {
    if (err instanceof ReadinessError) {
      console.error("Not ready to search. Missing:")
      for (const item of err.missing) console.error(`  - ${item}`)
    } else if (err instanceof DiscoveryBusyError) {
      console.error(err.message)
    } else {
      // Only the kind of failure: the message can carry connection details.
      console.error("Discovery failed.")
    }
    process.exit(1)
  }
}

main()
