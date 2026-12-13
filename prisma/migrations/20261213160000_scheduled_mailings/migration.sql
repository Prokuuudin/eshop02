BEGIN;

-- CreateEnum
CREATE TYPE "ScheduledTaskType" AS ENUM ('mailing.send');

-- CreateEnum
CREATE TYPE "ScheduledTaskStatus" AS ENUM ('scheduled', 'running', 'cancelled', 'missed', 'needs_attention', 'finished');

-- AlterTable
ALTER TABLE "KeyValueSetting" ADD COLUMN     "subscriptionInstanceId" UUID;

-- CreateTable
CREATE TABLE "ScheduledTask" (
    "id" UUID NOT NULL,
    "type" "ScheduledTaskType" NOT NULL,
    "status" "ScheduledTaskStatus" NOT NULL DEFAULT 'scheduled',
    "dueAt" TIMESTAMPTZ(3) NOT NULL,
    "nextAttemptAt" TIMESTAMPTZ(3) NOT NULL,
    "generation" INTEGER NOT NULL DEFAULT 0,
    "ownerToken" UUID,
    "claimedAt" TIMESTAMPTZ(3),
    "finishedAt" TIMESTAMPTZ(3),
    "resultCode" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ScheduledTask_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ScheduledMailing" (
    "taskId" UUID NOT NULL,
    "revision" INTEGER NOT NULL DEFAULT 1,
    "snapshotVersion" INTEGER NOT NULL DEFAULT 1,
    "name" TEXT NOT NULL,
    "scenario" TEXT NOT NULL,
    "access" TEXT NOT NULL,
    "channels" "MailDeliveryChannel"[],
    "content" JSONB,
    "audience" JSONB,
    "localTime" TEXT NOT NULL,
    "timeZone" TEXT NOT NULL DEFAULT 'Europe/Riga',
    "utcOffsetMinutes" INTEGER NOT NULL,
    "draftId" TEXT NOT NULL,
    "draftRevision" INTEGER NOT NULL,
    "createdById" TEXT NOT NULL,
    "confirmedById" TEXT NOT NULL,
    "confirmedAt" TIMESTAMPTZ(3) NOT NULL,
    "creationHash" TEXT NOT NULL,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,
    "mailSendId" TEXT,

    CONSTRAINT "ScheduledMailing_pkey" PRIMARY KEY ("taskId")
);

-- CreateTable
CREATE TABLE "ScheduledMailingAsset" (
    "taskId" UUID NOT NULL,
    "assetName" TEXT NOT NULL,
    "mimeType" TEXT NOT NULL,
    "size" INTEGER NOT NULL,
    "sha256" TEXT NOT NULL,

    CONSTRAINT "ScheduledMailingAsset_pkey" PRIMARY KEY ("taskId","assetName")
);

-- CreateTable
CREATE TABLE "ScheduledMailingImage" (
    "taskId" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "mimeType" TEXT NOT NULL,
    "size" INTEGER NOT NULL,
    "sha256" TEXT NOT NULL,
    "data" BYTEA NOT NULL,

    CONSTRAINT "ScheduledMailingImage_pkey" PRIMARY KEY ("taskId","name")
);

-- CreateIndex
CREATE INDEX "ScheduledTask_type_status_nextAttemptAt_dueAt_id_idx" ON "ScheduledTask"("type", "status", "nextAttemptAt", "dueAt", "id");

-- CreateIndex
CREATE UNIQUE INDEX "ScheduledMailing_mailSendId_key" ON "ScheduledMailing"("mailSendId");

-- CreateIndex
CREATE INDEX "ScheduledMailing_access_taskId_idx" ON "ScheduledMailing"("access", "taskId");

-- CreateIndex
CREATE UNIQUE INDEX "ScheduledMailing_draftId_draftRevision_key" ON "ScheduledMailing"("draftId", "draftRevision");

-- CreateIndex
CREATE INDEX "ScheduledMailingAsset_assetName_idx" ON "ScheduledMailingAsset"("assetName");

-- CreateIndex
CREATE UNIQUE INDEX "KeyValueSetting_subscriptionInstanceId_key" ON "KeyValueSetting"("subscriptionInstanceId");

-- AddForeignKey
ALTER TABLE "ScheduledMailing" ADD CONSTRAINT "ScheduledMailing_taskId_fkey" FOREIGN KEY ("taskId") REFERENCES "ScheduledTask"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ScheduledMailing" ADD CONSTRAINT "ScheduledMailing_mailSendId_fkey" FOREIGN KEY ("mailSendId") REFERENCES "MailSend"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ScheduledMailingAsset" ADD CONSTRAINT "ScheduledMailingAsset_taskId_fkey" FOREIGN KEY ("taskId") REFERENCES "ScheduledMailing"("taskId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ScheduledMailingAsset" ADD CONSTRAINT "ScheduledMailingAsset_assetName_fkey" FOREIGN KEY ("assetName") REFERENCES "MediaAsset"("name") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "ScheduledMailingImage" ADD CONSTRAINT "ScheduledMailingImage_taskId_fkey" FOREIGN KEY ("taskId") REFERENCES "ScheduledMailing"("taskId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Existing consent evidence and email-derived keys stay intact. The trigger also
-- covers inserts and reconfirmation made by the previous application release.
UPDATE "KeyValueSetting"
SET "subscriptionInstanceId" = gen_random_uuid()
WHERE key LIKE 'newsletter:subscriber:%' AND "subscriptionInstanceId" IS NULL;

CREATE FUNCTION scheduled_mail_subscriber_identity() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.key LIKE 'newsletter:subscriber:%' THEN
    IF TG_OP = 'INSERT' THEN
      NEW."subscriptionInstanceId" := gen_random_uuid();
    ELSIF NEW.key IS DISTINCT FROM OLD.key OR NEW.value IS DISTINCT FROM OLD.value THEN
      NEW."subscriptionInstanceId" := gen_random_uuid();
    ELSE
      NEW."subscriptionInstanceId" := OLD."subscriptionInstanceId";
    END IF;
  ELSE
    NEW."subscriptionInstanceId" := NULL;
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER scheduled_mail_subscriber_identity
BEFORE INSERT OR UPDATE OF key, value, "subscriptionInstanceId" ON "KeyValueSetting"
FOR EACH ROW EXECUTE FUNCTION scheduled_mail_subscriber_identity();

-- Older code allows metadata edits and deletion of unfamiliar draft statuses.
CREATE FUNCTION protect_scheduled_mail_draft() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'scheduled mail draft is reserved' USING ERRCODE = '23514';
  END IF;
  IF NEW.status NOT IN ('draft', 'sending') THEN
    RAISE EXCEPTION 'scheduled mail draft is reserved' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER protect_scheduled_mail_draft
BEFORE UPDATE OR DELETE ON "MailDraft"
FOR EACH ROW WHEN (OLD.status = 'scheduled')
EXECUTE FUNCTION protect_scheduled_mail_draft();

CREATE FUNCTION protect_scheduled_mail_asset() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM "ScheduledMailingAsset" WHERE "assetName" = OLD.name) THEN
    RAISE EXCEPTION 'mail asset is reserved by a schedule' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER protect_scheduled_mail_asset
BEFORE UPDATE OF data, size, "mimeType" ON "MediaAsset"
FOR EACH ROW EXECUTE FUNCTION protect_scheduled_mail_asset();

COMMIT;
