# [BE-P4-03] Complaints, Liquidation Disputes & 72h Repair Escalation Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Triển khai hoàn chỉnh phân hệ Quản lý Khiếu nại, Tranh chấp Thanh lý & Leo thang Sự cố quá 72 giờ (`UC-26`, `src/modules/complaints/`, 7 endpoints P0) cùng hàm dùng chung `hasOpenComplaintForContract(contractId, db?)` cho phân hệ Thanh lý (`BE-P4-07`), tuân thủ 100% 7 quyết định nghiệp vụ `Q1–Q7 = Option A` đã được Owner phê duyệt tại Cổng #1.

**Architecture:** Modular Monolith phân tầng chặt (`Routes → Controller → Service → Repository → Prisma Singleton → PostgreSQL`, kèm `complaint.validation.ts`, `complaint.upload.ts`, `complaint.mapper.ts`) đặt cô lập trong `src/modules/complaints/`. Mọi thao tác ghi trạng thái và chống trùng lặp đều khóa hàng bằng `SELECT ... FOR UPDATE` trong `prisma.$transaction`, upload ảnh Cloudinary thực hiện ngoài transaction có rollback khi lỗi DB, bảo toàn chứng cứ nhiều vòng qua `AuditLog` (`evidenceHistory[]`), và kiểm soát Anti-IDOR `404` + Privacy-by-Default trên mọi response.

**Tech Stack:** Express 5.3.0, TypeScript ~5.8 (CommonJS), Prisma Client 6.19.3, PostgreSQL, Zod 4.6.7, Multer 2.5.0 (`memoryStorage`), Cloudinary 2.11.0, Node.js 24 Native Test Runner (`node:test`, `node:assert/strict`, `node:http`, native `fetch` + `FormData`).

**Spec:** [docs/superpowers/specs/2026-12-05-complaints-disputes-design.md](../specs/2026-12-05-complaints-disputes-design.md)
**OpenAPI:** [docs/openapi/complaints.yaml](../../openapi/complaints.yaml)
**Status:** `Approved (Refine Final — 2026-12-05)`

## Global Constraints

