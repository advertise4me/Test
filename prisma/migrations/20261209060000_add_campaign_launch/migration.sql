-- CreateTable
CREATE TABLE "CampaignLaunch" (
    "id" TEXT NOT NULL,
    "launchId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "createdIds" JSONB NOT NULL,
    "failedStep" TEXT,
    "errorMessage" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CampaignLaunch_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "CampaignLaunch_launchId_key" ON "CampaignLaunch"("launchId");

-- CreateIndex
CREATE INDEX "CampaignLaunch_userId_createdAt_idx" ON "CampaignLaunch"("userId", "createdAt");

-- AddForeignKey
ALTER TABLE "CampaignLaunch" ADD CONSTRAINT "CampaignLaunch_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
