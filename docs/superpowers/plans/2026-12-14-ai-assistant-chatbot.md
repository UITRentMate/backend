# [BE-P5-08] Chatbot Trợ lý AI Tra cứu Dữ liệu Nội bộ Read-only Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Triển khai hoàn chỉnh tính năng Chatbot Trợ lý AI Tra cứu Dữ liệu Nội bộ Read-only (`UC-33`, `AI-02`, `POST /api/v1/ai/assistant/query`) cho 3 vai trò `TENANT`, `LANDLORD`, `ADMIN` cùng khung dùng chung `src/modules/ai/` phục vụ sẵn cho `#112` (`BE-P5-06`) và `#113` (`BE-P5-07`), bảo đảm che PII 2 lớp, chống hallucination, cô lập quyền tuyệt đối và graceful degradation `HTTP 200 OK`.

**Architecture:** Layered Modular Monolith cô lập trong `src/modules/ai/` theo luồng `ai.routes.ts (requireActiveUser → createAiRateLimitMiddleware) → assistant.controller.ts (Zod .strict(), no-store headers) → assistant.service.ts (multi-intent classification & <=15 budget, PII sanitizer, Gemini call, reference cross-verification, degraded fallback — KHÔNG import prisma) → assistant.repository.ts (Prisma Singleton, explicit select allowlist, 3-role scope isolation) + ai.shared.ts → PostgreSQL & Gemini REST API`. Mount duy nhất 2 dòng trong `src/app.ts`.

**Tech Stack:** Express 5.3.0, TypeScript (CommonJS), Prisma Client 6.19.3, PostgreSQL, Zod 4.6.7, `GeminiAiClient` (`src/infrastructure/ai/gemini.client.ts`), Node.js 24 Native Test Runner (`node:test`, `node:assert/strict`, `tsx --test`). Không cài thêm dependency ngoài.

**Spec:** [docs/superpowers/specs/2026-12-14-ai-assistant-chatbot-design.md](../specs/2026-12-14-ai-assistant-chatbot-design.md)
**OpenAPI:** [docs/openapi/ai-assistant.yaml](../../openapi/ai-assistant.yaml)
**Status:** `REFINED FINAL (Gate #1 Approved)`

## Global Constraints

- **Zero DB Schema Drift & Zero Dependency Creep:** Không sửa `prisma/schema.prisma`, không tạo migration, không chạy `npm install`, không sửa `package.json`.
- **Phạm vi cô lập tuyệt đối:** Không chạm `src/modules/roommates/**`, `src/modules/conversations/**`, `src/common/**`. `src/app.ts` chỉ thêm 2 dòng (`import { aiRouter }` và `app.use('/api/v1/ai', aiRouter);`).
- **CommonJS & Prisma Singleton:** Giữ `"module": "CommonJS"`; chỉ import `prisma` từ `src/infrastructure/database/prisma.ts` trong `assistant.repository.ts`; `assistant.service.ts` không import trực tiếp `prisma`.
- **Giới hạn `AI_LIMITS` (`src/common/constants/ai.constants.ts`):** `MAX_QUESTION_LENGTH = 500`, `MAX_HISTORY_MESSAGES = 6`, `MAX_CONTEXT_RECORDS = 15`, `DEFAULT_TIMEOUT_MS = 8000`, `AI_DEGRADED_STATUS = 'DEGRADED'`.
- **PII 2 Lớp & No Hallucination:** Lớp 1 `select` allowlist (cấm `passwordHash`, `idCardNumber`, `idCardIssuedDate`, `idCardIssuedPlace`, `cccdFrontUrl`, `cccdBackUrl`, `ownershipProofUrl`, `phone`, `contactPhone`, `email`, `dateOfBirth`, `User.address`); Lớp 2 recursive key/regex sanitizer (`sanitizePiiDeep` **không** đưa `'address'` vào blocklist đệ quy để giữ nguyên `Property.address` và `fullName`); `references[]` phải khớp `(type, id)` trong context đã query; không có dữ liệu khớp (ngoài chào hỏi/hướng dẫn) trả đúng *"Hệ thống không tìm thấy dữ liệu liên quan trong tài khoản của bạn"*.
- **Response Envelope & Graceful Degradation:** Thành công và `DEGRADED` đều trả `HTTP 200 OK` (flat JSON theo quy ước repo) kèm `Cache-Control: no-store`, `X-Content-Type-Options: nosniff`.
- **Bảo vệ DB phát triển (`rentmate_dev`):** Live PostgreSQL integration test bắt buộc kiểm tra guard `RENTMATE_AI_TEST_DATABASE_URL` khớp `DATABASE_URL` và từ chối DB chứa `_dev` / `rentmate_dev`.

