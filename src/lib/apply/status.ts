// What the packet pages and routes share, with nothing server-only in it (no
// database, no file system), so a page may import it too.

export const APPLICATION_STATUSES = [
  "prepared",
  "applied",
  "acknowledged",
  "screen",
  "assessment",
  "interview",
  "offer",
  "rejected",
  "no_response",
  "withdrawn",
] as const

export type ApplicationStatus = (typeof APPLICATION_STATUSES)[number]

export const isApplicationStatus = (
  value: unknown,
): value is ApplicationStatus =>
  typeof value === "string" &&
  (APPLICATION_STATUSES as readonly string[]).includes(value)

// A row is created before the texts are written (the writers take a while), and
// its warnings hold this marker until the final update replaces them. So
// "being prepared" means exactly "the final update has not happened yet": a
// row without the marker is finished, whatever its texts say.
export const PREPARING_MARKER = "Being prepared"

// A marker older than this is a run that died (a restart, a crash, a request
// that hit its time limit): the row is removed and prepared again.
export const STALE_AFTER_MS = 5 * 60 * 1000

export const isPreparing = (application: { warnings: string[] }) =>
  application.warnings.includes(PREPARING_MARKER)

// The warning a packet carries when its PDF could not be made.
export const PDF_FAILED_WARNING = "The CV PDF could not be rendered"

// The ids the code makes for a packet (a number from the database counter, or
// the 16 hex characters of older packets): the only names a folder may have.
export const PACKET_ID_SHAPE = /^[a-z0-9]{1,32}$/
