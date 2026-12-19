import { MailError } from "../src/lib/mail/imap"
import { formatSummary, syncMailbox } from "../src/lib/mail/sync"
import { prisma } from "../src/lib/prisma"

// Reads the mailbox once (read-only) and prints counts. The settings come from
// .env (IMAP_HOST, IMAP_USER, IMAP_PASSWORD, APPLICATION_MAILBOX, ...).
async function main() {
  try {
    for (const line of formatSummary(await syncMailbox({ env: process.env }))) {
      console.log(line)
    }
  } catch (err) {
    // A code and a fixed message only: never what the server said.
    if (err instanceof MailError) {
      console.error(`Mail sync failed (${err.code}): ${err.message}`)
    } else {
      console.error("Mail sync failed.")
    }
    process.exitCode = 1
  } finally {
    await prisma.$disconnect()
  }
}

main()
