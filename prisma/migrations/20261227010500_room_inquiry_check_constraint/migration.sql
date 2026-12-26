-- Defense-in-depth: ensure inquiry_tenant_id is populated iff related_type = 'ROOM_INQUIRY'
ALTER TABLE "conversations"
  ADD CONSTRAINT "chk_conversations_room_inquiry_tenant"
  CHECK (
    ("related_type" = 'ROOM_INQUIRY' AND "inquiry_tenant_id" IS NOT NULL)
    OR ("related_type" <> 'ROOM_INQUIRY' AND "inquiry_tenant_id" IS NULL)
  );
