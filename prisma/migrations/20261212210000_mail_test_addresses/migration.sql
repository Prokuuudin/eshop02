-- Stage 5c, additive: the allowlist of test letter addresses. Test sends use the stage 5a
-- journal (MailSend.kind = 'test'), which needs no change.
BEGIN;

-- CreateTable
CREATE TABLE "MailTestAddress" (
    "id" TEXT NOT NULL,
    "operatorId" TEXT NOT NULL,
    "normalizedAddress" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdById" TEXT NOT NULL,
    "disabledAt" TIMESTAMP(3),
    "disabledById" TEXT,

    CONSTRAINT "MailTestAddress_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "MailTestAddress_operatorId_normalizedAddress_key" ON "MailTestAddress"("operatorId", "normalizedAddress");

-- CreateIndex
CREATE INDEX "MailTestAddress_operatorId_disabledAt_idx" ON "MailTestAddress"("operatorId", "disabledAt");

COMMIT;
