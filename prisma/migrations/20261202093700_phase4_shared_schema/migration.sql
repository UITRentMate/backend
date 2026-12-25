-- AlterTable
ALTER TABLE "complaints" ADD COLUMN     "contract_id" UUID,
ADD COLUMN     "description" TEXT,
ADD COLUMN     "evidence_note" TEXT,
ADD COLUMN     "evidence_request_message" TEXT,
ADD COLUMN     "extra_evidence_url" TEXT,
ADD COLUMN     "subject" VARCHAR(150) NOT NULL DEFAULT 'Khiếu nại',
ADD COLUMN     "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
ALTER COLUMN "evidence_url" DROP NOT NULL;

-- AlterTable
ALTER TABLE "contracts" ADD COLUMN     "expiry_notified_at" TIMESTAMPTZ(6);

-- AlterTable
ALTER TABLE "invoice_payment_proofs" ADD COLUMN     "confirmed_amount" DECIMAL(14,2),
ADD COLUMN     "submitted_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP;

-- AlterTable
ALTER TABLE "invoices" ADD COLUMN     "cancelled_reason" TEXT,
ADD COLUMN     "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
ADD COLUMN     "is_water_estimated" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "late_fee" DECIMAL(14,2) NOT NULL DEFAULT 0,
ADD COLUMN     "paid_amount" DECIMAL(14,2) NOT NULL DEFAULT 0,
ADD COLUMN     "paid_at" TIMESTAMPTZ(6),
ADD COLUMN     "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP;

-- AlterTable
ALTER TABLE "liquidations" ADD COLUMN     "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
ADD COLUMN     "dispute_evidence_url" TEXT,
ADD COLUMN     "dispute_reason" TEXT,
ADD COLUMN     "refund_confirmed_at" TIMESTAMPTZ(6),
ADD COLUMN     "refund_proof_url" TEXT,
ADD COLUMN     "target_room_status" VARCHAR(25) NOT NULL DEFAULT 'VACANT',
ADD COLUMN     "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
ALTER COLUMN "status" SET DATA TYPE VARCHAR(40);

-- AlterTable
ALTER TABLE "meter_readings" ADD COLUMN     "recorded_by_id" UUID;

-- AlterTable
ALTER TABLE "renewal_requests" ADD COLUMN     "note" TEXT,
ADD COLUMN     "responded_at" TIMESTAMPTZ(6),
ADD COLUMN     "responded_by_id" UUID,
ADD COLUMN     "response_note" TEXT;

-- AlterTable
ALTER TABLE "repair_tickets" ADD COLUMN     "billed_invoice_id" UUID;

-- AlterTable
ALTER TABLE "rooms" ADD COLUMN     "admin_lock_reason" TEXT,
ADD COLUMN     "admin_locked" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "admin_locked_at" TIMESTAMPTZ(6);

-- AlterTable
ALTER TABLE "termination_notices" ADD COLUMN     "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
ADD COLUMN     "is_short_notice" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "users" ADD COLUMN     "has_bad_debt" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "id_card_issued_date" DATE,
ADD COLUMN     "id_card_issued_place" VARCHAR(200),
ADD COLUMN     "id_card_number" VARCHAR(20);

-- CreateIndex
CREATE INDEX "audit_logs_created_at_idx" ON "audit_logs"("created_at" DESC);

-- CreateIndex
CREATE INDEX "audit_logs_entity_type_entity_id_idx" ON "audit_logs"("entity_type", "entity_id");

-- CreateIndex
CREATE INDEX "audit_logs_actor_id_created_at_idx" ON "audit_logs"("actor_id", "created_at" DESC);

-- CreateIndex
CREATE INDEX "complaints_contract_id_status_idx" ON "complaints"("contract_id", "status");

-- CreateIndex
CREATE INDEX "complaints_status_created_at_idx" ON "complaints"("status", "created_at" DESC);

-- CreateIndex
CREATE INDEX "contracts_status_end_date_idx" ON "contracts"("status", "end_date");

-- CreateIndex
CREATE INDEX "invoices_contract_id_status_idx" ON "invoices"("contract_id", "status");

-- CreateIndex
CREATE INDEX "invoices_status_due_at_idx" ON "invoices"("status", "due_at");

-- CreateIndex
CREATE UNIQUE INDEX "meter_readings_invoice_id_meter_type_key" ON "meter_readings"("invoice_id", "meter_type");

-- CreateIndex
CREATE INDEX "repair_tickets_billed_invoice_id_idx" ON "repair_tickets"("billed_invoice_id");

-- AddForeignKey
ALTER TABLE "meter_readings" ADD CONSTRAINT "meter_readings_recorded_by_id_fkey" FOREIGN KEY ("recorded_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "renewal_requests" ADD CONSTRAINT "renewal_requests_responded_by_id_fkey" FOREIGN KEY ("responded_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "repair_tickets" ADD CONSTRAINT "repair_tickets_billed_invoice_id_fkey" FOREIGN KEY ("billed_invoice_id") REFERENCES "invoices"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "complaints" ADD CONSTRAINT "complaints_contract_id_fkey" FOREIGN KEY ("contract_id") REFERENCES "contracts"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- ==========================================
-- PHASE 4 PARTIAL UNIQUE INDEXES (ANTI-RACE-CONDITION AT POSTGRESQL LEVEL)
-- ==========================================

-- At most one active (non-cancelled) monthly invoice per contract and billing month
CREATE UNIQUE INDEX IF NOT EXISTS "uq_invoices_active_monthly_contract"
ON "invoices" ("contract_id", "billing_month")
WHERE "invoice_type" = 'MONTHLY' AND "status" <> 'CANCELLED';

-- At most one PENDING payment proof per invoice at any time
CREATE UNIQUE INDEX IF NOT EXISTS "uq_invoice_payment_proofs_pending"
ON "invoice_payment_proofs" ("invoice_id")
WHERE "status" = 'PENDING';

-- At most one PENDING renewal request per contract at any time
CREATE UNIQUE INDEX IF NOT EXISTS "uq_renewal_requests_pending_contract"
ON "renewal_requests" ("contract_id")
WHERE "status" = 'PENDING';

-- At most one active termination notice per contract at any time
CREATE UNIQUE INDEX IF NOT EXISTS "uq_termination_notices_active_contract"
ON "termination_notices" ("contract_id")
WHERE "status" IN ('PENDING', 'ACKNOWLEDGED');
