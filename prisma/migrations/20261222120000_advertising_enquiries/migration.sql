-- Advertising enquiries (/enquiries): two new tables and two enums. Additive only.

-- CreateEnum
CREATE TYPE "EnquiryStage" AS ENUM ('new', 'contacted', 'in_discussion', 'proposal_sent', 'won', 'lost');

-- CreateEnum
CREATE TYPE "EnquirySource" AS ENUM ('email', 'phone', 'web_form', 'linkedin', 'other');

-- CreateTable
CREATE TABLE "AdvertisingEnquiry" (
    "id" TEXT NOT NULL,
    "siteId" TEXT NOT NULL,
    "company" TEXT,
    "contactName" TEXT,
    "email" TEXT,
    "phone" TEXT,
    "subject" TEXT,
    "summary" TEXT,
    "source" "EnquirySource" NOT NULL DEFAULT 'email',
    "stage" "EnquiryStage" NOT NULL DEFAULT 'new',
    "assignee" TEXT,
    "mailbox" TEXT,
    "gmailThreadId" TEXT,
    "gmailMessageId" TEXT,
    "receivedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "dismissedAt" TIMESTAMP(3),
    "leadId" TEXT,
    "createdBy" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AdvertisingEnquiry_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "EnquiryEvent" (
    "id" TEXT NOT NULL,
    "enquiryId" TEXT NOT NULL,
    "kind" TEXT NOT NULL DEFAULT 'note',
    "author" TEXT,
    "text" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "EnquiryEvent_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "AdvertisingEnquiry_gmailMessageId_key" ON "AdvertisingEnquiry"("gmailMessageId");

-- CreateIndex
CREATE INDEX "AdvertisingEnquiry_stage_idx" ON "AdvertisingEnquiry"("stage");

-- CreateIndex
CREATE INDEX "AdvertisingEnquiry_assignee_idx" ON "AdvertisingEnquiry"("assignee");

-- CreateIndex
CREATE INDEX "AdvertisingEnquiry_siteId_idx" ON "AdvertisingEnquiry"("siteId");

-- CreateIndex
CREATE UNIQUE INDEX "AdvertisingEnquiry_mailbox_gmailThreadId_key" ON "AdvertisingEnquiry"("mailbox", "gmailThreadId");

-- CreateIndex
CREATE INDEX "EnquiryEvent_enquiryId_createdAt_idx" ON "EnquiryEvent"("enquiryId", "createdAt");

-- AddForeignKey
ALTER TABLE "AdvertisingEnquiry" ADD CONSTRAINT "AdvertisingEnquiry_siteId_fkey" FOREIGN KEY ("siteId") REFERENCES "Site"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EnquiryEvent" ADD CONSTRAINT "EnquiryEvent_enquiryId_fkey" FOREIGN KEY ("enquiryId") REFERENCES "AdvertisingEnquiry"("id") ON DELETE CASCADE ON UPDATE CASCADE;