## Review Focus

1. **`TENANT` `ContractResident` (`leftAt IS NULL`) vs `RepairTicket` phòng người khác:** Người ở cùng chỉ thấy hợp đồng/hóa đơn/sự cố của phòng mình đang cư trú (`leftAt === null`) và `RepairTicket` có `createdById === userId` HOẶC thuộc `roomId` / sự cố khu vực chung (`roomId === null`) của các hợp đồng đang ở trạng thái `ACTIVE | LIQUIDATING` (không mở rộng sang `TERMINATED`/`EXPIRED`); nếu bỏ sót điều kiện `leftAt: null` hoặc `roomId === null`, người thuê cũ sẽ đọc lén được sự cố hiện tại hoặc người thuê khác sẽ thấy sự cố phòng riêng → Pin bằng repository unit test (Task 3) và live DB test (Task 6).
2. **`ADMIN` `AuditLog` rò rỉ khiếu nại đã đóng hoặc PII trong `JsonB` (`oldData`/`newData`):** `AuditLog` chỉ được query với `entityType = 'COMPLAINT'` và `entityId IN openComplaintIds`, đồng thời `oldData`/`newData` có thể chứa SĐT/email/CCCD do module khác ghi vào → Pin bằng sanitizer test (Task 1) và live DB test có 1 khiếu nại `RESOLVED` + 1 khiếu nại `SUBMITTED` (Task 6).
3. **`Contract` không có cột `createdAt` trên `prisma/schema.prisma`:** Dùng `orderBy: { createdAt: 'desc' }` trên `Contract` sẽ gây lỗi runtime/typecheck Prisma → Dùng `orderBy: [{ activatedAt: 'desc' }, { startDate: 'desc' }]` và kiểm bằng `npm run typecheck` + live DB test (Task 3, Task 6).
4. **AI bịa UUID giả trong `references[]` hoặc ép trả "không tìm thấy" cho câu chào hỏi:** Gemini có thể trả về UUID không có trong context hoặc trả nhầm câu thông báo rỗng khi người dùng chỉ chào hỏi → Pin bằng service unit test kiểm tra lọc `references[]` và phân biệt `GREETING_OR_HELP` vs `BILLING_INVOICE` rỗng (Task 4).
5. **Tổng số bản ghi context vượt `AI_LIMITS.MAX_CONTEXT_RECORDS = 15` hoặc `AiServiceUnavailableError` làm sập 500:** Khi người dùng có hàng chục hóa đơn/phòng/khiếu nại, tổng record nạp vào prompt vẫn phải `<= 15`; mọi lỗi Gemini (`MISSING_API_KEY`, `429`, `5xx`, `TIMEOUT`, `INVALID_JSON`) phải trả `HTTP 200 OK` với `aiStatus: 'DEGRADED'` và `suggestedLinks` đúng role (Task 4, Task 5).

---

## File Structure

- Create: `src/modules/ai/ai.shared.ts`
- Create: `src/modules/ai/assistant.types.ts`
- Create: `src/modules/ai/assistant.validation.ts`
- Create: `src/modules/ai/assistant.repository.ts`
- Create: `src/modules/ai/assistant.service.ts`
- Create: `src/modules/ai/assistant.controller.ts`
- Create: `src/modules/ai/ai.routes.ts`
- Create: `src/modules/ai/index.ts`
- Modify: `src/app.ts` (+2 dòng: import & mount `aiRouter` tại `/api/v1/ai`)
- Test: `tests/ai/ai.shared-validation.test.ts`
- Test: `tests/ai/assistant.repository.test.ts`
- Test: `tests/ai/assistant.service.test.ts`
- Test: `tests/ai/assistant-api.test.ts`
- Test: `tests/ai/assistant-db.integration.test.ts`

---

### Task 1: Khung Dùng chung `src/modules/ai/ai.shared.ts` (PII Sanitizer 2 Lớp, Prompt Wrapper, AiClient Factory, Rate Limiter)

**Files:**
- Create: `src/modules/ai/ai.shared.ts`
- Test: `tests/ai/ai.shared-validation.test.ts` (phần shared utilities)

