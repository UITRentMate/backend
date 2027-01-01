-- Widen id_card_number to store AES-256-GCM ciphertext (v1:<iv>:<tag>:<ct>)
ALTER TABLE "users" ALTER COLUMN "id_card_number" TYPE TEXT;

-- Keyed HMAC-SHA256 blind index for deduplication without storing plaintext
ALTER TABLE "users" ADD COLUMN "id_card_number_hash" VARCHAR(64);

-- Enforce unique CCCD/CMND when present
CREATE UNIQUE INDEX "uq_users_id_card_number_hash"
ON "users" ("id_card_number_hash")
WHERE "id_card_number_hash" IS NOT NULL;
