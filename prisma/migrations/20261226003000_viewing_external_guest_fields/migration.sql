-- AlterTable: allow nullable tenant_id for external walk-in appointments and track source/guest_name
ALTER TABLE "viewing_appointments"
  ALTER COLUMN "tenant_id" DROP NOT NULL,
  ADD COLUMN "source" VARCHAR(20) NOT NULL DEFAULT 'INTERNAL',
  ADD COLUMN "guest_name" VARCHAR(120);

-- CreateIndex
CREATE INDEX "viewing_appointments_room_id_status_idx" ON "viewing_appointments"("room_id", "status");
