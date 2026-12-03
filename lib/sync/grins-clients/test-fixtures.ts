// Synthetic fixtures for the GrinS client sync tests (fictional people, example.invalid addresses).
import type { RunFilesSnapshot } from '../ftps-client'
import type { GrinsClientRow } from './source'
import { sha256Hex } from './source'

/** Letters only: digits in a name are a review rule of their own. */
export const nameFor = (code: string): string => `Klients ${code.replace(/\d/gu, d => 'abcdefghij'[Number(d)])}`

export function row(code: string, over: Partial<GrinsClientRow> = {}): GrinsClientRow {
  return {
    code, npp: '1', name: nameFor(code), phone: '', email: `k${code}@example.invalid`, blocked: 'false',
    created: '2026-01-01', modified: '2026-01-01', ...over,
  }
}

const esc = (s: string) => s.replace(/&/gu, '&amp;').replace(/</gu, '&lt;').replace(/>/gu, '&gt;')

export function clientsXml(rows: readonly GrinsClientRow[]): string {
  const fields = ['code', 'npp', 'name', 'phone', 'email', 'blocked', 'created', 'modified'] as const
  const body = rows.map(r => `<client>${fields.map(f => `<${f}>${esc(r[f])}</${f}>`).join('')}</client>`).join('\n')
  return `<?xml version="1.0" encoding="UTF-8"?>\n<clients>\n${body}\n</clients>\n`
}

export function runId(at: Date, pid = 4242): string {
  const p = (n: number, w = 2) => String(n).padStart(w, '0')
  return `${at.getUTCFullYear()}${p(at.getUTCMonth() + 1)}${p(at.getUTCDate())}T${p(at.getUTCHours())}${p(at.getUTCMinutes())}`
    + `${p(at.getUTCSeconds())}${p(at.getUTCMilliseconds() * 1000, 6)}Z-${pid}`
}

export function snapshot(rows: readonly GrinsClientRow[], generatedAt: Date, over: Record<string, unknown> = {}): RunFilesSnapshot {
  const id = runId(generatedAt)
  const xml = clientsXml(rows)
  const manifest = {
    schemaVersion: 1, kind: 'grins-clients', runId: id, xmlFileName: `export-${id}.xml`, xmlSha256: sha256Hex(xml),
    xmlSizeBytes: Buffer.byteLength(xml, 'utf8'), clientCount: rows.length, generatedAt: generatedAt.toISOString(), ...over,
  }
  return {
    selection: { runId: id, xmlName: `export-${id}.xml`, manifestName: `export-${id}.manifest.json`, xmlPath: `/c/export-${id}.xml`, manifestPath: `/c/export-${id}.manifest.json` },
    xml: { content: xml },
    manifest: { content: JSON.stringify(manifest) },
    attempts: 1,
  }
}

/** DDL of the tables the sync reads or writes, as `prisma migrate diff` renders prisma/schema.prisma. */
export const SCHEMA_SQL = `
CREATE TABLE "User" (
  "id" TEXT NOT NULL, "email" TEXT NOT NULL, "passwordHash" TEXT NOT NULL, "name" TEXT,
  "platformRole" TEXT NOT NULL DEFAULT 'customer', "companyId" TEXT, "companyName" TEXT, "teamRole" TEXT,
  "superAdmin" BOOLEAN NOT NULL DEFAULT false, "approvalRequired" BOOLEAN NOT NULL DEFAULT false,
  "auditLoggingEnabled" BOOLEAN NOT NULL DEFAULT false, "phone" TEXT, "cardNumber" TEXT, "pkLast3" VARCHAR(3),
  "cardRecoveryEmailHash" TEXT, "cardRecoveryPhoneHash" TEXT, "avatarUrl" TEXT, "checkoutProfile" JSONB,
  "customerType" TEXT DEFAULT 'individual', "registrationNumber" TEXT, "vatNumber" TEXT, "legalAddress" TEXT,
  "bonusPoints" INTEGER NOT NULL DEFAULT 0, "mustChangePassword" BOOLEAN NOT NULL DEFAULT false,
  "privacyNoticeVersion" TEXT, "privacyAcknowledgedAt" TIMESTAMP(3), "marketingConsent" BOOLEAN NOT NULL DEFAULT false,
  "marketingConsentAt" TIMESTAMP(3), "notificationChannel" TEXT NOT NULL DEFAULT 'app',
  "notificationsSubscribed" BOOLEAN NOT NULL DEFAULT false, "mfaSecret" TEXT, "mfaEnabled" BOOLEAN NOT NULL DEFAULT false,
  "mfaBackupCodes" TEXT[] DEFAULT ARRAY[]::TEXT[], "mfaEnrolledAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "User_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "User_email_key" ON "User"("email");
CREATE UNIQUE INDEX "User_cardNumber_key" ON "User"("cardNumber");
CREATE TABLE "Session" (
  "id" TEXT NOT NULL, "userId" TEXT NOT NULL, "tokenHash" TEXT NOT NULL, "expiresAt" TIMESTAMP(3) NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, "mfaVerified" BOOLEAN NOT NULL DEFAULT false,
  CONSTRAINT "Session_pkey" PRIMARY KEY ("id")
);
CREATE TABLE "InvitationToken" (
  "id" TEXT NOT NULL, "tokenHash" TEXT NOT NULL, "userId" TEXT NOT NULL, "email" TEXT NOT NULL, "cardNumber" TEXT NOT NULL,
  "language" TEXT NOT NULL DEFAULT 'lv', "status" TEXT NOT NULL DEFAULT 'sent', "expiresAt" TIMESTAMP(3) NOT NULL,
  "acceptedAt" TIMESTAMP(3), "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "InvitationToken_pkey" PRIMARY KEY ("id")
);
CREATE TABLE "Company" (
  "id" TEXT NOT NULL, "companyName" TEXT NOT NULL, "cardNumber" TEXT, "taxId" TEXT, "registrationNumber" TEXT,
  "address" TEXT, "city" TEXT, "country" TEXT, "contactPhone" TEXT, "contactEmail" TEXT, "accountManagerId" TEXT,
  "paymentTermDays" INTEGER NOT NULL DEFAULT 0, "creditLimit" DECIMAL(12,2), "usedCredit" DECIMAL(12,2) NOT NULL DEFAULT 0,
  "approvalWorkflowEnabled" BOOLEAN NOT NULL DEFAULT false, "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL, CONSTRAINT "Company_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "Company_cardNumber_key" ON "Company"("cardNumber");
CREATE TABLE "KeyValueSetting" (
  "key" TEXT NOT NULL, "value" JSONB NOT NULL, "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "KeyValueSetting_pkey" PRIMARY KEY ("key")
);
`
