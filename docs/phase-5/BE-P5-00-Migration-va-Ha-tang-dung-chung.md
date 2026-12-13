# [BE-P5-00] Migration & Hạ tầng dùng chung Phase 5 (RoommateGroup, Conversations, Socket.IO & GeminiClient)

**Nhãn đề xuất:** `enhancement`, `backend`, `phase-5`, `P0`  
**Khối lượng ước tính:** 0,5–1 ngày công  
**Repository:** Backend (`UITRentMate/backend`)  
**Assignee:** @phangiadat  
**Người phụ trách:** Phan Gia Đạt (@phangiadat) — BE-C (Tech Lead) *(cả 3 thành viên review)*  
**Độ ưu tiên:** P0 (Gate D0 — bắt buộc merge trước khi các nhánh tính năng Phase 5 mở PR)  
**Giai đoạn:** Phase 5 — D0  
**Nhánh Git:** `feat/be-p5-00-shared-migration-infra` (rẽ từ `staging`)  
**Module:** `prisma/`, `package.json`, `.env.example`, `src/common/constants/`, `src/infrastructure/ai/gemini.client.ts`, `src/config/env.ts`  
**Tài liệu tham chiếu:** `AGENTS.md`, `Ke-hoach-Backend-Phase-5.md`, `BR-03`, `BR-20..22`, `UC-29..35`, `API-14`, `API-15`.  
**Trạng thái:** SẴN SÀNG TẠO ISSUE.

---

## 1. Mục tiêu

Hoàn tất **1 đợt Prisma Migration duy nhất**, cài đặt `socket.io` (đã chốt ngoại lệ `AGENTS.md` §1.3 với PO), tạo bộ constants Kiểu B và xây dựng `GeminiClient` wrapper dùng Google AI Studio REST API để toàn đội rẽ nhánh code song song cho `BE-P5-01` .. `BE-P5-08` mà không đụng lại `prisma/schema.prisma`.

---

## 2. Chi tiết Migration & Partial Unique Indexes

1. **Mở rộng `RoommateProfile` (`roommate_profiles`):**
   - `university String? @db.VarChar(150)`
   - `major String? @db.VarChar(150)`
   - `hometown String? @db.VarChar(150)`
   - `bio String? @db.Text`
   - `createdAt DateTime @default(now()) @map("created_at") @db.Timestamptz(6)`
   - `updatedAt DateTime @default(now()) @updatedAt @map("updated_at") @db.Timestamptz(6)`
   - Index: `@@index([status, gender, preferredGender])`
2. **Mở rộng `RoommateConnection` (`roommate_connections`):**
   - `message String? @db.Text`
   - `respondedAt DateTime? @map("responded_at") @db.Timestamptz(6)`
3. **Model mới `RoommateGroup` (`roommate_groups`):**
   - `id (Uuid PK)`, `name String @db.VarChar(150)`, `description String? @db.Text`, `groupCode String @unique @map("group_code") @db.VarChar(12)`, `leaderProfileId String @map("leader_profile_id") @db.Uuid`, `districtKeyword String @map("district_keyword") @db.VarChar(180)`, `budgetPerPerson Decimal @map("budget_per_person") @db.Decimal(14, 2)`, `maxMembers Int @map("max_members")`, `status String @db.VarChar(25)`, `createdAt`, `updatedAt`.
   - Relation `leader RoommateProfile @relation(..., onDelete: Restrict)`.
4. **Model mới `RoommateGroupMember` (`roommate_group_members`):**
   - `id (Uuid PK)`, `groupId String @map("group_id") @db.Uuid`, `profileId String @map("profile_id") @db.Uuid`, `role String @db.VarChar(20)`, `joinedAt DateTime @default(now()) @map("joined_at") @db.Timestamptz(6)`, `leftAt DateTime? @map("left_at") @db.Timestamptz(6)`.
   - Indexes: `@@index([groupId, leftAt])`, `@@index([profileId, leftAt])`.
5. **Model mới `RoommateGroupInvitation` (`roommate_group_invitations`):**
   - `id (Uuid PK)`, `groupId String @map("group_id") @db.Uuid`, `invitedProfileId String @map("invited_profile_id") @db.Uuid`, `invitedByProfileId String @map("invited_by_profile_id") @db.Uuid`, `message String? @db.Text`, `status String @db.VarChar(20)`, `createdAt`, `respondedAt DateTime?`.
6. **Mở rộng `RentalRequest` (`rental_requests`):**
   - `roommateGroupId String? @map("roommate_group_id") @db.Uuid` (+ relation `roommateGroup RoommateGroup?`, `onDelete: SetNull`, `@@index([roommateGroupId])`).
