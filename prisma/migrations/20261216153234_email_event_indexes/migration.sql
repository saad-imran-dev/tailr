-- CreateIndex
CREATE INDEX "EmailEvent_applicationId_idx" ON "EmailEvent"("applicationId");

-- CreateIndex
CREATE INDEX "EmailEvent_receivedAt_idx" ON "EmailEvent"("receivedAt" DESC);

-- CreateIndex
CREATE INDEX "EmailEvent_resolution_effect_idx" ON "EmailEvent"("resolution", "effect");
