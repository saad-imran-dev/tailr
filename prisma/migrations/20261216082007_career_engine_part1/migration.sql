-- CreateTable
CREATE TABLE "SearchProfile" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "jobTypes" TEXT[],
    "countries" TEXT[],
    "locations" TEXT[],
    "remote" TEXT NOT NULL DEFAULT 'any',
    "queries" TEXT[],
    "excludeKeywords" TEXT[],
    "excludeCompanies" TEXT[],
    "languages" TEXT[] DEFAULT ARRAY['en']::TEXT[],
    "maxHoursPerWeek" INTEGER,
    "requireSponsorshipSignal" BOOLEAN NOT NULL DEFAULT false,
    "workRightsAuthorized" TEXT,
    "workRightsNeedsSponsorship" TEXT,
    "availabilityAnswer" TEXT,
    "salaryFloor" INTEGER,
    "salaryAnswer" TEXT,
    "minScore" DOUBLE PRECISION NOT NULL DEFAULT 3.0,
    "cvVariantIds" TEXT[],
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SearchProfile_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "JobPosting" (
    "id" TEXT NOT NULL,
    "searchProfileId" TEXT,
    "source" TEXT NOT NULL,
    "externalId" TEXT NOT NULL,
    "url" TEXT NOT NULL,
    "applyUrl" TEXT,
    "ats" TEXT NOT NULL DEFAULT 'unknown',
    "company" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "location" TEXT,
    "remote" BOOLEAN,
    "language" TEXT NOT NULL DEFAULT 'unknown',
    "sponsorship" TEXT NOT NULL DEFAULT 'unknown',
    "hoursPerWeek" INTEGER,
    "description" TEXT NOT NULL,
    "postedAt" TIMESTAMP(3),
    "fetchedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "seenCount" INTEGER NOT NULL DEFAULT 1,
    "dedupeKey" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'new',
    "filterReason" TEXT,
    "liveStatus" TEXT NOT NULL DEFAULT 'unknown',
    "liveCheckedAt" TIMESTAMP(3),

    CONSTRAINT "JobPosting_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "JobScore" (
    "id" TEXT NOT NULL,
    "jobId" TEXT NOT NULL,
    "score" DOUBLE PRECISION NOT NULL,
    "requirements" JSONB NOT NULL,
    "blockers" TEXT[],
    "signals" TEXT[],
    "summary" TEXT NOT NULL,
    "model" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "JobScore_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CompanyPortal" (
    "id" TEXT NOT NULL,
    "company" TEXT NOT NULL,
    "ats" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT true,

    CONSTRAINT "CompanyPortal_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Application" (
    "id" TEXT NOT NULL,
    "jobId" TEXT NOT NULL,
    "searchProfileId" TEXT,
    "cvVariantId" TEXT,
    "score" DOUBLE PRECISION,
    "status" TEXT NOT NULL DEFAULT 'prepared',
    "alias" TEXT NOT NULL,
    "summaryText" TEXT NOT NULL DEFAULT '',
    "coverLetterText" TEXT NOT NULL DEFAULT '',
    "answers" JSONB NOT NULL DEFAULT '[]',
    "pdfPath" TEXT,
    "warnings" TEXT[],
    "appliedAt" TIMESTAMP(3),
    "firstReplyAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Application_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "EmailEvent" (
    "id" TEXT NOT NULL,
    "messageId" TEXT NOT NULL,
    "applicationId" TEXT,
    "folder" TEXT NOT NULL,
    "receivedAt" TIMESTAMP(3) NOT NULL,
    "fromAddr" TEXT NOT NULL,
    "subject" TEXT NOT NULL,
    "snippet" TEXT NOT NULL,
    "class" TEXT NOT NULL,
    "confidence" DOUBLE PRECISION NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "EmailEvent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MailSync" (
    "id" TEXT NOT NULL,
    "folder" TEXT NOT NULL,
    "uidValidity" TEXT NOT NULL,
    "lastUid" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "MailSync_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "SearchProfile_name_key" ON "SearchProfile"("name");

-- CreateIndex
CREATE UNIQUE INDEX "JobPosting_externalId_key" ON "JobPosting"("externalId");

-- CreateIndex
CREATE INDEX "JobPosting_dedupeKey_idx" ON "JobPosting"("dedupeKey");

-- CreateIndex
CREATE UNIQUE INDEX "JobScore_jobId_key" ON "JobScore"("jobId");

-- CreateIndex
CREATE UNIQUE INDEX "CompanyPortal_ats_slug_key" ON "CompanyPortal"("ats", "slug");

-- CreateIndex
CREATE UNIQUE INDEX "Application_jobId_key" ON "Application"("jobId");

-- CreateIndex
CREATE UNIQUE INDEX "Application_alias_key" ON "Application"("alias");

-- CreateIndex
CREATE UNIQUE INDEX "EmailEvent_messageId_key" ON "EmailEvent"("messageId");

-- CreateIndex
CREATE UNIQUE INDEX "MailSync_folder_key" ON "MailSync"("folder");

-- AddForeignKey
ALTER TABLE "JobPosting" ADD CONSTRAINT "JobPosting_searchProfileId_fkey" FOREIGN KEY ("searchProfileId") REFERENCES "SearchProfile"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "JobScore" ADD CONSTRAINT "JobScore_jobId_fkey" FOREIGN KEY ("jobId") REFERENCES "JobPosting"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Application" ADD CONSTRAINT "Application_jobId_fkey" FOREIGN KEY ("jobId") REFERENCES "JobPosting"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EmailEvent" ADD CONSTRAINT "EmailEvent_applicationId_fkey" FOREIGN KEY ("applicationId") REFERENCES "Application"("id") ON DELETE SET NULL ON UPDATE CASCADE;
