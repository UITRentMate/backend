-- Step A: Idempotent dedupe of duplicate PENDING viewing appointments for the same tenant and room.
-- Keeps the newest row (ORDER BY created_at DESC, id DESC) and cancels older duplicates.
WITH ranked_pending AS (
  SELECT
    "id",
    ROW_NUMBER() OVER (
      PARTITION BY "tenant_id", "room_id"
      ORDER BY "created_at" DESC, "id" DESC
    ) AS rn
  FROM "viewing_appointments"
  WHERE "status" = 'PENDING'
    AND "tenant_id" IS NOT NULL
)
UPDATE "viewing_appointments" AS va
SET
  "status" = 'CANCELLED',
  "cancellation_reason" = COALESCE(va."cancellation_reason", 'Tự động hủy do trùng lịch xem phòng đang chờ')
FROM ranked_pending rp
WHERE va."id" = rp."id"
  AND rp.rn > 1;

-- Step B: Partial unique index enforcing at most one PENDING viewing appointment per tenant and room.
-- Note: Managed in migration SQL only (not declared as @@unique in Prisma 6 schema).
CREATE UNIQUE INDEX IF NOT EXISTS "uq_viewing_appointments_pending_tenant_room"
  ON "viewing_appointments" ("tenant_id", "room_id")
  WHERE "status" = 'PENDING' AND "tenant_id" IS NOT NULL;

-- Step C: Hot composite indexes matching prisma/schema.prisma map names.
CREATE INDEX IF NOT EXISTS "idx_contract_residents_user_left"
  ON "contract_residents" ("user_id", "left_at");

CREATE INDEX IF NOT EXISTS "idx_contracts_tenant_status"
  ON "contracts" ("tenant_id", "status");

CREATE INDEX IF NOT EXISTS "idx_contracts_room_status"
  ON "contracts" ("room_id", "status");

CREATE INDEX IF NOT EXISTS "idx_rooms_prop_occ_vis_arch"
  ON "rooms" ("property_id", "occupancy_status", "visibility_status", "is_archived");

CREATE INDEX IF NOT EXISTS "idx_properties_landlord_status"
  ON "properties" ("landlord_id", "status");

CREATE INDEX IF NOT EXISTS "idx_viewing_appts_tenant_status"
  ON "viewing_appointments" ("tenant_id", "status");

CREATE INDEX IF NOT EXISTS "idx_deposit_receipts_contract_status"
  ON "deposit_receipts" ("contract_id", "status");

CREATE INDEX IF NOT EXISTS "idx_inv_pay_proofs_inv_status"
  ON "invoice_payment_proofs" ("invoice_id", "status");

CREATE INDEX IF NOT EXISTS "idx_renewal_requests_contract_status"
  ON "renewal_requests" ("contract_id", "status");

CREATE INDEX IF NOT EXISTS "idx_termination_notices_contract_status"
  ON "termination_notices" ("contract_id", "status");

CREATE INDEX IF NOT EXISTS "idx_repair_tickets_room_status_bearer"
  ON "repair_tickets" ("room_id", "status", "cost_bearer");

CREATE INDEX IF NOT EXISTS "idx_invoices_adjusts_invoice_id"
  ON "invoices" ("adjusts_invoice_id");

CREATE INDEX IF NOT EXISTS "idx_rm_conn_sender_status"
  ON "roommate_connections" ("sender_profile_id", "status");

CREATE INDEX IF NOT EXISTS "idx_rm_conn_receiver_status"
  ON "roommate_connections" ("receiver_profile_id", "status");

CREATE INDEX IF NOT EXISTS "idx_landlord_apps_user_status"
  ON "landlord_applications" ("user_id", "status");
