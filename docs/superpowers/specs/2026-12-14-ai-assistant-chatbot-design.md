# Technical Design Specification: Chatbot Trợ lý AI Tra cứu Dữ liệu Nội bộ Read-only (UC-33 / AI-02 / BE-P5-08)

- **Mã Issue:** `UITRentMate/backend#114` (`[BE-P5-08] Chatbot Trợ lý AI Tra cứu Dữ liệu Nội bộ Read-only (UC-33, AI-02)`)
- **Tài liệu tham chiếu:** `UC-33`, `AI-02`, `BE-P5-00` (`src/infrastructure/ai/gemini.client.ts`, `src/common/constants/ai.constants.ts`)
- **Tác giả:** Feature Architect (Refined Final từ quyết định `/grill-me` vòng 1 & vòng 2 — Gate #1 Approved)
- **Ngày lập:** `2026-12-14`
- **Nhánh triển khai:** `feat/be-p5-08-ai-assistant-chatbot` (tách trực tiếp từ `origin/staging` commit `724e34ea70a9e216da47db610a3295d56cb13766`)
- **Module mục tiêu:** `src/modules/ai/` (khung dùng chung cho `#112`, `#113`, `#114`), `tests/ai/`
- **Đặc tả OpenAPI 3.1:** [docs/openapi/ai-assistant.yaml](../../openapi/ai-assistant.yaml)
- **Kế hoạch triển khai:** [docs/superpowers/plans/2026-12-14-ai-assistant-chatbot.md](../plans/2026-12-14-ai-assistant-chatbot.md)
- **Trạng thái:** `REFINED FINAL (Gate #1 Approved)`

---

## 1. Mục tiêu Nghiệp vụ, Phạm vi & Khung Dùng chung (`#112`, `#113`, `#114`)

Xây dựng tính năng **Chatbot Trợ lý AI Tra cứu Dữ liệu Nội bộ Read-only (`UC-33`, `AI-02`)** tại endpoint `POST /api/v1/ai/assistant/query` cho phép người dùng đã đăng nhập ở trạng thái `ACTIVE` (`TENANT`, `LANDLORD`, `ADMIN`) đặt câu hỏi bằng ngôn ngữ tự nhiên về dữ liệu thuộc phạm vi quyền hạn của mình và nhận câu trả lời tổng hợp từ Gemini AI kèm danh sách tham chiếu thực thể (`references[]`) đã được xác minh chéo.

Đồng thời, `#114` khởi tạo **khung module dùng chung `src/modules/ai/`** và bộ **`components` chuẩn hóa trong OpenAPI** để `#112` (`BE-P5-06` — `AI-01` Tìm phòng bằng ngôn ngữ tự nhiên) và `#113` (`BE-P5-07` — `MATCH-10` Giải thích tương hợp ở ghép) gắn trực tiếp vào mà không phát sinh xung đột kiến trúc.

### Ranh giới Tuyệt đối (Scope & Anti-Conflict)
- **Read-only & Stateless:** Chỉ đọc dữ liệu PostgreSQL qua Prisma Singleton; không ghi/sửa/xóa bất kỳ bản ghi nào; không lưu lịch sử chat `history` vào CSDL.
- **Không chạm các module ngoài phạm vi:** Tuyệt đối không sửa `src/modules/roommates/**`, `src/modules/conversations/**`, `src/common/**`, `prisma/schema.prisma`, hay `package.json`.
- **Không over-engineer (`AGENTS.md §1.1`):** Không dùng vector DB, không tạo bảng embedding, không thêm dependency ngoài; tận dụng `GeminiAiClient` (`createDefaultGeminiClient`) và `AI_LIMITS` đã có từ `BE-P5-00`.
- **Mount tối giản trong `src/app.ts`:** Chỉ thêm 2 dòng (`import { aiRouter } from './modules/ai/ai.routes';` và `app.use('/api/v1/ai', aiRouter);`).

---

## 2. Đối chiếu Single Source of Truth (SSOT) trên `origin/staging` (`724e34e`)

### 2.1. Hạ tầng AI có sẵn từ `BE-P5-00`
- `src/infrastructure/ai/gemini.client.ts`:
  - `AiClient` interface: `generateText(options: AiGenerateOptions): Promise<string>` và `generateJson<T>(options: AiGenerateOptions): Promise<T>`.
  - `AiGenerateOptions`: `{ systemInstruction?: string; prompt: string; temperature?: number; maxOutputTokens?: number; timeoutMs?: number }`.
  - `GeminiAiClient`: tự đọc `getAiConfig()` (`GEMINI_API_KEY`, `GEMINI_MODEL`, `AI_TIMEOUT_MS`); khi thiếu key, timeout (`AbortError`), `429 RATE_LIMITED`, `5xx UPSTREAM_ERROR`, `EMPTY_RESPONSE`, `INVALID_JSON` hoặc bị block safety đều ném `AiServiceUnavailableError(reason, message, statusCode?)`.
  - `createDefaultGeminiClient(): AiClient` (export trong `gemini.client.ts`).
- `src/common/constants/ai.constants.ts`:
  - `DEFAULT_GEMINI_MODEL = 'gemini-2.5-flash'`
  - `AI_DEGRADED_STATUS = 'DEGRADED'`
  - `AI_LIMITS`: `MAX_QUESTION_LENGTH = 500`, `MAX_HISTORY_MESSAGES = 6`, `MAX_SEARCH_QUERY_LENGTH = 300`, `MAX_CONTEXT_RECORDS = 15`, `DEFAULT_TIMEOUT_MS = 8000`.
- `src/common/middleware/require-role.ts`:
  - `requireActiveUser`: xác thực Bearer JWT, tải `{ id, role, accountStatus, fullName }` từ DB; trả `401 UNAUTHORIZED` nếu thiếu/sai token và `403 ACCOUNT_LOCKED` nếu `accountStatus !== 'ACTIVE'`.
- `src/common/errors/api-error.ts` & `src/common/middleware/error-handler.ts`:
  - Chuẩn lỗi `ApiErrorResponse`: `{ success: false, code, message, errors?, traceId }`.
  - Chuẩn response thành công toàn repo: Controller trả trực tiếp DTO JSON qua `res.status(200).json(result)` (không bọc `{ success: true, data }`).

### 2.2. Đối chiếu `prisma/schema.prisma` (Zero DB Schema Drift)
Toàn bộ các model dùng để trích xuất context đã được xác minh trực tiếp trên `prisma/schema.prisma`:

| Model | Bảng PostgreSQL | Trường khóa & Quan hệ cần lưu ý | Trường nhạy cảm CẤM select |
|---|---|---|---|
| `User` | `users` | `id`, `fullName`, `role`, `accountStatus`, `hasBadDebt` | `passwordHash`, `email`, `phone`, `dateOfBirth`, `address`, `idCardNumber`, `idCardIssuedDate`, `idCardIssuedPlace`, `avatarCloudinaryPublicId` |
| `LandlordApplication` | `landlord_applications` | `id`, `userId`, `status`, `rejectionReason`, `submittedAt`, `reviewedAt` | `cccdFrontUrl`, `cccdBackUrl`, `ownershipProofUrl` |
| `Property` | `properties` | `id`, `landlordId`, `name`, `address`, `houseRules`, `status`, `createdAt` | — |
| `Room` | `rooms` | `id`, `propertyId`, `roomCode`, `floor`, `areaM2`, `maxOccupants`, `monthlyRent`, `depositRequired`, `electricityRate`, `waterRate`, `occupancyStatus`, `visibilityStatus`, `isArchived`, `adminLocked` | — |
| `ViewingAppointment` | `viewing_appointments` | `id`, `roomId`, `tenantId`, `status`, `selectedSlotId`, `note`, `rejectionReason`, `cancellationReason`, `createdAt` | `contactPhone` |
| `RentalRequest` | `rental_requests` | `id`, `roomId`, `tenantId`, `desiredStartDate`, `durationMonths`, `message`, `status`, `rejectionReason`, `reviewedAt`, `createdAt` | — |
| `Contract` | `contracts` | `id`, `roomId`, `tenantId`, `startDate`, `endDate`, `status`, `pendingMoveout`, `rentSnapshot`, `depositSnapshot`, `electricityRate`, `waterRate`, `depositCarried`, `holdExpiresAt`, `depositDeadlineAt`, `activatedAt`. **Lưu ý:** Không có `createdAt` (sort theo `activatedAt DESC NULLS LAST, startDate DESC`). | — |
| `ContractResident` | `contract_residents` | PK kép `(contractId, userId)`, `joinedAt`, `leftAt` (`leftAt === null` là đang ở cùng) | — |
| `Invoice` | `invoices` | `id`, `contractId`, `invoiceType`, `billingMonth`, `status`, `baseAmount`, `oldDebt`, `totalAmount`, `paidAmount`, `lateFee`, `isWaterEstimated`, `dueAt`, `issuedAt`, `paidAt`, `createdAt` | — |
| `InvoicePaymentProof` | `invoice_payment_proofs` | `id`, `invoiceId`, `submittedById`, `amountReported`, `confirmedAmount`, `status`, `submittedAt`, `reviewedAt`, `rejectionReason` | `proofUrl` (không cần nạp vào prompt) |
| `RenewalRequest` | `renewal_requests` | `id`, `contractId`, `requestedById`, `proposedEndDate`, `proposedRent`, `note`, `responseNote`, `status`, `acceptedAt`, `respondedAt`, `createdAt` | — |
| `TerminationNotice` | `termination_notices` | `id`, `contractId`, `requestedById`, `noticeDate`, `plannedMoveout`, `reason`, `isShortNotice`, `status`, `createdAt` | — |
| `Liquidation` | `liquidations` | `id`, `contractId`, `invoiceId`, `actualMoveout`, `depositCredit`, `finalBalance`, `status`, `targetRoomStatus`, `responseDeadline`, `unilateralReason`, `disputeReason`, `finalizedAt`, `createdAt` | `inspectionUrl`, `refundProofUrl`, `disputeEvidenceUrl` |
| `RepairTicket` | `repair_tickets` | `id`, `propertyId`, `roomId` (nullable cho khu vực chung), `createdById`, `billedInvoiceId`, `title`, `description`, `priority`, `status`, `resolutionPlan`, `repairCost`, `costBearer`, `scheduledAt`, `completedAt`, `closedAt`, `createdAt` | — |
| `Complaint` | `complaints` | `id`, `reporterId`, `targetUserId`, `targetRoomId`, `originTicketId`, `contractId`, `subject`, `reason`, `description`, `evidenceRequestMessage`, `evidenceNote`, `status`, `resolution`, `createdAt`, `updatedAt` | `evidenceUrl`, `extraEvidenceUrl` |
| `AuditLog` | `audit_logs` | `id`, `actorId`, `entityType`, `entityId`, `action`, `oldData` (`JsonB`), `newData` (`JsonB`), `createdAt`. Chỉ dùng cho `ADMIN` với `entityType = 'COMPLAINT'` & `entityId IN openComplaintIds`. | Cần lọc lớp 2 cho `oldData` / `newData` |

---

## 3. Kiến trúc Phân tầng & Khung Dùng chung (`src/modules/ai/`)

```text
Request (/api/v1/ai/assistant/query)
  ──► ai.routes.ts (requireActiveUser → createAiRateLimitMiddleware → controller; chừa slot cho BE-P5-06 & BE-P5-07)
        ──► assistant.controller.ts (validate Zod .strict(), gọi Service, trả HTTP 200 JSON + Cache-Control: no-store)
              ──► assistant.service.ts (Multi-intent classification, budget allocation <= 15 records, PII sanitizer, Gemini call, reference cross-verification, degraded fallback — KHÔNG import prisma)
                    ├──► assistant.repository.ts (Prisma Singleton, scope-enforced queries cho TENANT / LANDLORD / ADMIN, explicit select allowlist)
                    └──► ai.shared.ts (AiStatus, createAiRateLimitMiddleware, resetAiRateLimiterForTest, resolveAiClient, PII sanitizer 2 lớp, prompt delimiter, safe JSON helpers)
                          ──► PostgreSQL & Gemini REST API
```

### Cấu trúc file trong `src/modules/ai/`
- `ai.shared.ts`:
  - `AiStatus = 'OK' | 'DEGRADED'` (khớp `AI_DEGRADED_STATUS`).
  - `resolveAiClient(injected?: AiClient): AiClient` (mặc định gọi `createDefaultGeminiClient()`).
  - `createAiRateLimitMiddleware(options?)` & `resetAiRateLimiterForTest()`: rate limiter in-memory dùng chung cho `#114`, `#112`, `#113` (mặc định `15` req/`60_000` ms theo key `user:${currentUser.id}`, fallback `ip:${req.ip}` cho route guest/`optionalAuth`; trả `429 RATE_LIMITED` + header `Retry-After`; tự dọn bucket hết hạn).
  - `sanitizePiiText(input: string): string` & `sanitizePiiDeep<T>(value: T): T` (che SĐT, email, CCCD 12 số và các key nhạy cảm đệ quy; giữ nguyên `Property.address` và `fullName`).
  - `wrapUntrustedUserInput(text: string): string` (ngăn prompt injection cơ bản bằng delimiter rõ ràng).
  - `parseAndValidateAiJson<T>(raw: unknown, schema: z.ZodType<T>): T | null`.
- `ai.routes.ts`:
  - Export `aiRouter = Router()`.
  - Mount `POST /assistant/query` (`requireActiveUser`, `createAiRateLimitMiddleware()`, `queryAssistantController`).
  - Ghi chú điểm mở rộng cho `#112` (`POST /room-search`) và `#113` (`POST /roommate-match-explanation`) dùng chung `createAiRateLimitMiddleware` và chuẩn `RateLimited` OpenAPI response.
- `assistant.types.ts`, `assistant.validation.ts`, `assistant.repository.ts`, `assistant.service.ts`, `assistant.controller.ts`, `index.ts`.
- `src/app.ts`: thêm `import { aiRouter } from './modules/ai/ai.routes';` và `app.use('/api/v1/ai', aiRouter);`.

---

## 4. Thiết kế Chi tiết 7 Quyết định Nghiệp vụ (Đã chốt `/grill-me` vòng 1)

### 4.1. Input Validation (`POST /api/v1/ai/assistant/query`)
- **Auth:** `requireActiveUser` (`TENANT | LANDLORD | ADMIN` với `accountStatus === 'ACTIVE'`). Thiếu/sai token → `401 UNAUTHORIZED`; `LOCKED`/`INACTIVE` → `403 ACCOUNT_LOCKED`.
- **Body schema (Zod `.strict()`):**
  - `question`: `string`, bắt buộc, `trim()`, độ dài `3..500` ký tự (`AI_LIMITS.MAX_QUESTION_LENGTH`).
  - `history`: tùy chọn, mảng tối đa `6` phần tử (`AI_LIMITS.MAX_HISTORY_MESSAGES`), mỗi phần tử:
    - `role`: `'user' | 'assistant'`
    - `content`: `string`, `trim()`, độ dài `1..500` ký tự.
- Lỗi validation hoặc field thừa → `400 VALIDATION_ERROR` với `errors` chi tiết.

### 4.2. Chiến lược Chọn Context Query-aware (`MAX_CONTEXT_RECORDS = 15`)
1. **Phân loại ý định (Intent Classifier dựa trên từ khóa tiếng Việt/không dấu trong `question`):**
   - `GREETING_OR_HELP`: câu chào hỏi, hỏi cách dùng hệ thống chung ("xin chào", "bạn làm được gì", "hướng dẫn", ...). Không cần ép dữ liệu nếu không có từ khóa tra cứu; vẫn giữ context rỗng hoặc tóm tắt nhẹ, hướng dẫn ngắn gọn (`foundRelevantData: false, references: []`).
   - `TENANT`:
     - `ROOM_SEARCH` ("tìm phòng", "phòng trống", "giá phòng", "thuê phòng", "khu vực", "tiện ích"): ưu tiên nạp `Room` công khai (`PUBLIC_ROOM_VISIBILITY_WHERE`), không nạp thừa hóa đơn/hợp đồng trừ khi có từ khóa liên quan.
     - `BILLING_INVOICE` ("hóa đơn", "tiền nhà", "tiền điện", "tiền nước", "công nợ", "nợ", "phạt", "trễ hạn", "thanh toán"): ưu tiên `Invoice` (kèm `oldDebt`, `lateFee`) + `Contract` liên quan.
     - `CONTRACT_LIFECYCLE` ("hợp đồng", "gia hạn", "trả phòng", "thanh lý", "cọc", "ở cùng"): ưu tiên `Contract` + `ContractResident` + `RenewalRequest`/`TerminationNotice`/`Liquidation`.
     - `REPAIR_COMPLAINT` ("sửa chữa", "sự cố", "hư hỏng", "khiếu nại", "tranh chấp"): ưu tiên `RepairTicket` + `Complaint`.
     - `VIEWING_RENTAL` ("lịch hẹn", "xem phòng", "yêu cầu thuê"): ưu tiên `ViewingAppointment` + `RentalRequest`.
     - `GENERAL`: phân bổ đều top bản ghi mới nhất từ các nhóm hợp đồng, hóa đơn chưa thanh toán, khiếu nại/sự cố mở, lịch hẹn/yêu cầu thuê.
   - `LANDLORD`:
     - `PROPERTY_ROOM` ("khu trọ", "phòng", "trống", "đang thuê", "bảo trì"): ưu tiên `Property` + `Room`.
     - `BILLING_VERIFICATION` ("hóa đơn", "chứng từ", "chờ duyệt", "thanh toán", "nợ"): ưu tiên `InvoicePaymentProof` (`PENDING`) + `Invoice`.
     - `CONTRACT_LIFECYCLE` ("hợp đồng", "gia hạn", "trả phòng", "thanh lý"): ưu tiên `Contract` + `RenewalRequest` + `TerminationNotice` + `Liquidation`.
     - `REPAIR_TICKET` ("sự cố", "sửa chữa"): ưu tiên `RepairTicket`.
     - `GENERAL`: phân bổ đều từ khu trọ/phòng, hóa đơn/chứng từ chờ duyệt, hợp đồng/gia hạn/trả phòng/thanh lý, phiếu sửa chữa.
   - `ADMIN`:
     - `PLATFORM_STATS` ("thống kê", "tổng quan", "số lượng", "tỷ lệ lấp đầy", "user", "phòng"): ưu tiên nạp 1 bản ghi tổng hợp `PlatformStats` (tương thích `admin-dashboard`, **không** có doanh thu tiền phòng riêng của Chủ trọ).
     - `LANDLORD_APPROVAL` ("duyệt chủ trọ", "đơn đăng ký", "chờ duyệt", "landlord"): ưu tiên `LandlordApplication` (`PENDING`).
     - `COMPLAINT_AUDIT` ("khiếu nại", "tranh chấp", "audit", "nhật ký"): ưu tiên `Complaint` (`OPEN_COMPLAINT_STATUSES`) + `AuditLog` (`entityType = 'COMPLAINT'` & `entityId IN openComplaintIds`).
     - `GENERAL`: nạp `PlatformStats` (1 record) + top `LandlordApplication` (`PENDING`) + top `Complaint` mở + top `AuditLog` của các khiếu nại mở đó.
2. **Quy tắc phân bổ Multi-intent & Ràng buộc cứng ngân sách (`<= 15` bản ghi):**
   - **Phân loại Multi-intent (`classifyAssistantIntents`):**
     - Khi câu hỏi khớp nhiều nhóm từ khóa cùng lúc (ví dụ: *"Hợp đồng sắp hết hạn chưa và tháng này còn hóa đơn nào chưa trả?"*), hệ thống chọn **1 intent chính (`primary`)** theo thứ tự ưu tiên từ khóa theo role (ví dụ ở `TENANT`: `BILLING_INVOICE` / `CONTRACT_LIFECYCLE` / `REPAIR_COMPLAINT` / `VIEWING_RENTAL` / `ROOM_SEARCH`), đồng thời ghi nhận các **intent phụ (`secondary`)** cùng khớp từ khóa.
     - **Phân bổ quota trong trần `15` bản ghi (`AI_LIMITS.MAX_CONTEXT_RECORDS`):**
       - Nếu chỉ có 1 intent khớp: toàn bộ ngân sách `<= 15` dành cho intent đó.
       - Nếu có thêm `1..2` intent phụ: dành sẵn **quota nhỏ (`2–3` bản ghi/intent phụ)** cho tối đa 2 intent phụ đầu tiên; phần ngân sách còn lại (`9–13` bản ghi) dành cho intent chính.
       - Khi gộp kết quả từ các nhóm, khử trùng lặp theo khóa `(type, id)` và cắt cứng ở `AI_LIMITS.MAX_CONTEXT_RECORDS = 15` để bảo đảm **intent chính lẫn intent phụ đều có mặt trong ngữ cảnh và tổng số bản ghi tuyệt đối `<= 15`**.

### 4.3. Phạm vi Dữ liệu Chi tiết theo 3 Role (Authorization & Isolation)

#### A. `TENANT` (bao gồm Chủ hợp đồng & Người ở cùng `ContractResident` `leftAt IS NULL`)
- **Hợp đồng (`Contract`):** `tenantId === userId` HOẶC `contractResidents: { some: { userId, leftAt: null } }`. Tập ID này gọi là `myContractIds`; tập `roomId` của các hợp đồng đang `ACTIVE | LIQUIDATING` gọi là `myActiveRoomIds`, tập `propertyId` tương ứng gọi là `myActivePropertyIds`.
- **Hóa đơn (`Invoice`):** `contractId IN myContractIds` (gồm `totalAmount`, `paidAmount`, `oldDebt`, `lateFee`, `status`, `dueAt`, `billingMonth`).
- **Khiếu nại (`Complaint`):** `reporterId === userId` HOẶC `contractId IN myContractIds`.
- **Lịch hẹn (`ViewingAppointment`) & Yêu cầu thuê (`RentalRequest`):** `tenantId === userId`.
- **Phiếu sửa chữa (`RepairTicket`):**
  - **Chốt Gate #1 (Q1):** `TENANT` **chỉ** thấy `RepairTicket` có:
    - `createdById === userId`
    - HOẶC `roomId IN myActiveRoomIds` (thuộc hợp đồng đang `ACTIVE | LIQUIDATING`)
    - HOẶC (`roomId === null` AND `propertyId IN myActivePropertyIds`) (sự cố khu vực chung của khu trọ đang có hợp đồng `ACTIVE | LIQUIDATING`).
  - **Không** mở rộng sang hợp đồng `TERMINATED` hoặc `EXPIRED`; **chặn triệt để** sự cố phòng riêng của người thuê khác (`roomId !== null` và không thuộc `myActiveRoomIds`).
- **Phòng công khai (`Room`):** Chỉ query với `PUBLIC_ROOM_VISIBILITY_WHERE` khi intent là `ROOM_SEARCH`.
- **Cấm tuyệt đối:** `AuditLog`, hợp đồng/hóa đơn của người khác, CCCD.

#### B. `LANDLORD`
- **Khu trọ (`Property`) & Phòng (`Room`):** `Property.landlordId === userId`.
- **Hợp đồng (`Contract`), Hóa đơn (`Invoice`), Chứng từ thanh toán (`InvoicePaymentProof` chờ duyệt), Gia hạn (`RenewalRequest`), Trả phòng (`TerminationNotice`), Thanh lý (`Liquidation`), Sự cố (`RepairTicket`):** chỉ thuộc các `Property` có `landlordId === userId`.
- **Cấm tuyệt đối:** `AuditLog`, dữ liệu chủ trọ khác, hồ sơ ở ghép người khác, CCCD người thuê.

#### C. `ADMIN`
- **Thống kê tổng quan vận hành (`PlatformStats`):** đếm `totalUsers`, `activeTenants`, `approvedLandlords`, `lockedUsers`, `totalProperties`, `totalRooms`, `vacantRooms`, `rentedRooms`, `pendingLandlordVerifications`, `openComplaints`, `openRepairTickets` (tuyệt đối KHÔNG chứa doanh thu tiền phòng riêng của Chủ trọ).
- **`LandlordApplication`:** `status = 'PENDING'`.
- **`Complaint`:** `status IN OPEN_COMPLAINT_STATUSES` (`SUBMITTED | INVESTIGATING | NEED_MORE_INFO`).
- **`AuditLog`:** **CHỈ** `entityType = 'COMPLAINT'` (`AUDIT_ENTITY_TYPE.COMPLAINT`) AND `entityId IN openComplaintIds` (tập ID từ danh sách khiếu nại đang mở ở trên; nếu `openComplaintIds` rỗng thì không query `AuditLog`).
- **Cấm tuyệt đối:** hợp đồng/hóa đơn cá nhân hay doanh thu phòng riêng của Chủ trọ.

### 4.4. Che PII 2 Lớp & Anti-Hallucination
1. **Lớp 1 — Prisma `select` Allowlist:**
   - Mọi truy vấn trong `AssistantRepository` chỉ dùng `select` tường minh; cấm tuyệt đối `include` không kiểm soát hoặc `select: undefined`.
   - Loại bỏ hoàn toàn: `passwordHash`, `idCardNumber`, `idCardIssuedDate`, `idCardIssuedPlace`, `cccdFrontUrl`, `cccdBackUrl`, `ownershipProofUrl`, `phone`, `contactPhone`, `email`, `dateOfBirth`, `User.address`. Giữ `User.fullName` để hiển thị tự nhiên.
2. **Lớp 2 — Recursive Key & Regex Sanitizer (`ai.shared.ts`):**
   - Quét đệ quy mọi object/JSON (đặc biệt `AuditLog.oldData`, `AuditLog.newData`) trước khi serialize vào prompt để giữ nguyên ngữ cảnh xử lý khiếu nại cho Admin mà vẫn che PII:
     - Xóa/che mọi key khớp danh sách nhạy cảm (`passwordHash`, `password_hash`, `phone`, `contactPhone`, `contact_phone`, `email`, `idCardNumber`, `id_card_number`, `cccd`, `dateOfBirth`, `date_of_birth`, `token`, `secret`).
     - **Lưu ý quan trọng (Q3):** Tuyệt đối **KHÔNG** đưa `'address'` vào blocklist key đệ quy vô điều kiện trong `sanitizePiiDeep`, vì `Property.address` là địa chỉ công khai cần hiển thị cho người dùng/Admin; `User.address` đã được chặn triệt để ở Lớp 1 (Prisma `select` allowlist). `sanitizePiiDeep` phải giữ nguyên `Property.address` và `fullName` hiển thị tự nhiên.
     - Thay thế trong mọi chuỗi tự do (`description`, `note`, `reason`, `resolution`, `oldData`, `newData`):
       - Email → `[EMAIL_REDACTED]`
       - SĐT Việt Nam (`0\d{9,10}`, `\+84\d{9,10}`) → `[PHONE_REDACTED]`
       - CCCD 12 chữ số (`\b\d{12}\b`) → `[ID_REDACTED]`
3. **Xác minh chéo `references[]`:**
   - Service tạo `Map<string, ContextRecordMeta>` từ tập bản ghi hợp lệ đã query cho user (`key = "${type}:${id}"`).
   - Sau khi Gemini trả JSON `{ answer, foundRelevantData, references }`, backend lọc `references` chỉ giữ lại các phần tử có `(type, id)` tồn tại trong `Map` (và chuẩn hóa `label` nếu cần), loại bỏ mọi UUID giả/ngoài phạm vi.
4. **Phân biệt `No Hallucination` vs Chào hỏi/Hướng dẫn:**
   - Nếu câu hỏi là **tra cứu dữ liệu tài khoản/phòng** nhưng context rỗng hoặc Gemini xác định không có dữ liệu khớp (`foundRelevantData === false` và không phải `GREETING_OR_HELP`): backend ép trả đúng thông điệp chuẩn:
     `"Hệ thống không tìm thấy dữ liệu liên quan trong tài khoản của bạn"` với `foundRelevantData: false, references: []`.
   - Nếu là **câu chào hỏi / hỏi hướng dẫn sử dụng chung** (`GREETING_OR_HELP`): trả lời hướng dẫn ngắn gọn, không bịa số liệu, `foundRelevantData: false, references: []`.

### 4.5. Response Envelope & Graceful Degradation (`HTTP 200 OK`)
- **Thành công (`aiStatus: 'OK'`):**
  ```json
  {
    "aiStatus": "OK",
    "fallbackUsed": false,
    "answer": "Bạn hiện có 1 hóa đơn tháng 12/2026 chưa thanh toán...",
    "foundRelevantData": true,
    "references": [
      {
        "type": "INVOICE",
        "id": "550e8400-e29b-41d4-a716-446655440000",
        "label": "Hóa đơn tháng 12/2026 - Phòng P101"
      }
    ]
  }
  ```
- **Khi Gemini lỗi (`AiServiceUnavailableError` → `aiStatus: 'DEGRADED'`):**
  - Vẫn trả **`HTTP 200 OK`**, `fallbackUsed: true`, `foundRelevantData: false`, `references: []`, kèm `suggestedLinks` theo role:
    - `TENANT`: `/contracts`, `/invoices`, `/repair-tickets`, `/complaints`, `/rooms`
    - `LANDLORD`: `/landlord/properties`, `/landlord/contracts`, `/landlord/invoices`, `/landlord/repair-tickets`
    - `ADMIN`: `/admin/dashboard`, `/admin/landlord-verifications`, `/admin/complaints`
- **Headers bảo mật:** `Cache-Control: no-store`, `X-Content-Type-Options: nosniff`.

### 4.6. Rate Limiting Nội bộ Dùng chung (`src/modules/ai/ai.shared.ts`)
- **Mục tiêu:** Bảo vệ endpoint AI (`#114` và khung dùng chung cho `#112`, `#113`) khỏi spam và quá tải quota Gemini bằng rate limiter in-memory nhẹ, không cần thêm thư viện ngoài.
- **Thành phần export tại `src/modules/ai/ai.shared.ts` & `src/modules/ai/index.ts`:**
  - `createAiRateLimitMiddleware(options?: AiRateLimitOptions): RequestHandler`
  - `resetAiRateLimiterForTest(): void`
- **Cơ chế hoạt động:**
  - **Khóa định danh (Key):** ưu tiên `user:${res.locals.currentUser.id}` (khi chạy sau `requireActiveUser`); fallback `ip:${req.ip ?? 'unknown'}` cho các route guest / `optionalAuth` (như `#112` tìm phòng).
  - **Ngưỡng mặc định:** `15` requests / `60_000` ms (`1` phút) trên mỗi key; cho phép cấu hình `maxRequests`, `windowMs`, `enabled` qua `options` để linh hoạt theo endpoint hoặc test.
  - **Phản hồi khi vượt ngưỡng:** set HTTP header `Retry-After` (giá trị giây nguyên dương làm tròn lên `Math.ceil(retryAfterMs / 1000)`) và chuyển `new ApiError(429, 'RATE_LIMITED', 'Bạn đã gửi quá nhiều yêu cầu AI. Vui lòng thử lại sau.')` qua `next(error)` để `errorHandler` trả chuẩn `ApiErrorResponse` (`HTTP 429`).
  - **Quản lý bộ nhớ:** tự động dọn (sweep/cleanup) các bucket đã hết hạn định kỳ hoặc khi truy cập để tránh rò rỉ bộ nhớ.
  - **Thứ tự middleware trên `POST /api/v1/ai/assistant/query`:** `requireActiveUser` → `createAiRateLimitMiddleware()` → `queryAssistantController`.
  - **Hỗ trợ kiểm thử:** cung cấp `resetAiRateLimiterForTest()` để dọn sạch state giữa các test case chạy liên tiếp cùng 1 token mà không làm gãy suite test.

---

## 5. Tổng hợp 11 Quyết định Đã chốt Gate #1 (7 Vòng 1 + 4 Vòng 2)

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
