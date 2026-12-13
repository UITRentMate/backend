-- AlterTable
ALTER TABLE "rental_requests" ADD COLUMN     "roommate_group_id" UUID;

-- AlterTable
ALTER TABLE "roommate_connections" ADD COLUMN     "message" TEXT,
ADD COLUMN     "responded_at" TIMESTAMPTZ(6);

-- AlterTable
ALTER TABLE "roommate_profiles" ADD COLUMN     "bio" TEXT,
ADD COLUMN     "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
ADD COLUMN     "hometown" VARCHAR(150),
ADD COLUMN     "major" VARCHAR(150),
ADD COLUMN     "university" VARCHAR(150),
ADD COLUMN     "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP;

-- CreateTable
CREATE TABLE "roommate_groups" (
    "id" UUID NOT NULL,
    "name" VARCHAR(150) NOT NULL,
    "description" TEXT,
    "group_code" VARCHAR(12) NOT NULL,
    "leader_profile_id" UUID NOT NULL,
    "district_keyword" VARCHAR(180) NOT NULL,
    "budget_per_person" DECIMAL(14,2) NOT NULL,
    "max_members" INTEGER NOT NULL,
    "status" VARCHAR(25) NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "roommate_groups_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "roommate_group_members" (
    "id" UUID NOT NULL,
    "group_id" UUID NOT NULL,
    "profile_id" UUID NOT NULL,
    "role" VARCHAR(20) NOT NULL,
    "joined_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "left_at" TIMESTAMPTZ(6),

    CONSTRAINT "roommate_group_members_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "roommate_group_invitations" (
    "id" UUID NOT NULL,
    "group_id" UUID NOT NULL,
    "invited_profile_id" UUID NOT NULL,
    "invited_by_profile_id" UUID NOT NULL,
    "message" TEXT,
    "status" VARCHAR(20) NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "responded_at" TIMESTAMPTZ(6),

    CONSTRAINT "roommate_group_invitations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "conversations" (
    "id" UUID NOT NULL,
    "category" VARCHAR(25) NOT NULL,
    "related_type" VARCHAR(30) NOT NULL,
    "related_id" UUID NOT NULL,
    "room_id" UUID,
    "roommate_group_id" UUID,
    "title" VARCHAR(200),
    "last_message_preview" VARCHAR(300),
    "last_message_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "conversations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "conversation_participants" (
    "conversation_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "last_read_at" TIMESTAMPTZ(6),
    "deleted_at" TIMESTAMPTZ(6),
    "joined_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "conversation_participants_pkey" PRIMARY KEY ("conversation_id","user_id")
);

-- CreateTable
CREATE TABLE "messages" (
    "id" UUID NOT NULL,
    "conversation_id" UUID NOT NULL,
    "sender_id" UUID NOT NULL,
    "content" TEXT NOT NULL,
    "attachment_url" TEXT,
    "attachment_name" VARCHAR(255),
    "attachment_public_id" VARCHAR(255),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "messages_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "roommate_groups_group_code_key" ON "roommate_groups"("group_code");

-- CreateIndex
CREATE INDEX "roommate_groups_status_idx" ON "roommate_groups"("status");

-- CreateIndex
CREATE INDEX "roommate_group_members_group_id_left_at_idx" ON "roommate_group_members"("group_id", "left_at");

-- CreateIndex
CREATE INDEX "roommate_group_members_profile_id_left_at_idx" ON "roommate_group_members"("profile_id", "left_at");

-- CreateIndex
CREATE INDEX "roommate_group_invitations_invited_profile_id_status_idx" ON "roommate_group_invitations"("invited_profile_id", "status");

-- CreateIndex
CREATE INDEX "roommate_group_invitations_group_id_status_idx" ON "roommate_group_invitations"("group_id", "status");

-- CreateIndex
CREATE INDEX "conversations_room_id_idx" ON "conversations"("room_id");

-- CreateIndex
CREATE INDEX "conversations_roommate_group_id_idx" ON "conversations"("roommate_group_id");

-- CreateIndex
CREATE INDEX "conversations_last_message_at_idx" ON "conversations"("last_message_at" DESC);

-- CreateIndex
CREATE INDEX "conversation_participants_user_id_deleted_at_idx" ON "conversation_participants"("user_id", "deleted_at");

-- CreateIndex
CREATE INDEX "messages_conversation_id_created_at_idx" ON "messages"("conversation_id", "created_at" DESC);

-- CreateIndex
CREATE INDEX "rental_requests_roommate_group_id_idx" ON "rental_requests"("roommate_group_id");

-- CreateIndex
CREATE INDEX "roommate_profiles_status_gender_preferred_gender_idx" ON "roommate_profiles"("status", "gender", "preferred_gender");

-- AddForeignKey
ALTER TABLE "rental_requests" ADD CONSTRAINT "rental_requests_roommate_group_id_fkey" FOREIGN KEY ("roommate_group_id") REFERENCES "roommate_groups"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "roommate_groups" ADD CONSTRAINT "roommate_groups_leader_profile_id_fkey" FOREIGN KEY ("leader_profile_id") REFERENCES "roommate_profiles"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "roommate_group_members" ADD CONSTRAINT "roommate_group_members_group_id_fkey" FOREIGN KEY ("group_id") REFERENCES "roommate_groups"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "roommate_group_members" ADD CONSTRAINT "roommate_group_members_profile_id_fkey" FOREIGN KEY ("profile_id") REFERENCES "roommate_profiles"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "roommate_group_invitations" ADD CONSTRAINT "roommate_group_invitations_group_id_fkey" FOREIGN KEY ("group_id") REFERENCES "roommate_groups"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "roommate_group_invitations" ADD CONSTRAINT "roommate_group_invitations_invited_profile_id_fkey" FOREIGN KEY ("invited_profile_id") REFERENCES "roommate_profiles"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "roommate_group_invitations" ADD CONSTRAINT "roommate_group_invitations_invited_by_profile_id_fkey" FOREIGN KEY ("invited_by_profile_id") REFERENCES "roommate_profiles"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "conversations" ADD CONSTRAINT "conversations_room_id_fkey" FOREIGN KEY ("room_id") REFERENCES "rooms"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "conversations" ADD CONSTRAINT "conversations_roommate_group_id_fkey" FOREIGN KEY ("roommate_group_id") REFERENCES "roommate_groups"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "conversation_participants" ADD CONSTRAINT "conversation_participants_conversation_id_fkey" FOREIGN KEY ("conversation_id") REFERENCES "conversations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "conversation_participants" ADD CONSTRAINT "conversation_participants_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "messages" ADD CONSTRAINT "messages_conversation_id_fkey" FOREIGN KEY ("conversation_id") REFERENCES "conversations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "messages" ADD CONSTRAINT "messages_sender_id_fkey" FOREIGN KEY ("sender_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ==========================================
-- PHASE 5 PARTIAL UNIQUE INDEXES (ANTI-RACE-CONDITION AT POSTGRESQL LEVEL)
-- ==========================================

-- At most one active (PENDING or ACCEPTED) 1-1 connection between any pair of roommate profiles regardless of direction
CREATE UNIQUE INDEX IF NOT EXISTS "uq_roommate_connections_active_pair"
ON "roommate_connections" (
  LEAST("sender_profile_id", "receiver_profile_id"),
  GREATEST("sender_profile_id", "receiver_profile_id")
)
WHERE "status" IN ('PENDING', 'ACCEPTED');

-- At most one active roommate group membership per profile at any time
CREATE UNIQUE INDEX IF NOT EXISTS "uq_roommate_group_members_active_profile"
ON "roommate_group_members" ("profile_id")
WHERE "left_at" IS NULL;

-- At most one active LEADER per roommate group at any time
CREATE UNIQUE INDEX IF NOT EXISTS "uq_roommate_group_members_active_leader"
ON "roommate_group_members" ("group_id")
WHERE "role" = 'LEADER' AND "left_at" IS NULL;

-- At most one PENDING invitation per (group, invited profile)
CREATE UNIQUE INDEX IF NOT EXISTS "uq_roommate_group_invitations_pending"
ON "roommate_group_invitations" ("group_id", "invited_profile_id")
WHERE "status" = 'PENDING';

-- At most one conversation per domain context (related_type, related_id)
CREATE UNIQUE INDEX IF NOT EXISTS "uq_conversations_related_context"
ON "conversations" ("related_type", "related_id");
