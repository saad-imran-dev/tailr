-- A CV variant gets a pool of candidate bullets and a quota per section. The job
-- ranks the pool and shows the top N. Existing variants keep their selection:
-- an empty pool means "only the default selection", and no quota for a role
-- means "as many as its default selection has".
ALTER TABLE "CvVariant" ADD COLUMN     "poolBulletIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
ADD COLUMN     "bulletQuotas" JSONB NOT NULL DEFAULT '{}',
ADD COLUMN     "skillQuota" INTEGER NOT NULL DEFAULT 14;
