-- Packets made before the column had a default can hold NULL warnings, which
-- "not has" filters cannot see: make them empty lists.
UPDATE "Application" SET "warnings" = ARRAY[]::TEXT[] WHERE "warnings" IS NULL;

-- Events stored before this migration carry no evidence: matchedBy, effect and
-- resolution take their defaults ("none"), so none of them counts as a happened
-- or pending suggestion.

-- AlterTable
ALTER TABLE "Application" ADD COLUMN     "manualStatusAt" TIMESTAMP(3),
ALTER COLUMN "warnings" SET DEFAULT ARRAY[]::TEXT[];

-- AlterTable
ALTER TABLE "EmailEvent" ADD COLUMN     "conflict" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "effect" TEXT NOT NULL DEFAULT 'none',
ADD COLUMN     "matchedBy" TEXT NOT NULL DEFAULT 'none',
ADD COLUMN     "resolution" TEXT NOT NULL DEFAULT 'none',
ADD COLUMN     "resolvedAt" TIMESTAMP(3),
ADD COLUMN     "suggestedStatus" TEXT;