7. **Model mới `Conversation` (`conversations`):**
   - `id (Uuid PK)`, `category String @db.VarChar(25)`, `relatedType String @map("related_type") @db.VarChar(30)`, `relatedId String @map("related_id") @db.Uuid`, `roomId String? @map("room_id") @db.Uuid` (`onDelete: SetNull`), `roommateGroupId String? @map("roommate_group_id") @db.Uuid` (`onDelete: SetNull`), `title String? @db.VarChar(200)`, `lastMessagePreview String? @map("last_message_preview") @db.VarChar(300)`, `lastMessageAt DateTime? @map("last_message_at") @db.Timestamptz(6)`, `createdAt`, `updatedAt`.
8. **Model mới `ConversationParticipant` (`conversation_participants`):**
   - `conversationId String @map("conversation_id") @db.Uuid` (`onDelete: Cascade`), `userId String @map("user_id") @db.Uuid` (`onDelete: Cascade`), `lastReadAt DateTime? @map("last_read_at") @db.Timestamptz(6)`, `deletedAt DateTime? @map("deleted_at") @db.Timestamptz(6)` (xóa 1 chiều theo user khi hội thoại khóa; xóa cứng DB khi tất cả đã xóa), `joinedAt DateTime @default(now()) @map("joined_at") @db.Timestamptz(6)`.
   - `@@id([conversationId, userId])`, `@@index([userId, deletedAt])`.
9. **Model mới `Message` (`messages`):**
   - `id (Uuid PK)`, `conversationId String @map("conversation_id") @db.Uuid` (`onDelete: Cascade`), `senderId String @map("sender_id") @db.Uuid` (`onDelete: Restrict`, bắt buộc NOT NULL — chỉ lưu tin nhắn người dùng, không lưu tin nhắn `SYSTEM`), `content String @db.Text`, `attachmentUrl String? @map("attachment_url") @db.Text`, `attachmentName String? @map("attachment_name") @db.VarChar(255)`, `attachmentPublicId String? @map("attachment_public_id") @db.VarChar(255)`, `createdAt DateTime @default(now()) @map("created_at") @db.Timestamptz(6)`.
   - Index: `@@index([conversationId, createdAt(sort: Desc)])`.
10. **5 Partial Unique Indexes (Raw SQL trong cùng file migration):**
    - `uq_roommate_connections_active_pair`: `ON roommate_connections (LEAST(sender_profile_id, receiver_profile_id), GREATEST(sender_profile_id, receiver_profile_id)) WHERE status IN ('PENDING', 'ACCEPTED')`
    - `uq_roommate_group_members_active_profile`: `ON roommate_group_members (profile_id) WHERE left_at IS NULL`
    - `uq_roommate_group_members_active_leader`: `ON roommate_group_members (group_id) WHERE role = 'LEADER' AND left_at IS NULL`
    - `uq_roommate_group_invitations_pending`: `ON roommate_group_invitations (group_id, invited_profile_id) WHERE status = 'PENDING'`
    - `uq_conversations_related_context`: `ON conversations (related_type, related_id)`

---

## 3. Hạ tầng dùng chung (Constants Kiểu B + GeminiClient + Socket.IO package)

1. **Cài package được duyệt:** `npm install socket.io` (`dependencies`) và `npm install -D socket.io-client` (`devDependencies` dùng chung cho test tích hợp ở `BE-P5-05`), đồng thời đóng gói bộ tài liệu Phase 5 vào `backend/docs/phase-5/` và cập nhật `.env.example` thêm:
   `GEMINI_API_KEY=`, `GEMINI_MODEL="gemini-2.5-flash"`, `AI_TIMEOUT_MS=8000`.