- **Zero DB Schema Drift:** Tuyệt đối không sửa `prisma/schema.prisma`, không tạo migration mới, không chạy `prisma migrate dev` / `db push`. Không cài thêm bất kỳ dependency nào (`AGENTS.md`).
- **CommonJS & Prisma Singleton:** Giữ `"module": "CommonJS"`; chỉ dùng singleton `prisma` từ `src/infrastructure/database/prisma.ts`, không tạo `new PrismaClient()`.
- **Phân tầng sạch (`AGENTS.md §2.2`):** `complaint.service.ts` không import trực tiếp `prisma`; mọi truy vấn DB, transaction (`ComplaintRepository.withTransaction`), `SELECT ... FOR UPDATE`, `recordAuditLog`, `createNotificationsBatch` và `hasOpenComplaintForContract` đi qua `complaint.repository.ts`.
- **Cô lập chống xung đột PR:** Chỉ tạo file trong `src/modules/complaints/` và `tests/complaints/`; trong `src/app.ts` chỉ thêm 1 dòng `import { complaintRouter }` (theo thứ tự alphabet) và 1 dòng `app.use(complaintRouter);`. **Không sửa** `src/common/constants/*`, `src/common/utils/*`, PR #71 (`contract-renewals`), `BE-P4-04`, `BE-P4-07`, hay `BE-P4-08`.
- **7 Quyết định nghiệp vụ đã chốt (Gate #1 — `Q1–Q7 = Option A`):**
  - **Q1:** Bắt buộc ≥ 1/4 trường (`originTicketId`, `contractId`, `targetRoomId`, `targetUserId`); cấm truyền đồng thời `originTicketId` và `contractId` (`400`); suy diễn `targetRoomId`/`targetUserId` (+ gắn `contractId` hiện tại khi leo thang sự cố phòng riêng) và từ chối `400` nếu client gửi lệch; chống trùng `409 DUPLICATE_OPEN_COMPLAINT` qua `SELECT ... FOR UPDATE` (1 đơn mở/`originTicketId`, 1 đơn mở/`(reporterId, contractId, reason)`).
  - **Q2:** `originTicketId` (`OPEN` ≥ 72h): phòng riêng → `createdById` hoặc `contract.tenantId` / `CO_RESIDENT (leftAt IS NULL)` trên HĐ `ACTIVE | LIQUIDATING`; khu vực chung (`roomId == null`) → `createdById` hoặc cư dân `ACTIVE | LIQUIDATING` tại `propertyId`. `contractId`: chỉ `contract.tenantId` hoặc `property.landlordId` (`CO_RESIDENT` → `404`), mọi trạng thái trừ `DRAFT` (`422 INVALID_CONTRACT_STATUS`). `targetRoomId`/`targetUserId`: mọi `TENANT`/`LANDLORD` `ACTIVE`, chặn tự khiếu nại (`422`) & chặn khiếu nại `ADMIN` (`422`).
  - **Q3:** `reason` thuộc enum 6 mã `COMPLAINT_REASON_CODE`; ảnh `evidence` optional (0..1 ảnh ≤ 5MB, JPEG/PNG/WebP Magic Bytes) hỗ trợ cả `multipart/form-data` và `application/json`.
  - **Q4:** `PATCH /resolution` mở từ `SUBMITTED | INVESTIGATING | NEED_MORE_INFO`; `POST /evidence` mở cho `reporterId` & `targetUserId` khi đang mở (`SUBMITTED | INVESTIGATING | NEED_MORE_INFO`), bắt buộc ảnh hoặc `evidenceNote`, tự chuyển `NEED_MORE_INFO → INVESTIGATING`; giữ nguyên `evidenceUrl` gốc, không xóa `extraEvidenceUrl` cũ trên Cloudinary, ghi lịch sử vào `AuditLog` và trả `evidenceHistory[]` trên `GET /complaints/:complaintId`.
  - **Q5:** Dùng `requireRole(...)` chặn caller `LOCKED` (`403 ACCOUNT_LOCKED`), nhưng không chặn khi `targetUserId`/chủ phòng/chủ HĐ bị `LOCKED` (`BP-05`).
  - **Q6:** `hasOpenComplaintForContract(contractId, db?)` trả `true` khi tồn tại khiếu nại mở thỏa `contractId === contract.id` HOẶC (`contractId IS NULL` AND `targetRoomId === contract.roomId` AND `createdAt >= (contract.activatedAt ?? contract.startDate)` AND `reporterId` hoặc `targetUserId` thuộc `{ contract.tenantId } ∪ { contractResidents.userId }`), hỗ trợ optional `Prisma.TransactionClient`.
  - **Q7:** `UserSummary = { id, fullName, avatarUrl, role }` cho mọi vai trò (tuyệt đối không lộ `passwordHash`, `password_hash`, `email`, `phone`, CCCD). `POST /complaints` gửi `targetUserId` + toàn bộ `ADMIN` `ACTIVE`; `POST /evidence` gửi `handledById` (hoặc toàn bộ `ADMIN` `ACTIVE`) + bên còn lại; `PATCH /resolution` dùng `COMPLAINT_RESOLVED` / `COMPLAINT_REJECTED` gửi 2 bên và đính kèm ngữ cảnh `Liquidation DISPUTED` (nếu có) mà không tự sửa `Liquidation.status`.
- **Schema thực tế:** Chủ sở hữu khu trọ là **`Property.landlordId`** (không phải `ownerId`); `RepairTicket.roomId` có thể `null`; dùng hằng số cục bộ `COMPLAINT_EVIDENCE_SUBMITTED_AUDIT_ACTION = 'COMPLAINT_EVIDENCE_SUBMITTED'` trong `complaint.types.ts` để không đụng `src/common/constants/admin-complaint.constants.ts`.

## Review Focus

1. **TOCTOU & Race Condition khi leo thang 72h hoặc tạo trùng khiếu nại:** Hai request đồng thời leo thang cùng 1 `originTicketId` hoặc cùng `(reporterId, contractId, reason)` phải bị tuần tự hóa bằng `SELECT ... FOR UPDATE` trên `repair_tickets`/`contracts`, re-verify lại sau khóa, và nếu transaction lỗi sau khi upload ảnh thì ảnh vừa upload lên Cloudinary phải được xóa rollback → Pin bằng unit test rollback ở Task 3 và concurrent `Promise.all` PostgreSQL test ở Task 6.
2. **False-positive trong `hasOpenComplaintForContract(contractId, db?)` giữa hợp đồng cũ/mới & người lạ trên cùng `targetRoomId`:** Một khiếu nại mở không có `contractId` (nhưng có `targetRoomId`) do người thuê hợp đồng cũ hoặc người ngoài báo cáo tin đăng phòng tạo ra **tuyệt đối không** được khóa thanh lý đơn phương của hợp đồng hiện tại; ngược lại khiếu nại của `tenantId` hoặc `contractResident` của chính hợp đồng đó trong thời gian hiệu lực **phải** trả `true` → Pin bằng unit test ở Task 2 và live PostgreSQL test ở Task 6.
3. **Leo thang `RepairTicket` khu vực chung (`roomId = null`) & tránh gắn nhầm `contractId` của người thuê mới:** Khi `ticket.roomId === null`, `targetRoomId` phải là `null` (không được ép UUID), `contractId` là `null`, `targetUserId = ticket.property.landlordId`; khi `ticket.roomId !== null` và `createdById` đã thanh lý xong trong khi phòng đã có hợp đồng mới của người khác, chỉ tự gắn `contractId` nếu `actorId` là `tenantId` hoặc `ContractResident(leftAt IS NULL)` của hợp đồng `ACTIVE | LIQUIDATING` đó (ngược lại để `null`) → Pin bằng unit test ở Task 3 và integration test ở Task 6.
4. **Nộp bổ sung bằng chứng nhiều vòng làm mất `evidenceUrl` gốc hoặc xóa ảnh đối chất của bên kia:** Nộp lần 1 (ảnh A) rồi nộp lần 2 (chỉ `evidenceNote`, hoặc ảnh B từ bên kia) tuyệt đối không được ghi đè `evidenceUrl` ban đầu, không xóa ảnh A trên Cloudinary, giữ lại `extraEvidenceUrl` nếu lần 2 chỉ gửi text note, và `evidenceHistory[]` trả đầy đủ cả 2 vòng theo thứ tự thời gian tăng dần → Pin bằng unit test ở Task 4 và live PostgreSQL test ở Task 6.
5. **Multipart empty strings (`""`), sai `Content-Type` (`text/plain`), và tài khoản `targetUser` đang `LOCKED` (`BP-05`):** Form-data gửi `targetRoomId=""` không được gây lỗi UUID sai vô lý (chuẩn hóa về `undefined`); request gửi `Content-Type: text/plain` phải trả `415 UNSUPPORTED_MEDIA_TYPE`; user `ACTIVE` khiếu nại chủ trọ đang `LOCKED` phải thành công `201` trong khi caller `LOCKED` nhận `403 ACCOUNT_LOCKED` → Pin bằng unit test ở Task 1, HTTP API test ở Task 5 và DB test ở Task 6.

---

## File Structure

- Create: `src/modules/complaints/complaint.types.ts` — Hằng số cục bộ, DTO responses, inputs, raw DB row interfaces (explicit allowlist).
- Create: `src/modules/complaints/complaint.validation.ts` — Zod `.strict()` validators cho params, query và body của cả 7 endpoints.
- Create: `src/modules/complaints/complaint.upload.ts` — Middleware Multer `memoryStorage` (0..1 ảnh `evidence`, ≤ 5MB, MIME + Magic Bytes, JSON fallback, Content-Type guard) + helper upload/rollback Cloudinary.
- Create: `src/modules/complaints/complaint.mapper.ts` — Ánh xạ Entity + `AuditLog` sang `ComplaintListItemDTO`, `ComplaintDetailDTO`, `ComplaintEvidenceHistoryItemDTO`.
- Create: `src/modules/complaints/complaint.repository.ts` — Mọi truy vấn Prisma Singleton, `SELECT ... FOR UPDATE`, `withTransaction`, `recordAuditLog`, `createNotificationsBatch`, và `hasOpenComplaintForContract(contractId, db?)`.
- Create: `src/modules/complaints/complaint.service.ts` — Business logic cho cả 7 endpoints + `hasOpenComplaintForContract`.
- Create: `src/modules/complaints/complaint.controller.ts` — 7 Express handlers gọi validation + service, trả HTTP status chuẩn.
- Create: `src/modules/complaints/complaint.routes.ts` — Định nghĩa `complaintRouter` (4 user routes + 3 admin routes).
- Create: `src/modules/complaints/index.ts` — Public exports (`complaintRouter`, `ComplaintService`, `hasOpenComplaintForContract`).
- Modify: `src/app.ts` — Chỉ thêm import `complaintRouter` và `app.use(complaintRouter);`.
- Test: `tests/complaints/complaint.validation-upload.test.ts` — Unit tests cho validation + Multer/Magic Bytes + Cloudinary upload/rollback.
- Test: `tests/complaints/complaint.mapper-repository.test.ts` — Unit tests cho mapper (`evidenceHistory[]`, Privacy-by-Default) & `hasOpenComplaintForContract` query contract.
- Test: `tests/complaints/complaint.service.test.ts` — Unit tests phủ toàn bộ 7 nghiệp vụ service + static guard không import `prisma` trực tiếp.
- Test: `tests/complaints/complaint-api.test.ts` — HTTP mocked API tests cho cả 7 routes (Express + `node:http` + `fetch`).
- Test: `tests/complaints/complaint-db.integration.test.ts` — PostgreSQL Live-DB Integration tests với DB isolation guard `RENTMATE_COMPLAINT_TEST_DATABASE_URL`.

---

### Task 1: Types, Zod Validation & Optional Image Upload Middleware

**Files:**
- Create: `src/modules/complaints/complaint.types.ts`
- Create: `src/modules/complaints/complaint.validation.ts`
- Create: `src/modules/complaints/complaint.upload.ts`
- Test: `tests/complaints/complaint.validation-upload.test.ts`

**Interfaces:**
- Produces in `src/modules/complaints/complaint.types.ts`:
  - `COMPLAINT_EVIDENCE_SUBMITTED_AUDIT_ACTION = 'COMPLAINT_EVIDENCE_SUBMITTED' as const`
  - `PrismaDbClient = PrismaClient | Prisma.TransactionClient`
  - `CreateComplaintInput = { originTicketId?: string; contractId?: string; targetRoomId?: string; targetUserId?: string; reason: ComplaintReasonCode; subject: string; description: string }`
  - `ListComplaintsQuery = { status?: ComplaintStatus; contractId?: string; originTicketId?: string; keyword?: string; page: number; limit: number }`
  - `SubmitComplaintEvidenceInput = { evidenceNote?: string }`
  - `RequestComplaintEvidenceInput = { recipientUserId: string; message: string }`
  - `ResolveComplaintInput = { status: 'RESOLVED' | 'REJECTED'; resolution: string }`
  - `ComplaintUserSummaryDTO = { id: string; fullName: string; avatarUrl: string | null; role: string }`
  - `ComplaintEvidenceHistoryItemDTO = { type: 'EVIDENCE_REQUESTED' | 'EVIDENCE_SUBMITTED'; actorId: string | null; recipientUserId: string | null; message: string | null; evidenceUrl: string | null; createdAt: string }`
  - `ComplaintListItemDTO`, `ComplaintDetailDTO`, `PaginatedComplaintsDTO`, `UploadedComplaintEvidence = { secureUrl: string; publicId: string }`
  - Raw DB row interfaces (`ComplaintListRow`, `ComplaintDetailRow`, `ComplaintMutationRow`, `ComplaintEvidenceAuditRow`, `OriginTicketContextRow`, `ContractTargetRow`, `RoomTargetRow`, `UserTargetRow`).
- Produces in `src/modules/complaints/complaint.validation.ts`:
  - `validateComplaintId(complaintId: unknown): string`
  - `validateCreateComplaintBody(body: unknown): CreateComplaintInput`
  - `validateListComplaintsQuery(query: unknown): ListComplaintsQuery`
  - `validateSubmitComplaintEvidenceBody(body: unknown, hasFile: boolean): SubmitComplaintEvidenceInput`
  - `validateRequestComplaintEvidenceBody(body: unknown): RequestComplaintEvidenceInput`
  - `validateResolveComplaintBody(body: unknown): ResolveComplaintInput`
- Produces in `src/modules/complaints/complaint.upload.ts`:
  - `COMPLAINT_EVIDENCE_FIELD_NAME = 'evidence'`
  - `MAX_COMPLAINT_EVIDENCE_FILE_SIZE = 5 * 1024 * 1024`
  - `uploadOptionalComplaintEvidence(): RequestHandler` (chấp nhận `multipart/form-data` 0..1 ảnh `evidence` hoặc `application/json`, từ chối Content-Type lạ bằng `415 UNSUPPORTED_MEDIA_TYPE`, validate MIME + Magic Bytes, từ chối > 1 ảnh bằng `400 EVIDENCE_LIMIT_EXCEEDED`, sai field bằng `400 INVALID_FILE_UPLOAD`, > 5MB bằng `413 FILE_TOO_LARGE`)
  - `requireJsonContentType(): RequestHandler` (cho `POST /evidence-requests` & `PATCH /resolution` — từ chối body không phải `application/json` bằng `415 UNSUPPORTED_MEDIA_TYPE`)
  - `buildComplaintEvidencePublicId(complaintId: string, stage: 'initial' | 'extra', fileId?: string): string`
  - `uploadComplaintEvidenceToCloudinary(file: Express.Multer.File, params: { complaintId: string; stage: 'initial' | 'extra' }): Promise<UploadedComplaintEvidence>`
  - `cleanupUploadedComplaintEvidence(publicId: string | null | undefined): Promise<void>`

- [ ] **Step 1: Write failing unit tests in `tests/complaints/complaint.validation-upload.test.ts`**

Viết các test cases dùng `node:test` + `node:assert/strict` phủ:
- `validateComplaintId`: chấp nhận UUID chuẩn hóa lowercase; từ chối chuỗi không phải UUID (`400 VALIDATION_ERROR`).
- `validateCreateComplaintBody`:
  - Chấp nhận 4 nhánh hợp lệ (`originTicketId`, `contractId`, `targetRoomId`, `targetUserId`) và tự trim `subject` (5..150), `description` (10..2000), chuyển chuỗi rỗng `""` từ multipart thành `undefined`.
  - Từ chối thiếu cả 4 trường mục tiêu (`400 VALIDATION_ERROR`).
  - Từ chối truyền đồng thời `originTicketId` và `contractId` (`400 VALIDATION_ERROR`).
  - Từ chối `reason` ngoài 6 mã `COMPLAINT_REASON_CODE` (`400 VALIDATION_ERROR`).
  - Từ chối `subject` < 5 hoặc > 150 ký tự, `description` < 10 hoặc > 2000 ký tự, trường thừa (`.strict()`).
- `validateListComplaintsQuery`:
  - Mặc định `{ page: 1, limit: 20 }`; hỗ trợ alias `pageSize`, ưu tiên `limit` khi truyền cả hai.
  - Từ chối `?status=`, `?keyword=`, `?contractId=invalid`, `keyword > 100` ký tự, `limit > 50`, `page < 1` (`400 VALIDATION_ERROR`).
- `validateSubmitComplaintEvidenceBody`:
  - Chấp nhận chỉ có file (`hasFile = true`, body `{}`), chỉ có `evidenceNote` (5..2000 ký tự), hoặc cả hai.
  - Từ chối khi `hasFile = false` và không có `evidenceNote` (`400 VALIDATION_ERROR`), hoặc `evidenceNote` < 5 ký tự.
- `validateRequestComplaintEvidenceBody` & `validateResolveComplaintBody`:
  - Chấp nhận payload hợp lệ; từ chối `status: 'INVESTIGATING'` trong resolution, `message` < 10 hoặc > 1000, `resolution` < 10 hoặc > 2000, trường thừa.
- `uploadOptionalComplaintEvidence` & Cloudinary helpers:
  - Test qua mini Express app + `node:http`: `application/json` đi qua không lỗi; `multipart/form-data` không ảnh đi qua; `multipart/form-data` kèm 1 ảnh PNG hợp lệ (Magic Bytes `89 50 4E 47...`) gán `req.file`; file giả mạo MIME (`image/png` nhưng nội dung text) trả `415 UNSUPPORTED_MEDIA_TYPE`; file > 5MB trả `413 FILE_TOO_LARGE`; gửi 2 file `evidence` trả `400 EVIDENCE_LIMIT_EXCEEDED`; sai tên trường file (`file` thay vì `evidence`) trả `400 INVALID_FILE_UPLOAD`; `Content-Type: text/plain` trả `415 UNSUPPORTED_MEDIA_TYPE`.
  - `uploadComplaintEvidenceToCloudinary` sinh `publicId` đúng `rentmate/complaints/{complaintId}/initial_...` / `extra_...`, ném `502 CLOUDINARY_UPLOAD_FAILED` khi `mediaService.uploadStream` reject; `cleanupUploadedComplaintEvidence` không ném lỗi nếu `mediaService.deleteResource` reject hoặc trả `false`.

- [ ] **Step 2: Run test to verify it fails**

Run: `npx tsx --test tests/complaints/complaint.validation-upload.test.ts`
Expected: FAIL (cannot find module `../../src/modules/complaints/...`).

- [ ] **Step 3: Implement `complaint.types.ts`, `complaint.validation.ts`, and `complaint.upload.ts`**

- Reuse `COMPLAINT_REASON_CODE`, `COMPLAINT_STATUS` từ `../../common/constants/admin-complaint.constants`, `validateUploadedImageFile` từ `../../common/utils/cloudinary.util`, `mediaService` từ `../media/media.service`, và `ApiError` từ `../../common/errors/api-error`.
- Dùng `multer({ storage: multer.memoryStorage(), limits: { fileSize: MAX_COMPLAINT_EVIDENCE_FILE_SIZE } }).array(COMPLAINT_EVIDENCE_FIELD_NAME, 1)` (pattern `repair-ticket.upload.ts`) rồi gán `req.file = files[0]` để bắt chuẩn `LIMIT_UNEXPECTED_FILE` cho cả quá 1 file (`EVIDENCE_LIMIT_EXCEEDED`) lẫn sai tên trường (`INVALID_FILE_UPLOAD`).

- [ ] **Step 4: Run test to verify it passes**

Run: `npx tsx --test tests/complaints/complaint.validation-upload.test.ts`
Expected: PASS (0 failures).

- [ ] **Step 5: Commit**

```bash
git add src/modules/complaints/complaint.types.ts src/modules/complaints/complaint.validation.ts src/modules/complaints/complaint.upload.ts tests/complaints/complaint.validation-upload.test.ts
git commit -m "feat(complaints): add types, Zod validation, and optional evidence upload middleware"
```

---

### Task 2: Mapper & Repository Layer (kèm `hasOpenComplaintForContract`)

**Files:**
- Create: `src/modules/complaints/complaint.mapper.ts`
- Create: `src/modules/complaints/complaint.repository.ts`
- Test: `tests/complaints/complaint.mapper-repository.test.ts`

**Interfaces:**
- Consumes: Task 1 types, `prisma` singleton (`../../infrastructure/database/prisma`), `recordAuditLog`, `createNotificationsBatch`, constants từ `admin-complaint.constants.ts` & `phase3-status.ts`.
- Produces in `src/modules/complaints/complaint.mapper.ts`:
  - `mapComplaintListItem(row: ComplaintListRow): ComplaintListItemDTO`
  - `mapEvidenceHistory(logs: readonly ComplaintEvidenceAuditRow[]): ComplaintEvidenceHistoryItemDTO[]`
  - `mapComplaintDetail(row: ComplaintDetailRow, evidenceLogs: readonly ComplaintEvidenceAuditRow[]): ComplaintDetailDTO`
- Produces in `src/modules/complaints/complaint.repository.ts`:
  - `ComplaintRepository.withTransaction<T>(fn: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T>`
  - `ComplaintRepository.lockComplaintRow(tx, complaintId): Promise<boolean>`
  - `ComplaintRepository.lockRepairTicketRow(tx, ticketId): Promise<boolean>`
  - `ComplaintRepository.lockContractRow(tx, contractId): Promise<boolean>`
  - `ComplaintRepository.findOriginTicketContext(db, ticketId): Promise<OriginTicketContextRow | null>`
  - `ComplaintRepository.findResidentActiveOrLiquidatingContractForRoom(db, roomId, userId): Promise<{ id: string } | null>`
  - `ComplaintRepository.hasActiveOrLiquidatingResidencyForProperty(db, propertyId, userId): Promise<boolean>`
  - `ComplaintRepository.findContractTargetById(db, contractId): Promise<ContractTargetRow | null>`
  - `ComplaintRepository.findRoomTargetById(db, roomId): Promise<RoomTargetRow | null>`
  - `ComplaintRepository.findUserTargetById(db, userId): Promise<UserTargetRow | null>`
  - `ComplaintRepository.findActiveAdminIds(db): Promise<string[]>`
  - `ComplaintRepository.findOpenComplaintByOriginTicketId(db, originTicketId): Promise<{ id: string } | null>`
  - `ComplaintRepository.findOpenComplaintByContractReason(db, reporterId, contractId, reason): Promise<{ id: string } | null>`
  - `ComplaintRepository.createComplaint(tx, data): Promise<ComplaintDetailRow>`
  - `ComplaintRepository.findComplaintsPaginated(where, page, limit): Promise<{ items: ComplaintListRow[]; total: number }>`
  - `ComplaintRepository.findComplaintDetailById(db, complaintId, scopeWhere?): Promise<ComplaintDetailRow | null>`
  - `ComplaintRepository.findComplaintForMutation(db, complaintId): Promise<ComplaintMutationRow | null>`
  - `ComplaintRepository.updateComplaint(tx, complaintId, data): Promise<void>`
  - `ComplaintRepository.findEvidenceAuditLogs(db, complaintId): Promise<ComplaintEvidenceAuditRow[]>`
  - `ComplaintRepository.recordComplaintAudit(tx, input): Promise<void>`
  - `ComplaintRepository.createComplaintNotifications(tx, inputs): Promise<void>`
  - `ComplaintRepository.hasOpenComplaintForContract(contractId: string, db?: PrismaDbClient): Promise<boolean>` (Q6)

- [ ] **Step 1: Write failing tests in `tests/complaints/complaint.mapper-repository.test.ts`**

Viết các test cases phủ:
- `mapComplaintListItem` & `mapComplaintDetail`:
  - Map chính xác ISO date (`startDate`/`endDate` thành `YYYY-MM-DD`, timestamps thành ISO-8601), `hasEvidence` / `hasExtraEvidence`, `contract.liquidation`, nullable fields (`targetUser`, `targetRoom`, `originTicket`, `contract`, `handledBy`).
  - **Privacy-by-Default:** Xác minh object trả về chỉ gồm `{ id, fullName, avatarUrl, role }` trên mọi `UserSummary`, không chứa `passwordHash`, `password_hash`, `email`, `phone`, `idCardNumber` ngay cả khi mock row cố tình đính kèm field thừa.
- `mapEvidenceHistory`:
  - Sắp xếp tăng dần theo `createdAt ASC`, map đúng `COMPLAINT_EVIDENCE_REQUESTED` → `type: 'EVIDENCE_REQUESTED'` (`recipientUserId`, `message`, `evidenceUrl: null`) và `COMPLAINT_EVIDENCE_SUBMITTED` → `type: 'EVIDENCE_SUBMITTED'` (`actorId`, `recipientUserId: null`, `message: evidenceNote`, `evidenceUrl`).
- `ComplaintRepository.hasOpenComplaintForContract(contractId, mockDb)`:
  - Trả `false` ngay khi `contract.findUnique` trả `null` (không gọi `complaint.findFirst`).
  - Khi hợp đồng tồn tại: xác minh `where` truyền vào `db.complaint.findFirst` kiểm tra `status: { in: ['SUBMITTED', 'INVESTIGATING', 'NEED_MORE_INFO'] }`, nhánh 1 `{ contractId: contract.id }`, nhánh 2 `{ contractId: null, targetRoomId: contract.roomId, createdAt: { gte: activatedAt ?? startDate }, OR: [{ reporterId: { in: tenantPartyIds } }, { targetUserId: { in: tenantPartyIds } }] }`, và gộp đúng `contract.tenantId` + tất cả `contractResidents.userId` (fallback `startDate` khi `activatedAt === null`).

- [ ] **Step 2: Run test to verify it fails**

Run: `npx tsx --test tests/complaints/complaint.mapper-repository.test.ts`
Expected: FAIL (module not found).

- [ ] **Step 3: Implement `complaint.mapper.ts` and `complaint.repository.ts`**

- Dùng `USER_SUMMARY_SELECT = { id: true, fullName: true, avatarUrl: true, role: true } satisfies Prisma.UserSelect` xuyên suốt mọi query.
- Dùng Prisma tagged template `$queryRaw` cho `lockComplaintRow`, `lockRepairTicketRow`, `lockContractRow`.
- Dùng `recordAuditLog` và `createNotificationsBatch` trong transaction.

- [ ] **Step 4: Run test to verify it passes**

Run: `npx tsx --test tests/complaints/complaint.mapper-repository.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/modules/complaints/complaint.mapper.ts src/modules/complaints/complaint.repository.ts tests/complaints/complaint.mapper-repository.test.ts
git commit -m "feat(complaints): add mapper, repository, and hasOpenComplaintForContract helper"
```

---

### Task 3: Service Layer (Part 1) — `createComplaint`, `listComplaints`, `getComplaintDetail`

**Files:**
- Create: `src/modules/complaints/complaint.service.ts`
- Test: `tests/complaints/complaint.service.test.ts`

**Interfaces:**
- Consumes: Task 1 (`complaint.types.ts`, `complaint.upload.ts`), Task 2 (`ComplaintRepository`, `mapComplaintListItem`, `mapComplaintDetail`).
- Produces in `src/modules/complaints/complaint.service.ts`:
  - `ComplaintService.createComplaint(input: CreateComplaintInput, file: Express.Multer.File | undefined, currentUser: CurrentUser): Promise<ComplaintDetailDTO>`
  - `ComplaintService.listComplaints(query: ListComplaintsQuery, currentUser: CurrentUser): Promise<PaginatedComplaintsDTO>`
  - `ComplaintService.getComplaintDetail(complaintId: string, currentUser: CurrentUser): Promise<ComplaintDetailDTO>`
  - `ComplaintService.hasOpenComplaintForContract(contractId: string, db?: PrismaDbClient): Promise<boolean>`

- [ ] **Step 1: Write failing unit tests in `tests/complaints/complaint.service.test.ts`**

Dùng mock `ComplaintRepository` và mock `mediaService` (khôi phục trong `afterEach`) phủ:
- **Static architecture guard:** Đọc source `src/modules/complaints/complaint.service.ts` và assert **không** import `infrastructure/database/prisma`.
- **Nhánh `originTicketId` (Q1, Q2):**
  - `ticket.status === 'OPEN'` và `< 72h` (ví dụ `71h 59m`) → ném `422 REPAIR_ESCALATION_TOO_EARLY` và **không** upload Cloudinary.
  - `ticket.status !== 'OPEN'` (`IN_PROGRESS` / `CLOSED`) → ném `422 REPAIR_TICKET_NOT_ESCALATABLE`.
  - `ticket.status === 'OPEN'` và `>= 72h` cho sự cố phòng riêng → tự suy ra `targetRoomId = ticket.roomId`, `targetUserId = property.landlordId`, gắn `contractId` khi caller là cư dân `ACTIVE | LIQUIDATING` của phòng đó; nếu `createdById` không còn HĐ `ACTIVE | LIQUIDATING` tại phòng (ví dụ phòng đã có người thuê mới) → `contractId = null`.
  - Sự cố khu vực chung (`ticket.roomId === null`) `>= 72h` → thành công với `targetRoomId = null`, `contractId = null`, `targetUserId = property.landlordId`.
  - Client truyền `targetUserId` hoặc `targetRoomId` lệch với ticket → `400 VALIDATION_ERROR`.
  - Người ngoài hoặc `LANDLORD` gọi nhánh `originTicketId` → `404 REPAIR_TICKET_NOT_FOUND`.
  - Đã tồn tại khiếu nại mở cho cùng `originTicketId` → `409 DUPLICATE_OPEN_COMPLAINT`.
- **Nhánh `contractId` (Q1, Q2):**
  - `contract.tenantId` tạo → `targetUserId = property.landlordId`, `targetRoomId = contract.roomId`.
  - `property.landlordId` tạo → `targetUserId = contract.tenantId`, `targetRoomId = contract.roomId`.
  - `CO_RESIDENT` hoặc người ngoài → `404 CONTRACT_NOT_FOUND`.
  - Hợp đồng `DRAFT` → `422 INVALID_CONTRACT_STATUS`; hợp đồng `TERMINATED` / `LIQUIDATING` / `AWAITING_DEPOSIT` → thành công `201`.
  - Trùng `(reporterId, contractId, reason)` đang mở → `409 DUPLICATE_OPEN_COMPLAINT`; khác `reason` trên cùng hợp đồng → thành công.
- **Nhánh `targetRoomId` & `targetUserId` (Q2, Q5):**
  - `targetRoomId`: tự suy ra `targetUserId = room.property.landlordId`; chủ phòng tự khiếu nại phòng mình → `422 CANNOT_COMPLAINT_SELF`.
  - `targetUserId`: tự khiếu nại mình → `422 CANNOT_COMPLAINT_SELF`; khiếu nại `ADMIN` → `422 CANNOT_COMPLAINT_ADMIN`; khiếu nại user `LOCKED` (`BP-05`) → thành công `201`.
- **Upload + Rollback + AuditLog + Notification (Q3, Q7):**
  - Có ảnh `evidence`: upload ngoài transaction, DB transaction lỗi → gọi `mediaService.deleteResource(uploaded.publicId)` rollback và rethrow lỗi gốc.
  - Thành công: ghi `AuditLog` (`COMPLAINT_SUBMITTED`), gửi `Notification` (`COMPLAINT_SUBMITTED`) tới `targetUserId` + toàn bộ `ADMIN` `ACTIVE` (khử trùng lặp, không gửi cho chính `reporterId`).
- **`listComplaints` & `getComplaintDetail`:**
  - `ADMIN` xem toàn hệ thống (không bị giới hạn `OR` scope); `TENANT`/`LANDLORD` bị ràng buộc `OR` scope (`reporterId`, `targetUserId`, chủ `targetRoom`, `contract.tenantId`, chủ `contract.room`) + lọc `status`, `contractId`, `originTicketId`, `keyword`.
  - `getComplaintDetail` ngoài scope → `404 COMPLAINT_NOT_FOUND`.

- [ ] **Step 2: Run test to verify it fails**

Run: `npx tsx --test tests/complaints/complaint.service.test.ts`
Expected: FAIL (module not found).

- [ ] **Step 3: Implement Part 1 of `src/modules/complaints/complaint.service.ts`**

- Triển khai helper nội bộ chuẩn hóa UUID (`normalizeUuid`, `isSameUuid`), `formatNotificationTitle` (tối đa 160–200 code points), `buildComplaintReadScope(currentUser)`, pre-check trước upload và re-verify sau `FOR UPDATE` trong `ComplaintRepository.withTransaction`.

- [ ] **Step 4: Run test to verify it passes**

Run: `npx tsx --test tests/complaints/complaint.service.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/modules/complaints/complaint.service.ts tests/complaints/complaint.service.test.ts
git commit -m "feat(complaints): implement complaint creation, 72h escalation, list, and detail service"
```

---

### Task 4: Service Layer (Part 2) — `submitComplaintEvidence`, `investigateComplaint`, `requestComplaintEvidence`, `resolveComplaint`

**Files:**
- Modify: `src/modules/complaints/complaint.service.ts`
- Test: `tests/complaints/complaint.service.test.ts` (bổ sung suite workflow Admin & Evidence)

**Interfaces:**
- Produces additional methods on `ComplaintService`:
  - `ComplaintService.submitComplaintEvidence(complaintId: string, input: SubmitComplaintEvidenceInput, file: Express.Multer.File | undefined, currentUser: CurrentUser): Promise<ComplaintDetailDTO>`
  - `ComplaintService.investigateComplaint(complaintId: string, currentUser: CurrentUser): Promise<ComplaintDetailDTO>`
  - `ComplaintService.requestComplaintEvidence(complaintId: string, input: RequestComplaintEvidenceInput, currentUser: CurrentUser): Promise<ComplaintDetailDTO>`
  - `ComplaintService.resolveComplaint(complaintId: string, input: ResolveComplaintInput, currentUser: CurrentUser): Promise<ComplaintDetailDTO>`

- [ ] **Step 1: Add failing workflow unit tests to `tests/complaints/complaint.service.test.ts`**

Viết các test cases phủ:
- **`investigateComplaint`:**
  - `SUBMITTED → INVESTIGATING`, set `handledById = adminId`, ghi `AuditLog` (`COMPLAINT_INVESTIGATED`), gửi `Notification` (`COMPLAINT_INVESTIGATING`) cho `reporterId` & `targetUserId`.
  - Khi đang `INVESTIGATING` / `NEED_MORE_INFO` → `409 COMPLAINT_INVALID_STATUS`; khi `RESOLVED` / `REJECTED` → `409 COMPLAINT_ALREADY_CLOSED`; không tồn tại → `404 COMPLAINT_NOT_FOUND`.
- **`requestComplaintEvidence`:**
  - Hợp lệ từ `SUBMITTED | INVESTIGATING | NEED_MORE_INFO` → `NEED_MORE_INFO`, lưu `evidenceRequestMessage`, ghi `AuditLog` (`COMPLAINT_EVIDENCE_REQUESTED` kèm `recipientUserId` & `message`), gửi `Notification` (`COMPLAINT_EVIDENCE_REQUESTED`) đúng `recipientUserId`.
  - `recipientUserId` ngoài `{ reporterId, targetUserId }` → `422 INVALID_EVIDENCE_RECIPIENT`; khi đã đóng → `409 COMPLAINT_ALREADY_CLOSED`.
- **`submitComplaintEvidence` (Q4, Q7):**
  - Người ngoài `{ reporterId, targetUserId }` → `404 COMPLAINT_NOT_FOUND` (không upload Cloudinary).
  - Đã đóng (`RESOLVED`/`REJECTED`) → `409 COMPLAINT_ALREADY_CLOSED`.
  - Khi `NEED_MORE_INFO` → chuyển sang `INVESTIGATING`; khi `SUBMITTED` hoặc `INVESTIGATING` → giữ nguyên trạng thái.
  - **Không ghi đè `evidenceUrl` gốc**, **không gọi `deleteResource` lên `extraEvidenceUrl` cũ** khi nộp vòng 2; nếu chỉ nộp `evidenceNote` (không file) thì không xóa `extraEvidenceUrl` hiện có; nếu DB lỗi sau khi upload file mới → chỉ xóa file mới upload (rollback).
  - Ghi `AuditLog` (`COMPLAINT_EVIDENCE_SUBMITTED`); gửi `Notification` (`COMPLAINT_EVIDENCE_SUBMITTED`) cho `handledById` (nếu có, ngược lại toàn bộ `ADMIN` `ACTIVE`) + bên còn lại.
- **`resolveComplaint` (Q4, Q7):**
  - Hợp lệ từ cả `SUBMITTED`, `INVESTIGATING`, `NEED_MORE_INFO` sang `RESOLVED` hoặc `REJECTED`; đã đóng → `409 COMPLAINT_ALREADY_CLOSED`.
  - Ghi `AuditLog` (`AUDIT_ACTION.COMPLAINT_RESOLVED` với `newData.status = 'RESOLVED' | 'REJECTED'`).
  - Gửi `Notification` (`COMPLAINT_RESOLVED` khi `RESOLVED`, `COMPLAINT_REJECTED` khi `REJECTED`) cho cả `reporterId` và `targetUserId`.
  - Khi `contract.liquidation.status === 'DISPUTED'`: payload thông báo có `metadata.liquidationId`, `metadata.liquidationStatus === 'DISPUTED'`, `metadata.liquidationFollowUpRequired === true`, và không gọi bất kỳ thao tác sửa `Liquidation` nào.

- [ ] **Step 2: Run test to verify it fails**

Run: `npx tsx --test tests/complaints/complaint.service.test.ts`
Expected: FAIL (methods not implemented).

- [ ] **Step 3: Implement the 4 workflow methods in `src/modules/complaints/complaint.service.ts`**

- Khóa hàng `ComplaintRepository.lockComplaintRow(tx, complaintId)` ở đầu mỗi transaction và re-fetch `findComplaintForMutation(tx, complaintId)`.
- Cuối mỗi thao tác, trả về `mapComplaintDetail(detail, evidenceLogs)` đọc trong `tx` (đảm bảo phản hồi chứa ngay `evidenceHistory[]` vừa cập nhật).

- [ ] **Step 4: Run test to verify it passes**

Run: `npx tsx --test tests/complaints/complaint.service.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/modules/complaints/complaint.service.ts tests/complaints/complaint.service.test.ts
git commit -m "feat(complaints): implement evidence loop and admin investigation/resolution workflows"
```

---

### Task 5: Controller, Router, Module Barrel, `src/app.ts` Mount & HTTP Mocked API Tests

**Files:**
- Create: `src/modules/complaints/complaint.controller.ts`
- Create: `src/modules/complaints/complaint.routes.ts`
- Create: `src/modules/complaints/index.ts`
- Modify: `src/app.ts` (chỉ thêm 1 dòng import `complaintRouter` và 1 dòng `app.use(complaintRouter);`)
- Test: `tests/complaints/complaint-api.test.ts`

**Interfaces:**
- Consumes: `requireRole` (`../../common/middleware/require-role`), Task 1 validators & upload middlewares, Task 3–4 `ComplaintService`.
- Produces in `src/modules/complaints/index.ts`:
  - `export { complaintRouter } from './complaint.routes';`
  - `export { ComplaintService } from './complaint.service';`
  - `export const hasOpenComplaintForContract = ComplaintService.hasOpenComplaintForContract;`

- [ ] **Step 1: Write failing HTTP API tests in `tests/complaints/complaint-api.test.ts`**

Dùng Express `app` + `http.createServer(app)` + native `fetch` + `FormData`/`Blob` (pattern `tests/repair-tickets/repair-ticket-api.test.ts`, mock `prisma.user.findUnique` cho `requireRole` và mock `ComplaintService` / `mediaService`) phủ toàn bộ 7 endpoints:
- Auth & RBAC:
  - Thiếu/sai Bearer token → `401 UNAUTHORIZED`.
  - Caller `accountStatus = 'LOCKED'` → `403 ACCOUNT_LOCKED` trên cả 7 endpoints.
  - `ADMIN` gọi `POST /api/v1/complaints` hoặc `POST /api/v1/complaints/:id/evidence` → `403 FORBIDDEN`.
  - `TENANT` / `LANDLORD` gọi `/api/v1/admin/complaints/:id/{investigate,evidence-requests,resolution}` → `403 FORBIDDEN`.
- Happy paths & Validation HTTP:
  - `POST /api/v1/complaints` cả `application/json` lẫn `multipart/form-data` (kèm ảnh PNG Magic Bytes hợp lệ) → `201 Created`; file giả mạo Magic Bytes → `415 UNSUPPORTED_MEDIA_TYPE`; gửi 2 ảnh → `400 EVIDENCE_LIMIT_EXCEEDED`; > 5MB → `413 FILE_TOO_LARGE`.
  - `GET /api/v1/complaints` với `status`, `contractId`, `originTicketId`, `keyword`, `page`, `limit` → `200 OK`; `?keyword=` → `400 VALIDATION_ERROR`.
  - `GET /api/v1/complaints/:complaintId` → `200 OK`, xác minh JSON string không chứa `"passwordHash"` hay `"password_hash"`.
  - `POST /api/v1/complaints/:complaintId/evidence` cả JSON (`evidenceNote`) và multipart (ảnh + note) → `200 OK`; thiếu cả ảnh lẫn note → `400 VALIDATION_ERROR`.
  - `PATCH /api/v1/admin/complaints/:complaintId/investigate` → `200 OK`.
  - `POST /api/v1/admin/complaints/:complaintId/evidence-requests` → `200 OK`; non-JSON `text/plain` → `415 UNSUPPORTED_MEDIA_TYPE`.
  - `PATCH /api/v1/admin/complaints/:complaintId/resolution` → `200 OK`; invalid status → `400 VALIDATION_ERROR`.
- Error propagation: `404 COMPLAINT_NOT_FOUND`, `409 DUPLICATE_OPEN_COMPLAINT`, `409 COMPLAINT_ALREADY_CLOSED`, `422 REPAIR_ESCALATION_TOO_EARLY`, `422 INVALID_EVIDENCE_RECIPIENT`, `502 CLOUDINARY_UPLOAD_FAILED` trả đúng envelope `{ success: false, code, message, traceId }`.

- [ ] **Step 2: Run test to verify it fails**

Run: `npx tsx --test tests/complaints/complaint-api.test.ts`
Expected: FAIL (404 route not mounted / module not found).

- [ ] **Step 3: Implement `complaint.controller.ts`, `complaint.routes.ts`, `index.ts`, and mount in `src/app.ts`**

- Routes đăng ký chính xác:
  - `POST /api/v1/complaints` — `requireRole('TENANT', 'LANDLORD')`, `uploadOptionalComplaintEvidence()`, `ComplaintController.createComplaint`
  - `GET /api/v1/complaints` — `requireRole('TENANT', 'LANDLORD', 'ADMIN')`, `ComplaintController.listComplaints`
  - `GET /api/v1/complaints/:complaintId` — `requireRole('TENANT', 'LANDLORD', 'ADMIN')`, `ComplaintController.getComplaintDetail`
  - `POST /api/v1/complaints/:complaintId/evidence` — `requireRole('TENANT', 'LANDLORD')`, `uploadOptionalComplaintEvidence()`, `ComplaintController.submitComplaintEvidence`
  - `PATCH /api/v1/admin/complaints/:complaintId/investigate` — `requireRole('ADMIN')`, `ComplaintController.investigateComplaint`
  - `POST /api/v1/admin/complaints/:complaintId/evidence-requests` — `requireRole('ADMIN')`, `requireJsonContentType()`, `ComplaintController.requestComplaintEvidence`
  - `PATCH /api/v1/admin/complaints/:complaintId/resolution` — `requireRole('ADMIN')`, `requireJsonContentType()`, `ComplaintController.resolveComplaint`
- Tại `src/app.ts`: chỉ thêm 1 dòng `import { complaintRouter } from './modules/complaints/complaint.routes';` và 1 dòng `app.use(complaintRouter);` (không sửa bất kỳ dòng nào khác).

- [ ] **Step 4: Run test to verify it passes**

Run: `npx tsx --test tests/complaints/complaint-api.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/modules/complaints/complaint.controller.ts src/modules/complaints/complaint.routes.ts src/modules/complaints/index.ts src/app.ts tests/complaints/complaint-api.test.ts
git commit -m "feat(complaints): wire controller, router, barrel export, and HTTP API tests"
```

---

### Task 6: PostgreSQL Live-DB Integration Tests & Full Verification Gate

**Files:**
- Test: `tests/complaints/complaint-db.integration.test.ts`

**Interfaces:**
- Consumes: `src/app.ts`, `src/infrastructure/database/prisma.ts`, `hasOpenComplaintForContract` từ `src/modules/complaints/index.ts`, `mediaService` (stubbed in-test cho Cloudinary upload/delete verification).
- **DB Isolation Guard bắt buộc (theo chuẩn `tests/repair-tickets/repair-ticket-db.integration.test.ts`):**
  - Biến môi trường chuyên biệt: **`RENTMATE_COMPLAINT_TEST_DATABASE_URL`**.
  - Regex kiểm tra tên DB test: **`/(?:_test|-test|^test)/i`**.
  - Bắt buộc từ chối (skip an toàn kèm thông báo rõ) nếu:
    1. `RENTMATE_COMPLAINT_TEST_DATABASE_URL` chưa được thiết lập; HOẶC
    2. Tên DB không khớp `/(?:_test|-test|^test)/i`; HOẶC
    3. Trùng URL hoặc trùng tên DB với `process.env.DATABASE_URL` (chống đụng `rentmate_dev`).
  - Sau khi pass guard mới gán `process.env.DATABASE_URL = rawTestDbUrl`, dynamic `import('../../src/app')` và `import('../../src/infrastructure/database/prisma')`, verify `SELECT current_database()`, và cleanup đầy đủ bản ghi test (`Notification`, `AuditLog`, `Complaint`, `Liquidation`, `Invoice`, `RepairTicket`, `ContractResident`, `Contract`, `Room`, `Property`, `User`) trong `after()` theo đúng thứ tự khóa ngoại `ON DELETE RESTRICT` + khôi phục `process.env.DATABASE_URL`.

- [ ] **Step 1: Write PostgreSQL E2E Integration Tests in `tests/complaints/complaint-db.integration.test.ts`**

Viết các kịch bản E2E chạy thật trên PostgreSQL:
1. **Leo thang sự cố 72h (`originTicketId`):**
   - `RepairTicket` `OPEN` tạo cách đây 24h → `POST /api/v1/complaints` trả `422 REPAIR_ESCALATION_TOO_EARLY` (0 bản ghi DB, 0 upload Cloudinary).
   - `RepairTicket` `OPEN` tạo cách đây 73h (phòng riêng) → `201 Created`, tự suy ra `targetRoomId`, `targetUserId = landlordId`, `contractId = activeContract.id`, ghi `AuditLog` (`COMPLAINT_SUBMITTED`) & `Notification` cho `landlord` và `admin`.
   - Gọi lại lần 2 (hoặc `Promise.all` đồng thời) trên cùng `originTicketId` → đúng 1 request `201` và 1 request `409 DUPLICATE_OPEN_COMPLAINT`.
   - `RepairTicket` khu vực chung (`roomId = null`) quá 72h → `201 Created` với `targetRoomId = null`, `contractId = null`.
2. **Tranh chấp hợp đồng, Anti-IDOR & `BP-05` (`LOCKED` target):**
   - Người ngoài gọi `GET /api/v1/complaints/:id` hoặc `POST /api/v1/complaints/:id/evidence` → `404 COMPLAINT_NOT_FOUND`.
   - `CO_RESIDENT` tạo khiếu nại nhánh `contractId` → `404 CONTRACT_NOT_FOUND`.
   - Tenant `ACTIVE` tạo khiếu nại nhắm vào Landlord đang `accountStatus = 'LOCKED'` → `201 Created` (`BP-05`); Landlord `LOCKED` gọi `GET /api/v1/complaints` → `403 ACCOUNT_LOCKED`.
   - Kiểm tra response JSON tuyệt đối không lộ `passwordHash`, `email`, `phone`, `idCardNumber`.
3. **Full Admin & Evidence Multi-Round Workflow + `Liquidation DISPUTED`:**
   - Tạo khiếu nại gắn `contractId` có `Liquidation.status = 'DISPUTED'` kèm ảnh ban đầu (`evidenceUrl = initialUrl`).
   - Admin gọi `PATCH /admin/complaints/:id/investigate` (`SUBMITTED → INVESTIGATING`, ghi `AuditLog` + `Notification`).
   - Admin gọi `POST /admin/complaints/:id/evidence-requests` sai `recipientUserId` → `422 INVALID_EVIDENCE_RECIPIENT`; gọi đúng `reporterId` → `200`, `status = 'NEED_MORE_INFO'`.
   - `reporterId` gọi `POST /complaints/:id/evidence` kèm ảnh bổ sung 1 (`extraUrl1`) + `evidenceNote` → `200`, `status = 'INVESTIGATING'`, `evidenceUrl` gốc không đổi.
   - `targetUserId` (Landlord) gọi `POST /complaints/:id/evidence` kèm ảnh bổ sung 2 (`extraUrl2`) → `200`, xác minh `deletedPublicIds` không chứa `extraUrl1`, `GET /complaints/:id` trả `evidenceHistory` có đủ 3 mục theo thứ tự tăng dần (`EVIDENCE_REQUESTED`, `EVIDENCE_SUBMITTED` #1, `EVIDENCE_SUBMITTED` #2).
   - Admin gọi `PATCH /admin/complaints/:id/resolution` (`RESOLVED`) → `200`, `AuditLog` (`COMPLAINT_RESOLVED`), `Notification` (`COMPLAINT_RESOLVED`) gửi đủ 2 bên có `metadata.liquidationStatus === 'DISPUTED'`, và `Liquidation.status` trong DB vẫn giữ nguyên `'DISPUTED'`.
   - Sau khi `RESOLVED`, gọi lại `POST /evidence` hoặc `PATCH /resolution` → `409 COMPLAINT_ALREADY_CLOSED`.
4. **Cloudinary Rollback thật trên lỗi DB:**
   - Upload thành công lên mock Cloudinary nhưng DB transaction fail (ví dụ kích hoạt lỗi trong tx hoặc duplicate race) → xác minh `deletedPublicIds` chứa đúng `publicId` vừa upload.
5. **Hàm dùng chung `hasOpenComplaintForContract(contractId, db?)` (Q6):**
   - Hợp đồng có khiếu nại mở gắn `contractId` (`SUBMITTED` / `INVESTIGATING` / `NEED_MORE_INFO`) → trả `true` (kể cả khi gọi trong `prisma.$transaction(async (tx) => hasOpenComplaintForContract(id, tx))`).
   - Sau khi Admin `RESOLVED` / `REJECTED` → trả `false`.
   - Hợp đồng mới `C2` trên cùng `roomId` với hợp đồng cũ `C1`:
     - Khiếu nại mở `contractId = null, targetRoomId = roomId` do người lạ (hoặc tenant cũ của `C1`) tạo → `hasOpenComplaintForContract(C2.id)` trả **`false`** (không false-positive!).
     - Khiếu nại mở `contractId = null, targetRoomId = roomId` do `tenantId` hoặc `CO_RESIDENT` của `C2` tạo sau `C2.activatedAt` → `hasOpenComplaintForContract(C2.id)` trả **`true`**.

- [ ] **Step 2: Run full Complaints test suite (Unit + HTTP + Live DB when env configured)**

Run:
```bash
npx tsx --test tests/complaints/*.test.ts
```
Và chạy kiểm thử có DB test (nếu máy có PostgreSQL test DB):
```bash
RENTMATE_COMPLAINT_TEST_DATABASE_URL="postgresql://.../rentmate_test" npx tsx --test tests/complaints/complaint-db.integration.test.ts
```
Expected: Tất cả tests PASS (0 failures).

- [ ] **Step 3: Run mandatory 5-command verification checklist (`AGENTS.md §4` & Issue #53)**

Run lần lượt:
```bash
npm run typecheck
npm run build
npm test
npm run db:check
git diff --check
git status -sb
```
Expected:
- `npm run typecheck`: 0 lỗi TypeScript.
- `npm run build`: biên dịch `dist/` thành công (exit code 0).
- `npm test`: toàn bộ unit + HTTP + integration tests của repo PASS.
- `npm run db:check`: kết nối PostgreSQL OK.
- `git diff --check`: 0 lỗi whitespace/conflict markers.
- `git status -sb`: không có file `.env`, `dist/`, `prisma/schema.prisma`, hay file ngoài phạm vi `src/modules/complaints/`, `src/app.ts`, `tests/complaints/`, `docs/`.

- [ ] **Step 4: Commit integration tests**

```bash
git add tests/complaints/complaint-db.integration.test.ts
git commit -m "test(complaints): add PostgreSQL live-DB integration tests with isolation guard"
```