**Interfaces:**
- Consumes:
  - `RequestHandler` (`express`)
  - `ApiError` (`src/common/errors/api-error.ts`)
  - `AiClient`, `createDefaultGeminiClient` (`src/infrastructure/ai/gemini.client.ts`)
  - `AI_DEGRADED_STATUS` (`src/common/constants/ai.constants.ts`)
- Produces in `src/modules/ai/ai.shared.ts`:
  - `export type AiStatus = 'OK' | typeof AI_DEGRADED_STATUS`
  - `export interface SuggestedLink { label: string; path: string }`
  - `export interface AiRateLimitOptions { maxRequests?: number; windowMs?: number; enabled?: boolean }`
  - `export function resolveAiClient(injected?: AiClient): AiClient`
  - `export function sanitizePiiText(input: string): string`
  - `export function sanitizePiiDeep<T>(value: T): T`
  - `export function wrapUntrustedUserInput(label: string, content: string): string`
  - `export function parseAndValidateAiJson<T>(raw: unknown, schema: z.ZodType<T>): T | null`
  - `export function createAiRateLimitMiddleware(options?: AiRateLimitOptions): RequestHandler`
  - `export function resetAiRateLimiterForTest(): void`

- [ ] **Step 1: Write failing unit tests cho `ai.shared.ts` trong `tests/ai/ai.shared-validation.test.ts`**

Kiểm tra:
- `sanitizePiiText`: che email (`user@example.com` → `[EMAIL_REDACTED]`), SĐT VN (`0912345678`, `+84912345678` → `[PHONE_REDACTED]`), CCCD 12 số (`079200012345` → `[ID_REDACTED]`), nhưng giữ nguyên số tiền/ngày tháng (ví dụ `3500000`, `2026-12-14`).
- `sanitizePiiDeep`: xóa/che các key nhạy cảm (`phone`, `contactPhone`, `email`, `passwordHash`, `idCardNumber`, `cccdFrontUrl`, `dateOfBirth`) lồng sâu trong `AuditLog.oldData` / `newData`, đồng thời **giữ nguyên `Property.address` và `fullName`** (chứng minh `'address'` không nằm trong blocklist đệ quy).
- `parseAndValidateAiJson`: trả về dữ liệu typed khi hợp lệ, trả `null` khi sai schema.
- `createAiRateLimitMiddleware` & `resetAiRateLimiterForTest`: cho phép tối đa `15` requests / `60_000` ms theo key `user:${currentUser.id}` (và fallback `ip:${req.ip}` khi không có `currentUser`); request thứ 16 trả `ApiError(429, 'RATE_LIMITED', ...)` kèm header `Retry-After` (giây làm tròn lên); tự dọn bucket hết hạn; `resetAiRateLimiterForTest()` xóa sạch state giữa các test.

- [ ] **Step 2: Run test to verify it fails**

Run: `npx tsx --test tests/ai/ai.shared-validation.test.ts`
Expected: FAIL (cannot find module `src/modules/ai/ai.shared`).

- [ ] **Step 3: Implement `src/modules/ai/ai.shared.ts`**

Cài đặt `AiStatus`, `SuggestedLink`, `resolveAiClient`, `sanitizePiiText`, `sanitizePiiDeep` (xử lý `Date`, `Array`, plain object, tránh vòng lặp vô hạn; không đưa `'address'` vào blocklist key nhạy cảm), `wrapUntrustedUserInput`, `parseAndValidateAiJson`, và `createAiRateLimitMiddleware(options?)` + `resetAiRateLimiterForTest()` (in-memory window mặc định `15` req/`60_000` ms theo `user:${id}` hoặc fallback `ip:${req.ip}`, set `Retry-After` bằng `Math.ceil(retryAfterMs / 1000)`, auto-sweep bucket hết hạn).

- [ ] **Step 4: Run test to verify it passes**

Run: `npx tsx --test tests/ai/ai.shared-validation.test.ts`
Expected: PASS.

---

### Task 2: Types & Strict Zod Validation (`assistant.types.ts`, `assistant.validation.ts`)

**Files:**
- Create: `src/modules/ai/assistant.types.ts`
- Create: `src/modules/ai/assistant.validation.ts`
- Test: `tests/ai/ai.shared-validation.test.ts` (bổ sung suite validation)

