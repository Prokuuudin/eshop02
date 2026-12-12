-- Stage 5a, additive. Keeps legacy drafts and audit intact.
BEGIN;

-- CreateEnum
CREATE TYPE "MailSendKind" AS ENUM ('campaign', 'test');

-- CreateEnum
CREATE TYPE "MailSendStatus" AS ENUM ('running', 'finished', 'interrupted');

-- CreateEnum
CREATE TYPE "MailDeliveryChannel" AS ENUM ('email', 'app');

-- CreateEnum
CREATE TYPE "MailDeliveryStatus" AS ENUM ('pending', 'started', 'skipped', 'not_started', 'smtp_accepted', 'smtp_unknown', 'failed_confirmed', 'app_created');

-- CreateEnum
CREATE TYPE "MailSendAssetPurpose" AS ENUM ('letter_image', 'card_image', 'attachment');

-- CreateTable
CREATE TABLE "MailSend" (
    "id" TEXT NOT NULL,
    "kind" "MailSendKind" NOT NULL,
    "status" "MailSendStatus" NOT NULL DEFAULT 'running',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finishedAt" TIMESTAMP(3),
    "actorId" TEXT NOT NULL,
    "actorName" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "subject" TEXT NOT NULL,
    "scenario" TEXT NOT NULL,
    "access" TEXT NOT NULL,
    "channels" "MailDeliveryChannel"[],
    "snapshotVersion" INTEGER NOT NULL,
    "snapshot" JSONB NOT NULL,
    "totals" JSONB,
    "draftId" TEXT,
    "draftRevision" INTEGER,
    "sourceTemplateId" TEXT,
    "idempotencyKey" TEXT NOT NULL,
    "requestHash" TEXT NOT NULL,
    "ownerToken" UUID,
    "generation" INTEGER NOT NULL DEFAULT 1,
    "heartbeatAt" TIMESTAMP(3),

    CONSTRAINT "MailSend_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MailDelivery" (
    "id" TEXT NOT NULL,
    "sendId" TEXT NOT NULL,
    "channel" "MailDeliveryChannel" NOT NULL,
    "targetKey" UUID NOT NULL,
    "accountId" TEXT,
    "subscriberId" TEXT,
    "emailMask" TEXT,
    "status" "MailDeliveryStatus" NOT NULL DEFAULT 'pending',
    "reason" TEXT,
    "startedAt" TIMESTAMP(3),
    "finishedAt" TIMESTAMP(3),
    "anonymizedAt" TIMESTAMP(3),
    "notificationId" TEXT,

    CONSTRAINT "MailDelivery_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MailDeliveryAttempt" (
    "id" TEXT NOT NULL,
    "deliveryId" TEXT NOT NULL,
    "number" INTEGER NOT NULL,
    "correlationId" UUID NOT NULL,
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finishedAt" TIMESTAMP(3),
    "outcome" "MailDeliveryStatus",
    "errorCode" TEXT,

    CONSTRAINT "MailDeliveryAttempt_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MailSendAsset" (
    "sendId" TEXT NOT NULL,
    "assetName" TEXT NOT NULL,
    "purpose" "MailSendAssetPurpose" NOT NULL,
    "fileName" TEXT NOT NULL,
    "mimeType" TEXT NOT NULL,
    "size" INTEGER NOT NULL,
    "sha256" TEXT NOT NULL,

    CONSTRAINT "MailSendAsset_pkey" PRIMARY KEY ("sendId","assetName","purpose")
);

-- CreateIndex
CREATE INDEX "MailSend_kind_access_createdAt_id_idx" ON "MailSend"("kind", "access", "createdAt", "id");

-- CreateIndex
CREATE INDEX "MailSend_kind_status_createdAt_id_idx" ON "MailSend"("kind", "status", "createdAt", "id");

-- CreateIndex
CREATE UNIQUE INDEX "MailSend_actorId_kind_idempotencyKey_key" ON "MailSend"("actorId", "kind", "idempotencyKey");

-- CreateIndex
CREATE UNIQUE INDEX "MailSend_draftId_draftRevision_key" ON "MailSend"("draftId", "draftRevision");

-- CreateIndex
CREATE UNIQUE INDEX "MailDelivery_notificationId_key" ON "MailDelivery"("notificationId");

-- CreateIndex
CREATE INDEX "MailDelivery_sendId_channel_status_id_idx" ON "MailDelivery"("sendId", "channel", "status", "id");

-- CreateIndex
CREATE INDEX "MailDelivery_accountId_idx" ON "MailDelivery"("accountId");

-- CreateIndex
CREATE INDEX "MailDelivery_subscriberId_idx" ON "MailDelivery"("subscriberId");

-- CreateIndex
CREATE UNIQUE INDEX "MailDelivery_sendId_channel_targetKey_key" ON "MailDelivery"("sendId", "channel", "targetKey");

-- CreateIndex
CREATE UNIQUE INDEX "MailDeliveryAttempt_correlationId_key" ON "MailDeliveryAttempt"("correlationId");

-- CreateIndex
CREATE INDEX "MailDeliveryAttempt_deliveryId_startedAt_idx" ON "MailDeliveryAttempt"("deliveryId", "startedAt");

-- CreateIndex
CREATE UNIQUE INDEX "MailDeliveryAttempt_deliveryId_number_key" ON "MailDeliveryAttempt"("deliveryId", "number");

-- CreateIndex
CREATE INDEX "MailSendAsset_assetName_idx" ON "MailSendAsset"("assetName");

-- AddForeignKey
ALTER TABLE "MailDelivery" ADD CONSTRAINT "MailDelivery_sendId_fkey" FOREIGN KEY ("sendId") REFERENCES "MailSend"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MailDeliveryAttempt" ADD CONSTRAINT "MailDeliveryAttempt_deliveryId_fkey" FOREIGN KEY ("deliveryId") REFERENCES "MailDelivery"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MailSendAsset" ADD CONSTRAINT "MailSendAsset_sendId_fkey" FOREIGN KEY ("sendId") REFERENCES "MailSend"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MailSendAsset" ADD CONSTRAINT "MailSendAsset_assetName_fkey" FOREIGN KEY ("assetName") REFERENCES "MediaAsset"("name") ON DELETE RESTRICT ON UPDATE RESTRICT;

ALTER TABLE "MailSend" ADD CONSTRAINT "MailSend_claim_fields_check" CHECK (
    (("draftId" IS NULL AND "draftRevision" IS NULL)
        OR ("draftId" IS NOT NULL AND "draftRevision" IS NOT NULL AND "draftRevision" >= 1))
    AND "generation" >= 1
    AND "snapshotVersion" >= 1
    AND "idempotencyKey" ~ '^[A-Za-z0-9_-]{8,128}$'
    AND "requestHash" ~ '^[a-f0-9]{64}$'
);

ALTER TABLE "MailDelivery" ADD CONSTRAINT "MailDelivery_recipient_privacy_check" CHECK (
    ("emailMask" IS NULL OR "emailMask" ~ '^[*][*][*]@[a-z0-9][a-z0-9.-]{0,252}$')
    AND ("anonymizedAt" IS NULL OR ("accountId" IS NULL AND "subscriberId" IS NULL
        AND "emailMask" IS NULL AND "notificationId" IS NULL))
    AND ("reason" IS NULL OR "reason" ~ '^[a-z][a-z0-9_]{0,63}$')
);

ALTER TABLE "MailDeliveryAttempt" ADD CONSTRAINT "MailDeliveryAttempt_result_check" CHECK (
    "number" >= 1
    AND (("outcome" IS NULL AND "finishedAt" IS NULL)
        OR ("outcome" IN ('smtp_accepted', 'smtp_unknown', 'failed_confirmed', 'app_created')
            AND "outcome" IS NOT NULL AND "finishedAt" IS NOT NULL))
    AND ("errorCode" IS NULL OR "errorCode" ~ '^[a-z][a-z0-9_]{0,63}$')
);

-- State, counters and execution ownership may change; the original claim and snapshot may not.
CREATE FUNCTION mail_send_keep_snapshot() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF ROW(NEW."id", NEW."kind", NEW."createdAt", NEW."actorId", NEW."actorName", NEW."name",
           NEW."subject", NEW."scenario", NEW."access", NEW."channels", NEW."snapshotVersion",
           NEW."snapshot", NEW."draftId", NEW."draftRevision", NEW."sourceTemplateId",
           NEW."idempotencyKey", NEW."requestHash")
       IS DISTINCT FROM
       ROW(OLD."id", OLD."kind", OLD."createdAt", OLD."actorId", OLD."actorName", OLD."name",
           OLD."subject", OLD."scenario", OLD."access", OLD."channels", OLD."snapshotVersion",
           OLD."snapshot", OLD."draftId", OLD."draftRevision", OLD."sourceTemplateId",
           OLD."idempotencyKey", OLD."requestHash") THEN
        RAISE EXCEPTION 'MailSend snapshot and claim are immutable' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
END;
$$;

CREATE TRIGGER "MailSend_keep_snapshot"
BEFORE UPDATE ON "MailSend"
FOR EACH ROW EXECUTE FUNCTION mail_send_keep_snapshot();

COMMIT;
