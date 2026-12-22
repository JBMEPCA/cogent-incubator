-- Press log and middle-ground press pieces (docs/pr-pipeline-spec.md). Additive only.

-- CreateEnum
CREATE TYPE "PressStage" AS ENUM ('received', 'parsed', 'triaged', 'rejected', 'pitch_lead', 'queued', 'published');

-- CreateEnum
CREATE TYPE "PressReason" AS ENUM ('off_topic', 'too_salesy', 'not_a_release', 'no_news', 'duplicate', 'already_covered', 'too_thin', 'unreadable', 'no_usable_image', 'not_uk', 'embargo_problem', 'stale', 'internal', 'gmail_filter', 'other');

-- AlterTable
ALTER TABLE "Article" ADD COLUMN     "standfirst" TEXT,
ADD COLUMN     "whyItMatters" TEXT,
ADD COLUMN     "prLabel" TEXT,
ADD COLUMN     "senderBody" TEXT,
ADD COLUMN     "middleGround" BOOLEAN NOT NULL DEFAULT false;

-- CreateTable
CREATE TABLE "PressEmail" (
    "id" TEXT NOT NULL,
    "siteId" TEXT NOT NULL,
    "originalSiteId" TEXT NOT NULL,
    "mailbox" TEXT NOT NULL,
    "gmailMessageId" TEXT NOT NULL,
    "threadId" TEXT,
    "receivedAt" TIMESTAMP(3) NOT NULL,
    "loggedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "fromName" TEXT,
    "fromEmail" TEXT,
    "senderDomain" TEXT,
    "agencyDomain" TEXT,
    "company" TEXT,
    "subject" TEXT NOT NULL,
    "attachmentCount" INTEGER NOT NULL DEFAULT 0,
    "imageCount" INTEGER NOT NULL DEFAULT 0,
    "bodyHash" TEXT,
    "dupGroupId" TEXT,
    "stage" "PressStage" NOT NULL DEFAULT 'received',
    "reasonCode" "PressReason",
    "reasonDetail" TEXT,
    "holdCode" TEXT,
    "lane" TEXT,
    "label" TEXT,
    "scores" JSONB,
    "embargoUntil" TIMESTAMP(3),
    "embargoClear" BOOLEAN,
    "rescued" BOOLEAN NOT NULL DEFAULT false,
    "feedItemId" TEXT,
    "articleId" TEXT,
    "wpPostId" INTEGER,
    "liveUrl" TEXT,
    "publishedAt" TIMESTAMP(3),
    "pageViews" INTEGER,
    "pageViewsAt" TIMESTAMP(3),
    "costUsd" DOUBLE PRECISION,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PressEmail_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PressEvent" (
    "id" TEXT NOT NULL,
    "emailId" TEXT NOT NULL,
    "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "kind" TEXT NOT NULL,
    "fromStage" TEXT,
    "toStage" TEXT,
    "actor" TEXT NOT NULL,
    "note" TEXT,
    "data" JSONB,

    CONSTRAINT "PressEvent_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "PressEmail_gmailMessageId_key" ON "PressEmail"("gmailMessageId");
CREATE UNIQUE INDEX "PressEmail_feedItemId_key" ON "PressEmail"("feedItemId");
CREATE INDEX "PressEmail_siteId_stage_receivedAt_idx" ON "PressEmail"("siteId", "stage", "receivedAt");
CREATE INDEX "PressEmail_receivedAt_idx" ON "PressEmail"("receivedAt");
CREATE INDEX "PressEmail_reasonCode_idx" ON "PressEmail"("reasonCode");
CREATE INDEX "PressEmail_senderDomain_idx" ON "PressEmail"("senderDomain");
CREATE INDEX "PressEmail_dupGroupId_idx" ON "PressEmail"("dupGroupId");
CREATE INDEX "PressEvent_emailId_at_idx" ON "PressEvent"("emailId", "at");
CREATE INDEX "PressEvent_kind_at_idx" ON "PressEvent"("kind", "at");

-- AddForeignKey
ALTER TABLE "PressEvent" ADD CONSTRAINT "PressEvent_emailId_fkey" FOREIGN KEY ("emailId") REFERENCES "PressEmail"("id") ON DELETE CASCADE ON UPDATE CASCADE;