**Interfaces:**
- Consumes:
  - `ApiError` (`src/common/errors/api-error.ts`)
  - `AI_LIMITS` (`src/common/constants/ai.constants.ts`)
  - `AiStatus`, `SuggestedLink` (`src/modules/ai/ai.shared.ts`)
- Produces in `src/modules/ai/assistant.types.ts`:
  - `AssistantHistoryMessage = { role: 'user' | 'assistant'; content: string }`
  - `AssistantQueryInput = { question: string; history?: AssistantHistoryMessage[] }`
  - `AssistantIntent` union (`'GREETING_OR_HELP' | 'ROOM_SEARCH' | 'BILLING_INVOICE' | 'CONTRACT_LIFECYCLE' | 'REPAIR_COMPLAINT' | 'VIEWING_RENTAL' | 'PROPERTY_ROOM' | 'BILLING_VERIFICATION' | 'REPAIR_TICKET' | 'PLATFORM_STATS' | 'LANDLORD_APPROVAL' | 'COMPLAINT_AUDIT' | 'GENERAL'`)
  - `AssistantReferenceType` & `AssistantReference = { type: AssistantReferenceType; id: string; label: string }`
  - `AssistantContextRecord = { type: AssistantReferenceType; id: string; label: string; data: Record<string, unknown> }`
  - `AssistantQueryResponseDTO = { aiStatus: AiStatus; fallbackUsed: boolean; answer: string; foundRelevantData: boolean; references: AssistantReference[]; suggestedLinks?: SuggestedLink[] }`
- Produces in `src/modules/ai/assistant.validation.ts`:
  - `validateAssistantQueryBody(body: unknown): AssistantQueryInput`

- [ ] **Step 1: Write failing validation unit tests trong `tests/ai/ai.shared-validation.test.ts`**

Kiểm tra:
- `question`: sau `trim()` có độ dài `3..500` ký tự (PASS); `< 3` ký tự, `> 500` ký tự, chỉ có khoảng trắng, hoặc thiếu `question` → ném `ApiError(400, 'VALIDATION_ERROR')`.
- `history`: tùy chọn, tối đa `6` phần tử; phần tử thứ 7 → `400 VALIDATION_ERROR`; `role` ngoài `'user' | 'assistant'` hoặc `content` rỗng / `> 500` → `400 VALIDATION_ERROR`.
- Field thừa (`.strict()`), ví dụ `{ question: 'Xin chào', userId: 'abc' }` → `400 VALIDATION_ERROR`.

- [ ] **Step 2: Run test to verify it fails**

Run: `npx tsx --test tests/ai/ai.shared-validation.test.ts`
Expected: FAIL (cannot find module `assistant.validation`).

- [ ] **Step 3: Implement `assistant.types.ts` and `assistant.validation.ts`**

Dùng `z.object(...).strict()` và map `ZodError` sang `ApiError(400, 'VALIDATION_ERROR', 'Dữ liệu đầu vào không hợp lệ', errors)`.

- [ ] **Step 4: Run test to verify it passes**

Run: `npx tsx --test tests/ai/ai.shared-validation.test.ts`
Expected: PASS.

---

### Task 3: Scope-Enforced Read-only Repository (`assistant.repository.ts`)

**Files:**
- Create: `src/modules/ai/assistant.repository.ts`
- Test: `tests/ai/assistant.repository.test.ts`

**Interfaces:**
- Consumes:
  - `prisma` (`src/infrastructure/database/prisma.ts`)
  - `PUBLIC_ROOM_VISIBILITY_WHERE` (`src/modules/rooms/room.repository.ts`)
  - `OPEN_COMPLAINT_STATUSES`, `AUDIT_ENTITY_TYPE` (`src/common/constants/admin-complaint.constants.ts`)
- Produces in `src/modules/ai/assistant.repository.ts`:
  - `AssistantRepository.fetchTenantContext(userId: string, intent: AssistantIntent, limits: Record<string, number>, secondaryIntents?: AssistantIntent[]): Promise<AssistantContextRecord[]>`
  - `AssistantRepository.fetchLandlordContext(userId: string, intent: AssistantIntent, limits: Record<string, number>, secondaryIntents?: AssistantIntent[]): Promise<AssistantContextRecord[]>`
  - `AssistantRepository.fetchAdminContext(intent: AssistantIntent, limits: Record<string, number>, secondaryIntents?: AssistantIntent[]): Promise<AssistantContextRecord[]>`

- [ ] **Step 1: Write failing repository tests trong `tests/ai/assistant.repository.test.ts`**

