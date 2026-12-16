-- AlterTable
ALTER TABLE "MailSync" ADD COLUMN "stuckUid" INTEGER NOT NULL DEFAULT 0;

-- CreateTable
CREATE TABLE "StatusChange" (
    "id" TEXT NOT NULL,
    "applicationId" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "eventId" TEXT,
    "reverted" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "StatusChange_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "StatusChange_applicationId_idx" ON "StatusChange"("applicationId");

-- CreateIndex
CREATE INDEX "StatusChange_eventId_idx" ON "StatusChange"("eventId");

-- AddForeignKey
ALTER TABLE "StatusChange" ADD CONSTRAINT "StatusChange_applicationId_fkey" FOREIGN KEY ("applicationId") REFERENCES "Application"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StatusChange" ADD CONSTRAINT "StatusChange_eventId_fkey" FOREIGN KEY ("eventId") REFERENCES "EmailEvent"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Backfill 1: one row per mail that changed a status (a rule applied it, or the
-- owner accepted its suggestion), with the status it set.
INSERT INTO "StatusChange" ("id", "applicationId", "status", "source", "eventId", "reverted", "createdAt")
SELECT
  'sc' || md5(random()::text || clock_timestamp()::text || e."id"),
  e."applicationId",
  COALESCE(
    CASE WHEN e."effect" = 'suggested' THEN e."suggestedStatus" END,
    CASE e."class"
      WHEN 'acknowledgement' THEN 'acknowledged'
      WHEN 'recruiter_screen' THEN 'screen'
      WHEN 'assessment' THEN 'assessment'
      WHEN 'interview_invite' THEN 'interview'
      WHEN 'offer' THEN 'offer'
      WHEN 'rejection' THEN 'rejected'
    END
  ),
  'mail',
  e."id",
  false,
  e."createdAt"
FROM "EmailEvent" e
WHERE e."applicationId" IS NOT NULL
  AND (e."effect" = 'applied' OR (e."effect" = 'suggested' AND e."resolution" = 'accepted'))
  AND COALESCE(
    CASE WHEN e."effect" = 'suggested' THEN e."suggestedStatus" END,
    CASE e."class"
      WHEN 'acknowledgement' THEN 'acknowledged'
      WHEN 'recruiter_screen' THEN 'screen'
      WHEN 'assessment' THEN 'assessment'
      WHEN 'interview_invite' THEN 'interview'
      WHEN 'offer' THEN 'offer'
      WHEN 'rejection' THEN 'rejected'
    END
  ) IS NOT NULL;

-- Backfill 2: a packet whose status is above "prepared" and that has no row for
-- that status yet (the owner set it by hand, or it came before this table): one
-- row, source owner. A status that a mail already covers gets none.
INSERT INTO "StatusChange" ("id", "applicationId", "status", "source", "eventId", "reverted", "createdAt")
SELECT
  'sc' || md5(random()::text || clock_timestamp()::text || a."id"),
  a."id",
  a."status",
  'owner',
  NULL,
  false,
  COALESCE(a."manualStatusAt", a."appliedAt", a."createdAt")
FROM "Application" a
WHERE a."status" <> 'prepared'
  AND NOT EXISTS (
    SELECT 1 FROM "StatusChange" s
    WHERE s."applicationId" = a."id" AND s."status" = a."status"
  );
