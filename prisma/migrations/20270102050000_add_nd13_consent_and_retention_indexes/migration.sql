-- Add NĐ 13/2023 consent metadata columns to users
ALTER TABLE "users"
ADD COLUMN IF NOT EXISTS "terms_accepted_at" TIMESTAMPTZ(6),
ADD COLUMN IF NOT EXISTS "privacy_consent_version" VARCHAR(32);

-- Add KYC consent metadata and document deletion tracking columns to landlord_applications
ALTER TABLE "landlord_applications"
ADD COLUMN IF NOT EXISTS "kyc_consent_at" TIMESTAMPTZ(6),
ADD COLUMN IF NOT EXISTS "kyc_consent_version" VARCHAR(32),
ADD COLUMN IF NOT EXISTS "documents_deleted_at" TIMESTAMPTZ(6);

-- Retention lifecycle lookup indexes
CREATE INDEX IF NOT EXISTS "landlord_applications_status_documents_deleted_at_reviewed_at_idx"
  ON "landlord_applications"("status", "documents_deleted_at", "reviewed_at");

CREATE INDEX IF NOT EXISTS "refresh_sessions_expires_at_idx"
  ON "refresh_sessions"("expires_at");

CREATE INDEX IF NOT EXISTS "refresh_sessions_revoked_at_idx"
  ON "refresh_sessions"("revoked_at");

CREATE INDEX IF NOT EXISTS "password_reset_tokens_expires_at_idx"
  ON "password_reset_tokens"("expires_at");

CREATE INDEX IF NOT EXISTS "password_reset_tokens_used_at_idx"
  ON "password_reset_tokens"("used_at");

CREATE INDEX IF NOT EXISTS "ai_messages_created_at_idx"
  ON "ai_messages"("created_at");