Dùng mock `prisma` client (hoặc dependency injection `db = prisma`) để xác minh:
- Mọi truy vấn đều truyền `select` tường minh, **không** chứa bất kỳ trường PII cấm nào (`passwordHash`, `idCardNumber`, `cccdFrontUrl`, `cccdBackUrl`, `ownershipProofUrl`, `phone`, `contactPhone`, `email`, `dateOfBirth`, `User.address`).
- `fetchTenantContext`:
  - `Contract` lọc `OR: [{ tenantId: userId }, { contractResidents: { some: { userId, leftAt: null } } }]` và sort theo `[{ activatedAt: 'desc' }, { startDate: 'desc' }]` (không dùng `createdAt` vì `Contract` không có `createdAt`).
  - `RepairTicket` chỉ lọc theo `OR: [{ createdById: userId }, { roomId: { in: activeRoomIds } }, { roomId: null, propertyId: { in: activePropertyIds } }]`, trong đó `activeRoomIds` & `activePropertyIds` **chỉ** lấy từ hợp đồng trạng thái `ACTIVE | LIQUIDATING` (không mở rộng sang `TERMINATED`/`EXPIRED`).
  - Chỉ query `Room` với `PUBLIC_ROOM_VISIBILITY_WHERE` khi `intent === 'ROOM_SEARCH'` hoặc nằm trong `secondaryIntents`.
- `fetchLandlordContext`: mọi bảng đều khóa theo `landlordId: userId`, không query `AuditLog`.
- `fetchAdminContext`: `LandlordApplication` lọc `status: 'PENDING'`, `Complaint` lọc `status: { in: [...OPEN_COMPLAINT_STATUSES] }`, `AuditLog` chỉ query khi `openComplaintIds.length > 0` với `entityType: AUDIT_ENTITY_TYPE.COMPLAINT` và `entityId: { in: openComplaintIds }`.

- [ ] **Step 2: Run test to verify it fails**

Run: `npx tsx --test tests/ai/assistant.repository.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement `src/modules/ai/assistant.repository.ts`**

Cài đặt đầy đủ `fetchTenantContext`, `fetchLandlordContext`, `fetchAdminContext` với `select` allowlist, chuyển `Decimal` sang `Number`/`string` an toàn, và chuẩn hóa từng bản ghi thành `AssistantContextRecord`.

- [ ] **Step 4: Run test to verify it passes**

Run: `npx tsx --test tests/ai/assistant.repository.test.ts`
Expected: PASS.

---

### Task 4: Assistant Service (`assistant.service.ts`) — Multi-intent, Budget `<= 15`, Cross-Verify `references[]` & Graceful Degradation

**Files:**
- Create: `src/modules/ai/assistant.service.ts`
- Test: `tests/ai/assistant.service.test.ts`

**Interfaces:**
- Consumes:
  - `CurrentUser` (`src/common/middleware/require-role.ts`)
  - `AI_LIMITS`, `AI_DEGRADED_STATUS` (`src/common/constants/ai.constants.ts`)
  - `AiClient`, `AiServiceUnavailableError` (`src/infrastructure/ai/gemini.client.ts`)
  - `resolveAiClient`, `sanitizePiiDeep`, `wrapUntrustedUserInput`, `parseAndValidateAiJson` (`src/modules/ai/ai.shared.ts`)
  - `AssistantRepository` (`src/modules/ai/assistant.repository.ts`)
- Produces in `src/modules/ai/assistant.service.ts`:
  - `export const NO_RELEVANT_DATA_MESSAGE = 'Hệ thống không tìm thấy dữ liệu liên quan trong tài khoản của bạn'`
  - `export function classifyAssistantIntents(role: UserRole, question: string): { primary: AssistantIntent; secondary: AssistantIntent[] }`
  - `export function getSuggestedLinksForRole(role: UserRole): SuggestedLink[]`
  - `export class AssistantService` với `query(user: CurrentUser, input: AssistantQueryInput): Promise<AssistantQueryResponseDTO>` (hỗ trợ inject `aiClient` & `repository` cho unit test).

- [ ] **Step 1: Write failing service unit tests trong `tests/ai/assistant.service.test.ts`**

Kiểm tra:
- Phân loại intent chuẩn cho 3 role + `GREETING_OR_HELP`.
- **Multi-intent allocation (`<= 15`):** Với câu hỏi khớp nhiều nhóm từ khóa (ví dụ *"Hợp đồng sắp hết hạn chưa và tháng này còn hóa đơn nào chưa thanh toán?"*), `classifyAssistantIntents` chọn 1 intent chính theo độ ưu tiên từ khóa và giữ các intent phụ; `AssistantService` cấp quota nhỏ (`2–3` bản ghi) cho intent phụ, phần còn lại cho intent chính, chứng minh cả intent chính lẫn intent phụ đều có bản ghi trong context và tổng số bản ghi sau khử trùng lặp tuyệt đối `<= 15` (`AI_LIMITS.MAX_CONTEXT_RECORDS`).
- Cắt gộp context tuyệt đối `<= 15` bản ghi (`AI_LIMITS.MAX_CONTEXT_RECORDS`).
- Chạy `sanitizePiiDeep` trước khi đưa vào prompt (SĐT/email/CCCD trong `description` hoặc `AuditLog.oldData` không xuất hiện trong prompt gửi tới `AiClient`).
- Cross-verification `references[]`: giữ lại `(type, id)` có trong context hợp lệ, loại bỏ UUID giả do AI bịa.
- `No Hallucination`: khi intent tra cứu dữ liệu và context rỗng (hoặc AI trả `foundRelevantData: false`) → trả đúng `NO_RELEVANT_DATA_MESSAGE`, `foundRelevantData: false`, `references: []` (không gọi AI thừa nếu context rỗng và không phải `GREETING_OR_HELP`).
- `GREETING_OR_HELP`: trả lời hướng dẫn tự nhiên từ AI (hoặc hướng dẫn mặc định), `foundRelevantData: false`, `references: []` (không ép câu *"Hệ thống không tìm thấy dữ liệu..."*).
- Graceful degradation: khi `AiClient.generateJson` ném `AiServiceUnavailableError` (`MISSING_API_KEY`, `TIMEOUT`, `RATE_LIMITED`, `UPSTREAM_ERROR`, `INVALID_JSON`) → trả `aiStatus: 'DEGRADED'`, `fallbackUsed: true`, `foundRelevantData: false`, `references: []`, kèm `suggestedLinks` đúng role.

- [ ] **Step 2: Run test to verify it fails**

Run: `npx tsx --test tests/ai/assistant.service.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement `src/modules/ai/assistant.service.ts`**

