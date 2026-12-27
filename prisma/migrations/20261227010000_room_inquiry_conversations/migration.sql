-- Allow multiple tenants to open independent pre-booking inquiry conversations per room
ALTER TABLE "conversations" ADD COLUMN "inquiry_tenant_id" UUID;

DROP INDEX IF EXISTS "uq_conversations_related_context";
CREATE UNIQUE INDEX "uq_conversations_related_context"
  ON "conversations" ("related_type", "related_id")
  WHERE "related_type" <> 'ROOM_INQUIRY';

CREATE UNIQUE INDEX "uq_conversations_room_inquiry"
  ON "conversations" ("related_id", "inquiry_tenant_id")
  WHERE "related_type" = 'ROOM_INQUIRY';