2. **Constants Kiểu B trong `src/common/constants/`:**
   - **`roommate.constants.ts`:** `ROOMMATE_PROFILE_STATUS` (`SEARCHING | PAUSED`), `ROOMMATE_GENDER` (`MALE | FEMALE`), `PREFERRED_GENDER` (`MALE | FEMALE | ANY`), `SLEEP_SCHEDULE` (`EARLY | FLEXIBLE | LATE`), `COOKING_FREQUENCY` (`RARELY | OCCASIONALLY | FREQUENTLY`), `NOISE_LEVEL` (`QUIET | MODERATE | LIVELY`), `ROOMMATE_CONNECTION_STATUS`, `ROOMMATE_GROUP_STATUS` (`OPEN | FULL | LOCKED_IN_RENTAL | DISSOLVED`), `ROOMMATE_GROUP_MEMBER_ROLE`, `ROOMMATE_GROUP_INVITATION_STATUS`, `ROOMMATE_RULES` (`MIN_GROUP_CAPACITY = 2`, `MAX_GROUP_CAPACITY = 6`, `MAX_BUDGET_DIFF_RATIO = 0.5`), `ROOMMATE_NOTIFICATION_EVENT_TYPE` (`<= 40` ký tự).
   - **`chat.constants.ts`:** `CONVERSATION_CATEGORY` (`ROOM_TOUR | ROOM_RENTAL | ROOMMATE`), `CONVERSATION_RELATED_TYPE` (`VIEWING_APPOINTMENT | RENTAL_REQUEST | CONTRACT | REPAIR_TICKET | ROOMMATE_CONNECTION | ROOMMATE_GROUP`), `CHAT_LIMITS` (`MAX_MESSAGE_LENGTH = 2000`, `MAX_ATTACHMENT_BYTES = 5 * 1024 * 1024`), `SOCKET_EVENTS` (`MESSAGE_NEW`, `MESSAGES_READ`, `CONVERSATION_UPDATED`, `CONVERSATION_DELETED`, `CONVERSATION_TYPING`, `NOTIFICATION_NEW`). *(Không tạo `Notification` DB cho từng tin nhắn chat — dùng `unreadCount` + Socket realtime để tránh spam bảng `notifications`).*
   - **`ai.constants.ts`:** `AI_LIMITS` (`MAX_QUESTION_LENGTH = 500`, `MAX_HISTORY_MESSAGES = 6`, `MAX_SEARCH_QUERY_LENGTH = 300`, `DEFAULT_TIMEOUT_MS = 8000`), `DEFAULT_GEMINI_MODEL = 'gemini-2.5-flash'`.
   - Trong `src/common/constants/phase3-status.ts`: bổ sung `ROOMMATE: 'ROOMMATE'` vào `NOTIFICATION_CATEGORY`, nối `...ROOMMATE_NOTIFICATION_EVENT_TYPE` vào `NOTIFICATION_EVENT_TYPE` và ánh xạ sang `NOTIFICATION_CATEGORY.ROOMMATE` trong `NOTIFICATION_CATEGORY_BY_EVENT`.
3. **`src/infrastructure/ai/gemini.client.ts`:**
   - Định nghĩa interface `AiClient` (`generateJson<T>(...)`, `generateText(...)`) + `GeminiAiClient` gọi `https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent` bằng `fetch` native của Node 24, truyền `GEMINI_API_KEY` qua HTTP header `x-goog-api-key` (tuyệt đối không nối vào URL hay lộ vào error/log).
   - Hỗ trợ `systemInstruction` và `generationConfig.responseMimeType = 'application/json'` cho `generateJson<T>` (kèm bóc markdown JSON fence phòng hờ).
   - Gọi **1 lần duy nhất** trong `AbortController` giới hạn bởi `AI_TIMEOUT_MS` (8s); tự động nhận biết thiếu key / HTTP `429` / `5xx` / timeout / JSON sai định dạng và ném `AiServiceUnavailableError` ngay lập tức để `BE-P5-06`, `BE-P5-07`, `BE-P5-08` fallback deterministic tức thì theo `BR-20`.
   - Export helper `getAiConfig()` từ `src/config/env.ts` nhưng không làm sập server khi khởi động thiếu `GEMINI_API_KEY` (graceful degradation).

---

## 4. Công việc cần làm (Checklist)

- [ ] Cài `socket.io` + `socket.io-client` (`devDependencies`), cập nhật `.env.example`, `src/config/env.ts`, và copy bộ docs vào `backend/docs/phase-5/`.
- [ ] Cập nhật `prisma/schema.prisma` và tạo 1 migration SQL duy nhất kèm 5 Partial Unique Indexes.
- [ ] Tạo `roommate.constants.ts`, `chat.constants.ts`, `ai.constants.ts`, thêm `NOTIFICATION_CATEGORY.ROOMMATE` & nối event vào `phase3-status.ts`.
- [ ] Triển khai `src/infrastructure/ai/gemini.client.ts` (mockable bằng `fetch` stub / `AiClient` interface).
- [ ] Viết Unit tests cho constants (`<= VARCHAR`, event `<= 40`), `GeminiAiClient` (parse JSON, xử lý 429/timeout/invalid key) và Live DB Integration test cho cả 5 Partial Unique Indexes mới.
- [ ] Chạy `npm run typecheck`, `npm run build`, `npm test`, `npm run db:check`, `git diff --check`.

---

## 5. Tiêu chí nghiệm thu

- [ ] `npx prisma migrate deploy` chạy sạch không làm ảnh hưởng dữ liệu Phase 1–4.
- [ ] 5 Partial Unique Indexes chặn được: kết nối 1-1 trùng cặp A↔B, 1 user tham gia 2 nhóm active, 1 nhóm có 2 trưởng nhóm active, lời mời nhóm `PENDING` trùng, 2 hội thoại trùng ngữ cảnh.
- [ ] `GeminiAiClient` parse được JSON có cấu trúc, tự hủy request khi quá timeout và không bao giờ làm crash tiến trình server khi thiếu `GEMINI_API_KEY`.