Cài đặt `classifyAssistantIntents`, `getSuggestedLinksForRole`, phân bổ ngân sách multi-intent (`2–3` bản ghi cho tối đa 2 intent phụ, phần còn lại cho intent chính, cắt trần `<= 15`), prompt engineering với `wrapUntrustedUserInput`, schema Zod kiểm tra output từ Gemini (`{ answer, foundRelevantData, references }`), lọc `references[]`, và bắt `AiServiceUnavailableError` trả `DEGRADED`.

- [ ] **Step 4: Run test to verify it passes**

Run: `npx tsx --test tests/ai/assistant.service.test.ts`
Expected: PASS.

---

### Task 5: Controller, Shared AI Router & App Mounting (`assistant.controller.ts`, `ai.routes.ts`, `index.ts`, `src/app.ts`)

**Files:**
- Create: `src/modules/ai/assistant.controller.ts`
- Create: `src/modules/ai/ai.routes.ts`
- Create: `src/modules/ai/index.ts`
- Modify: `src/app.ts`
- Test: `tests/ai/assistant-api.test.ts`

**Interfaces:**
- Consumes:
  - `requireActiveUser` (`src/common/middleware/require-role.ts`)
  - `createAiRateLimitMiddleware` (`src/modules/ai/ai.shared.ts`)
  - `validateAssistantQueryBody` (`src/modules/ai/assistant.validation.ts`)
  - `AssistantService` (`src/modules/ai/assistant.service.ts`)
- Produces:
  - `queryAssistantController` (`src/modules/ai/assistant.controller.ts`)
  - `aiRouter` (`src/modules/ai/ai.routes.ts`, mount `POST /assistant/query` với `requireActiveUser`, `createAiRateLimitMiddleware()`, `queryAssistantController` + comment slot cho `BE-P5-06` & `BE-P5-07`)
  - `src/modules/ai/index.ts` (re-export `aiRouter`, `AiStatus`, `SuggestedLink`, `AiRateLimitOptions`, `createAiRateLimitMiddleware`, `resetAiRateLimiterForTest`, `resolveAiClient`, `sanitizePiiText`, `sanitizePiiDeep`, `AssistantService`)

- [ ] **Step 1: Write failing HTTP API tests trong `tests/ai/assistant-api.test.ts`**

Kiểm tra qua Supertest / `http.createServer(app)` hoặc test router với mocked `prisma` + mocked `AiClient` (gọi `resetAiRateLimiterForTest()` trong `beforeEach`/`afterEach`):
- Thiếu token → `401 UNAUTHORIZED`.
- Tài khoản `LOCKED` → `403 ACCOUNT_LOCKED`.
- `question` < 3 ký tự hoặc > 500 ký tự hoặc `history` > 6 phần tử → `400 VALIDATION_ERROR`.
- Vượt ngưỡng rate limit (`> 15` requests trong `60_000` ms cùng 1 user token) → `429 RATE_LIMITED` kèm header `Retry-After` (số giây `>= 1`), và sau khi gọi `resetAiRateLimiterForTest()` request tiếp theo hoạt động bình thường.
- Request hợp lệ (`TENANT`, `LANDLORD`, `ADMIN`) → `200 OK` với headers `Cache-Control: no-store`, `X-Content-Type-Options: nosniff`, `aiStatus: 'OK'`.
- Gemini lỗi `AiServiceUnavailableError` → `200 OK` với `aiStatus: 'DEGRADED'`, `fallbackUsed: true`, `suggestedLinks` tương ứng role.

- [ ] **Step 2: Run test to verify it fails**

Run: `npx tsx --test tests/ai/assistant-api.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement `assistant.controller.ts`, `ai.routes.ts`, `index.ts` và mount vào `src/app.ts`**

- `assistant.controller.ts`: set `Cache-Control: no-store`, `X-Content-Type-Options: nosniff`, gọi `validateAssistantQueryBody(req.body)` và `assistantService.query(res.locals.currentUser!, input)`, trả `res.status(200).json(result)`.
- `ai.routes.ts`: gắn `aiRouter.post('/assistant/query', requireActiveUser, createAiRateLimitMiddleware(), queryAssistantController);` và ghi chú slot mở rộng cho `BE-P5-06` & `BE-P5-07`.
- `index.ts`: export đầy đủ `aiRouter`, `createAiRateLimitMiddleware`, `resetAiRateLimiterForTest`, `AiStatus`, `SuggestedLink`, `resolveAiClient`, `sanitizePiiText`, `sanitizePiiDeep`, `AssistantService`.
- `src/app.ts`: thêm `import { aiRouter } from './modules/ai/ai.routes';` và `app.use('/api/v1/ai', aiRouter);`.

- [ ] **Step 4: Run test to verify it passes**

Run: `npx tsx --test tests/ai/assistant-api.test.ts`
Expected: PASS.

---

### Task 6: Live PostgreSQL 3-Role Isolation Integration Test & Full Verification

**Files:**
- Test: `tests/ai/assistant-db.integration.test.ts`

- [ ] **Step 1: Write live PostgreSQL integration test `tests/ai/assistant-db.integration.test.ts`**

- Bắt buộc kiểm tra guard `RENTMATE_AI_TEST_DATABASE_URL` === `DATABASE_URL` và từ chối DB chứa `_dev` / `rentmate_dev` (skip an toàn nếu không bật env test DB, fail nếu DB trỏ nhầm `rentmate_dev`).
- Seed dữ liệu cô lập cho 2 Tenant (1 Chủ HĐ + 1 `ContractResident` `leftAt IS NULL` + 1 `ContractResident` đã rời `leftAt !== null` + 1 Tenant khác phòng), 2 Landlord, 1 Admin:
  - Xác minh `TENANT` (cả Chủ HĐ & `ContractResident` `leftAt IS NULL`) thấy hóa đơn/hợp đồng/sự cố của phòng mình + sự cố khu vực chung (`roomId = null`), **không** thấy sự cố phòng riêng của Tenant khác, **không** thấy `AuditLog`.
  - Xác minh `ContractResident` đã rời (`leftAt !== null`) không thấy dữ liệu hợp đồng/sự cố hiện tại.
  - Xác minh `LANDLORD` chỉ thấy khu trọ/phòng/hóa đơn/sự cố thuộc `landlordId === userId`.
  - Xác minh `ADMIN` thấy `LandlordApplication PENDING`, `Complaint` đang mở, `AuditLog` **chỉ** của khiếu nại mở (không lộ `AuditLog` của khiếu nại `RESOLVED`), và không chứa doanh thu phòng riêng Chủ trọ.
  - Xác minh không có bất kỳ trường PII nào (`passwordHash`, `idCardNumber`, `phone`, `email`) lọt vào context records.

- [ ] **Step 2: Run full verification suite**

```bash
npm run typecheck
npm run build
npm run db:check
npx tsx --test tests/ai/*.test.ts
git status
```

Expected: `typecheck` 0 errors, `build` 0 errors, `db:check` pass, toàn bộ `tests/ai/*.test.ts` pass.

---

## Tổng hợp 11 Quyết định Đã chốt Gate #1 (7 Vòng 1 + 4 Vòng 2)

| # | Vòng | Hạng mục | Quyết định Đã chốt (Gate #1 Approved) |
|---|---|---|---|
| 1 | Vòng 1 | Xác thực & Validation | `requireActiveUser` (`TENANT \| LANDLORD \| ADMIN`, `accountStatus = 'ACTIVE'`); Zod `.strict()` (`question` `3..500`, `history` `0..6`). |
| 2 | Vòng 1 | Context & Trần bản ghi | Chọn ngữ cảnh query-aware theo role & intent; tổng bản ghi nạp prompt tuyệt đối `<= 15` (`AI_LIMITS.MAX_CONTEXT_RECORDS`). |
| 3 | Vòng 1 | Cô lập quyền 3 Role | `TENANT` gồm chủ HĐ + `ContractResident` (`leftAt IS NULL`); `LANDLORD` khóa theo `landlordId`; `ADMIN` chỉ thấy `PlatformStats` (không doanh thu riêng chủ trọ), `LandlordApplication PENDING`, `Complaint` mở & `AuditLog` của đúng khiếu nại mở đó. |
| 4 | Vòng 1 | Che PII 2 Lớp | Lớp 1 Prisma `select` allowlist; Lớp 2 `sanitizePiiText` / `sanitizePiiDeep` che SĐT, email, CCCD 12 số và key nhạy cảm. |
| 5 | Vòng 1 | Anti-Hallucination | Xác minh chéo `references[]` theo `(type, id)` trong context hợp lệ; tách `GREETING_OR_HELP` khỏi câu trả lời rỗng *"Hệ thống không tìm thấy dữ liệu liên quan trong tài khoản của bạn"*. |
| 6 | Vòng 1 | Response & Degraded | Trả `HTTP 200 OK` (flat JSON) + `Cache-Control: no-store`, `X-Content-Type-Options: nosniff`; lỗi Gemini trả `aiStatus: 'DEGRADED'`, `fallbackUsed: true`, `suggestedLinks` theo role. |
| 7 | Vòng 1 | Khung dùng chung AI | Cô lập trong `src/modules/ai/` + OpenAPI `components` dùng chung cho `#112`, `#113`, `#114`; mount 2 dòng trong `src/app.ts`; zero DB drift, zero dependency creep. |
| 8 | Vòng 2 (Q1) | `RepairTicket` của `TENANT` | Chỉ thấy `createdById === userId` HOẶC `roomId` / sự cố chung (`roomId === null`) của hợp đồng `ACTIVE \| LIQUIDATING`; không mở rộng sang `TERMINATED`/`EXPIRED`. |
| 9 | Vòng 2 (Q2) | Câu hỏi Multi-intent | Chọn 1 intent chính theo ưu tiên từ khóa + dành quota nhỏ (`2–3` bản ghi) cho intent phụ cùng khớp từ khóa trong tổng trần `15` bản ghi. |
| 10 | Vòng 2 (Q3) | `sanitizePiiDeep` & `address` | Dùng `sanitizePiiDeep` cho `AuditLog.oldData`/`newData`; **không** đưa `'address'` vào blocklist đệ quy để giữ nguyên `Property.address` và `fullName` (`User.address` đã chặn ở Lớp 1). |
| 11 | Vòng 2 (Q4) | Rate limiting nội bộ AI | Bổ sung `createAiRateLimitMiddleware` & `resetAiRateLimiterForTest` trong `ai.shared.ts` (mặc định `15` req/`60_000` ms theo `user:${id}` hoặc `ip:${ip}`, trả `429 RATE_LIMITED` + `Retry-After`); chuẩn hóa `RateLimited` response trong OpenAPI cho `#114`, `#112`, `#113`. |
