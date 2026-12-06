# Technical Design Specification: Quản lý Khiếu nại, Tranh chấp Thanh lý & Leo thang Sự cố 72h (UC-26 / BE-P4-03)

- **Mã Issue:** `UITRentMate/backend#53` (`[BE-P4-03] Quản lý Khiếu nại, Tranh chấp Thanh lý & Leo thang Sự cố 72h (UC-26)`)
- **Độ ưu tiên:** `P0`
- **Tác giả:** Feature Architect (đối chiếu quyết định Cổng #1 `Q1–Q7 = Option A` giữa Owner & Team Lead)
- **Ngày phê duyệt:** `2026-12-05`
- **Nhánh triển khai:** `feat/be-p4-03-complaints-disputes` (tách trực tiếp từ `origin/staging` commit `b3c747791fb27e91a13dbe82a00f8c4a988a2c7b`)
- **Module mục tiêu:** `src/modules/complaints/`
- **Đặc tả OpenAPI 3.1:** [docs/openapi/complaints.yaml](../../openapi/complaints.yaml)
- **Kế hoạch triển khai:** [docs/superpowers/plans/2026-12-05-complaints-disputes.md](../plans/2026-12-05-complaints-disputes.md)
- **Trạng thái:** **`Approved (Refine Final — 2026-12-05)`**

---

## 1. Mục tiêu Nghiệp vụ, Quyết định Cổng #1 & Phạm vi

Xây dựng phân hệ **Quản lý Khiếu nại, Tranh chấp Thanh lý & Leo thang Sự cố quá 72 giờ** (`UC-26`, `BP-08`, `BP-13`, `BR-04`, `BR-23`, `API-16 / COMP-01..05`) cho `UITRentMate/backend` gồm **7 endpoints** và **1 hàm giao tiếp dùng chung**:

| # | Phương thức | Endpoint | Đối tượng | Chức năng chính |
|---|---|---|---|---|
| 1 | `POST` | `/api/v1/complaints` | `TENANT` / `LANDLORD` (`ACTIVE`) | Tạo khiếu nại/tranh chấp (`originTicketId` quá 72h, `contractId`, `targetRoomId`, `targetUserId`), kèm ảnh bằng chứng qua Cloudinary (optional, 0..1 ảnh) |
| 2 | `GET` | `/api/v1/complaints` | Người liên quan / `ADMIN` | Danh sách khiếu nại theo phạm vi quyền (`status`, `contractId`, `originTicketId`, `keyword`, phân trang) |
| 3 | `GET` | `/api/v1/complaints/{complaintId}` | Người liên quan / `ADMIN` | Chi tiết khiếu nại, thông tin đối tượng liên quan, bằng chứng, lịch sử bổ sung chứng cứ (`evidenceHistory[]`) và kết luận xử lý |
| 4 | `POST` | `/api/v1/complaints/{complaintId}/evidence` | `reporterId` / `targetUserId` | Bổ sung ảnh và/hoặc giải trình (`extraEvidenceUrl`, `evidenceNote`), tự chuyển `NEED_MORE_INFO → INVESTIGATING` |
| 5 | `PATCH` | `/api/v1/admin/complaints/{complaintId}/investigate` | `ADMIN` | Tiếp nhận thụ lý (`SUBMITTED → INVESTIGATING`), gán `handledById`, ghi `AuditLog` + gửi `Notification` |
| 6 | `POST` | `/api/v1/admin/complaints/{complaintId}/evidence-requests` | `ADMIN` | Yêu cầu `reporterId` hoặc `targetUserId` bổ sung thông tin/bằng chứng (`→ NEED_MORE_INFO`), lưu `evidenceRequestMessage`, ghi `AuditLog` + gửi `Notification` |
| 7 | `PATCH` | `/api/v1/admin/complaints/{complaintId}/resolution` | `ADMIN` | Ra quyết định cuối (`SUBMITTED | INVESTIGATING | NEED_MORE_INFO → RESOLVED | REJECTED`), lưu `handledById` + `resolution`, ghi `AuditLog` + gửi `Notification` 2 bên (kèm ngữ cảnh `Liquidation DISPUTED` nếu có) |
| Shared | Function | `hasOpenComplaintForContract(contractId, db?)` | Nội bộ `BE-P4-07` (`liquidations/`) | Kiểm tra còn khiếu nại đang mở (`SUBMITTED | INVESTIGATING | NEED_MORE_INFO`) chặn thanh lý đơn phương |

### Quyết định nghiệp vụ đã chốt tại Cổng #1 (2026-12-05 — Toàn bộ `Q1–Q7 = Option A`)

| Mã | Quyết định chốt (Approved) |
|---|---|
| **Q1** | Bắt buộc có ít nhất 1/4 trường (`originTicketId`, `contractId`, `targetRoomId`, `targetUserId`); cấm truyền đồng thời `originTicketId` và `contractId` (`400`). Backend tự suy ra `targetRoomId`/`targetUserId` (từ chối `400` nếu client gửi lệch) và tự gắn `contractId` hiện tại khi leo thang sự cố phòng riêng. Chống trùng `409 DUPLICATE_OPEN_COMPLAINT` bằng `SELECT ... FOR UPDATE`: tối đa 1 khiếu nại mở theo `originTicketId` và tối đa 1 theo `(reporterId, contractId, reason)`. |
| **Q2** | `originTicketId` (`OPEN` ≥ 72h): phòng riêng → `createdById` hoặc `contract.tenantId` hoặc `CO_RESIDENT` (`leftAt IS NULL`) trên HĐ `ACTIVE | LIQUIDATING`; khu vực chung (`roomId == null`) → `createdById` hoặc cư dân `ACTIVE | LIQUIDATING` tại `propertyId`. `contractId`: chỉ `contract.tenantId` hoặc `property.landlordId` (`CO_RESIDENT` → `404`), mọi trạng thái trừ `DRAFT`. `targetRoomId`/`targetUserId`: mọi `TENANT`/`LANDLORD` `ACTIVE` (kể cả chưa có HĐ), chặn tự khiếu nại (`422`) & chặn khiếu nại `ADMIN` (`422`). |
| **Q3** | Validate `reason` chặt theo enum 6 mã `COMPLAINT_REASON_CODE`; ảnh `evidence` là **optional (0..1 ảnh)** cho mọi loại (hỗ trợ cả `multipart/form-data` và `application/json`). |
| **Q4** | `PATCH /resolution` mở cho cả `SUBMITTED | INVESTIGATING | NEED_MORE_INFO`; `POST /evidence` mở cho `reporterId` & `targetUserId` khi đang mở (`SUBMITTED | INVESTIGATING | NEED_MORE_INFO`), bắt buộc ảnh hoặc `evidenceNote`, tự chuyển `NEED_MORE_INFO → INVESTIGATING`. Giữ nguyên `evidenceUrl` gốc, **không xóa `extraEvidenceUrl` cũ trên Cloudinary**, ghi lịch sử mỗi vòng vào `AuditLog` và trả `evidenceHistory[]` trên `GET /complaints/{complaintId}`. |
| **Q5** | Giữ `requireRole(...)` chuẩn toàn repo chặn caller `LOCKED` (`403 ACCOUNT_LOCKED`), nhưng không chặn khi `targetUserId` / chủ phòng / chủ HĐ đang `LOCKED` để user `ACTIVE` vẫn khiếu nại được (`BP-05`). |
| **Q6** | `hasOpenComplaintForContract(contractId, db?)` trả `true` nếu tồn tại khiếu nại mở thỏa `contractId === contract.id` HOẶC (`contractId IS NULL` AND `targetRoomId === contract.roomId` AND `createdAt >= (contract.activatedAt ?? contract.startDate)` AND `reporterId` hoặc `targetUserId` thuộc `{ contract.tenantId } ∪ { contractResidents.userId }`), hỗ trợ optional `tx: Prisma.TransactionClient`. |
| **Q7** | `UserSummary = { id, fullName, avatarUrl, role }` đồng nhất mọi vai trò (ẩn `email`, `phone`, CCCD, `passwordHash`). `POST /complaints` gửi `Notification` tới `targetUserId` + toàn bộ `ADMIN` `ACTIVE`; `POST /evidence` gửi `handledById` (hoặc toàn bộ `ADMIN` `ACTIVE`) + bên còn lại; `PATCH /resolution` dùng `COMPLAINT_RESOLVED` / `COMPLAINT_REJECTED` gửi 2 bên và đính kèm ngữ cảnh `Liquidation DISPUTED` (nếu có) mà không tự sửa `Liquidation.status`. |

### Ngoài phạm vi (Out of Scope & Ranh giới chống xung đột)
- Thao tác khóa/mở tài khoản user, gửi cảnh cáo chính thức, khóa/mở kiểm duyệt phòng, tra cứu `/api/v1/admin/audit-logs` thuộc **`BE-P4-04` (`src/modules/admin/`)**.
- Luồng chỉnh sửa / chốt / tranh chấp / đơn phương thanh lý (`Liquidation`) thuộc **`BE-P4-07` (`src/modules/liquidations/`)**; `BE-P4-03` **không** tự thay đổi `Liquidation.status`.
- Thống kê `safetyMetrics.pendingComplaints` trên Dashboard Admin thuộc **`BE-P4-08` (`src/modules/admin-dashboard/`)**.
- Không chạm vào PR #71 (`src/modules/contract-renewals/*`, `docs/openapi/contract-renewals.yaml`), không sửa `prisma/schema.prisma`, không sửa `src/common/constants/*` hay `src/common/utils/*`, không cài thêm package ngoài (`AGENTS.md`).

---

## 2. Đối chiếu Single Source of Truth (SSOT) trên `origin/staging` (`b3c7477`)

### 2.1. Bảng dữ liệu & Index thực tế (`prisma/schema.prisma` + `20261202093700_phase4_shared_schema/migration.sql`)

| Model / Bảng | Cột & Index đã xác minh | Ghi chú kỹ thuật & Ràng buộc |
|---|---|---|
| `Complaint` (`complaints`) | `id (Uuid)`, `reporterId (Uuid)`, `targetUserId (Uuid?)`, `targetRoomId (Uuid?)`, `originTicketId (Uuid?)`, `contractId (Uuid?)`, `subject (VarChar(150), default 'Khiếu nại')`, `reason (VarChar(60))`, `description (Text?)`, `evidenceUrl (Text?)`, `evidenceRequestMessage (Text?)`, `extraEvidenceUrl (Text?)`, `evidenceNote (Text?)`, `status (VarChar(25))`, `handledById (Uuid?)`, `resolution (Text?)`, `createdAt`, `updatedAt`.<br>**Indexes:** `complaints_contract_id_status_idx (contract_id, status)`, `complaints_status_created_at_idx (status, created_at DESC)`. | 1. Chỉ có 1 cột scalar `extraEvidenceUrl` / `evidenceNote` / `evidenceRequestMessage` → bảo toàn chứng cứ nhiều vòng qua `AuditLog` + không xóa ảnh `extraEvidenceUrl` cũ trên Cloudinary (Q4).<br>2. Không có DB partial unique index → chống trùng lặp race condition bằng `SELECT ... FOR UPDATE` trên `repair_tickets` / `contracts` (Q1).<br>3. `evidence_url` đã `DROP NOT NULL`. |
| `RepairTicket` (`repair_tickets`) | `id`, `propertyId (Uuid)`, `roomId (Uuid?)`, `createdById (Uuid)`, `title`, `status (VarChar(28))`, `createdAt`, `property { id, landlordId }`, `room { id }`. | `roomId` có thể `NULL` (sự cố khu vực chung); chủ khu trọ là **`Property.landlordId`** (không phải `ownerId`). |
| `Contract` (`contracts`) | `id`, `roomId`, `tenantId`, `startDate (@db.Date)`, `endDate (@db.Date)`, `status (VarChar(32))`, `activatedAt (@db.Timestamptz?)`, `room { id, property { id, landlordId } }`, `contractResidents { userId, leftAt }`, `liquidation { id, status }`. | `ContractResident` lưu người ở cùng (`leftAt IS NULL` là đang cư trú). |
| `Liquidation` (`liquidations`) | `id`, `contractId (@unique)`, `status (VarChar(40))`. | Đọc qua quan hệ `contract.liquidation` để đính kèm ngữ cảnh `DISPUTED` vào `Notification` khi Admin giải quyết khiếu nại (Q7). |
| `User` (`users`) | `id`, `fullName`, `role`, `accountStatus`, `avatarUrl`. | **Bắt buộc explicit `select`:** chỉ select `{ id, fullName, avatarUrl, role }` (tuyệt đối không select `passwordHash`, `email`, `phone`, `idCardNumber`). |
| `AuditLog` (`audit_logs`) | `id`, `actorId?`, `entityType (VarChar(60))`, `entityId (Uuid)`, `action (VarChar(60))`, `oldData (JsonB?)`, `newData (JsonB?)`, `createdAt`.<br>Index `audit_logs_entity_type_entity_id_idx` hỗ trợ dựng `evidenceHistory[]` nhanh. | Ghi nguyên tử trong `$transaction` qua `recordAuditLog(tx, ...)` (`src/common/utils/audit-log.util.ts`). |
| `Notification` (`notifications`) | `id`, `recipientId`, `title (VarChar(200))`, `eventType (VarChar(40))`, `payload (JsonB?)`, `isRead`, `createdAt`. | Ghi nguyên tử trong `$transaction` qua `createNotification` / `createNotificationsBatch` (`src/common/utils/notification.util.ts`). |

### 2.2. Constants, Helpers & Middleware tái sử dụng

1. **`src/common/constants/admin-complaint.constants.ts`:**
   - `COMPLAINT_STATUS`, `OPEN_COMPLAINT_STATUSES`, `COMPLAINT_REASON_CODE`, `AUDIT_ENTITY_TYPE.COMPLAINT`, `AUDIT_ACTION` (`COMPLAINT_SUBMITTED`, `COMPLAINT_INVESTIGATED`, `COMPLAINT_EVIDENCE_REQUESTED`, `COMPLAINT_RESOLVED`).
   - Định nghĩa cục bộ `COMPLAINT_EVIDENCE_SUBMITTED_AUDIT_ACTION = 'COMPLAINT_EVIDENCE_SUBMITTED'` trong `src/modules/complaints/complaint.types.ts` (không sửa shared constants file để tránh conflict).
2. **`src/common/constants/phase3-status.ts`:**
   - `NOTIFICATION_EVENT_TYPE`: `COMPLAINT_SUBMITTED`, `COMPLAINT_INVESTIGATING`, `COMPLAINT_EVIDENCE_REQUESTED`, `COMPLAINT_EVIDENCE_SUBMITTED`, `COMPLAINT_RESOLVED`, `COMPLAINT_REJECTED` (đã map category `SYSTEM`).
   - `PHASE3_TIME_LIMITS_MS.REPAIR_ESCALATION_WAIT_MS = 72 * 60 * 60 * 1000`.
   - `CONTRACT_STATUS`, `REPAIR_TICKET_STATUS`.
3. **`src/common/constants/contract-lifecycle.constants.ts`:**
   - `LIQUIDATION_STATUS.DISPUTED`.
4. **`src/common/middleware/require-role.ts`:**
   - `requireRole('TENANT', 'LANDLORD')`, `requireRole('TENANT', 'LANDLORD', 'ADMIN')`, `requireRole('ADMIN')` — chặn `accountStatus !== 'ACTIVE'` bằng `403 ACCOUNT_LOCKED` (Q5).
5. **Upload & Cloudinary:**
   - Tái sử dụng `validateUploadedImageFile` (`src/common/utils/cloudinary.util.ts`) và `mediaService.uploadStream` / `mediaService.deleteResource` (`src/modules/media/media.service.ts`).
   - `publicId` format:
     - Ảnh ban đầu: `rentmate/complaints/${complaintId}/initial_${randomUUID()}`
     - Ảnh bổ sung: `rentmate/complaints/${complaintId}/extra_${randomUUID()}`

---

## 3. Kiến trúc Phân tầng & Ranh giới Module

Tuân thủ nghiêm ngặt `AGENTS.md §2.2`, `docs/folder_structure.md` và yêu cầu phân tầng của Issue #53:

```text
Request ──► complaint.routes.ts (requireRole + Multer optional image + Magic Bytes)
              ──► complaint.controller.ts (Zod validate params/query/body, gọi Service, trả HTTP JSON)
                    ──► complaint.service.ts (Business rules, 72h check, Anti-IDOR, State Machine, Cloudinary rollback, Tx orchestration)
                          ├──► complaint.repository.ts (Prisma Singleton, SELECT ... FOR UPDATE, explicit select, AuditLog, Notification, hasOpenComplaintForContract)
                          ├──► complaint.mapper.ts (DTO mapping, Privacy-by-Default, evidenceHistory từ AuditLog)
                          └──► complaint.upload.ts (Multer memoryStorage 0..1 ảnh `evidence`, 5MB, Magic Bytes, JSON fallback, Cloudinary upload/cleanup)
                                ──► PostgreSQL
```

### Cấu trúc file cô lập hoàn toàn
- `src/modules/complaints/`:
  - `complaint.types.ts`
  - `complaint.validation.ts`
  - `complaint.upload.ts`
  - `complaint.repository.ts`
  - `complaint.mapper.ts`
  - `complaint.service.ts`
  - `complaint.controller.ts`
  - `complaint.routes.ts`
  - `index.ts` (re-export `complaintRouter`, `ComplaintService`, `hasOpenComplaintForContract` để `BE-P4-07` import gọn gàng)
- `src/app.ts` — chỉ thêm 2 dòng (`import { complaintRouter } from './modules/complaints/complaint.routes';` theo thứ tự alphabet và `app.use(complaintRouter);`).
- `tests/complaints/` — bộ test đầy đủ (Unit Validation/Mapper/Upload, Service Unit Tests, HTTP API Mocked Tests, PostgreSQL Live-DB Integration Tests với guard `RENTMATE_COMPLAINT_TEST_DATABASE_URL`).
- **Quy tắc kiến trúc riêng của module `complaints`:** `complaint.service.ts` không import trực tiếp `prisma` (để cô lập tầng data access và dễ unit test); mọi truy vấn DB, transaction (`ComplaintRepository.withTransaction`) và `SELECT ... FOR UPDATE` đi qua `complaint.repository.ts`.

---

## 4. Thiết kế Logic Nghiệp vụ Chi tiết (Approved Refine Final)

### 4.1. Vòng đời Trạng thái (`Complaint` State Machine)

```text
  SUBMITTED ──(Admin PATCH /investigate)──► INVESTIGATING ◄──(Party POST /evidence khi NEED_MORE_INFO)── NEED_MORE_INFO
       │                                         │    ▲                                                       ▲
       │                                         │    └───────(Admin POST /evidence-requests)─────────────────┘
       │                                         │            (từ SUBMITTED | INVESTIGATING | NEED_MORE_INFO)
       │                                         ▼
       └──(Admin PATCH /resolution)─────────────► RESOLVED / REJECTED (Terminal — AuditLog + Notification 2 bên)
```

- **Trạng thái mở (`OPEN_COMPLAINT_STATUSES`):** `SUBMITTED`, `INVESTIGATING`, `NEED_MORE_INFO`.
- **Trạng thái kết thúc (Terminal):** `RESOLVED`, `REJECTED`. Mọi hành động thay đổi trạng thái hoặc nộp bằng chứng lên khiếu nại đã đóng đều trả `409 COMPLAINT_ALREADY_CLOSED`.
- **Concurrency:** Mọi thao tác mutate (`investigate`, `evidence-requests`, `evidence`, `resolution`) khóa hàng `SELECT id FROM complaints WHERE id = $1::uuid FOR UPDATE` trong transaction và re-check quyền & trạng thái sau khóa.

### 4.2. Tạo Khiếu nại (`POST /api/v1/complaints`)

1. **Auth & Role:** `requireRole('TENANT', 'LANDLORD')` (`ACTIVE`). `ADMIN` → `403 FORBIDDEN`. Tài khoản `LOCKED` → `403 ACCOUNT_LOCKED` (Q5).
2. **Content-Type & Upload (`complaint.upload.ts`):**
   - Hỗ trợ `multipart/form-data` (trường file `evidence`, `0..1` ảnh ≤ 5MB, JPEG/PNG/WebP xác thực MIME + Magic Bytes) HOẶC `application/json` (khi không kèm ảnh). Sai `Content-Type` (ví dụ `text/plain`) → `415 UNSUPPORTED_MEDIA_TYPE`. Gửi > 1 ảnh → `400 EVIDENCE_LIMIT_EXCEEDED`. Sai tên trường file → `400 INVALID_FILE_UPLOAD`.
3. **Validation (`complaint.validation.ts`):**
   - `reason`: enum chặt 6 mã `COMPLAINT_REASON_CODE` (Q3).
   - `subject`: `string`, sau `trim()` có độ dài `5..150` ký tự.
   - `description`: `string`, sau `trim()` có độ dài `10..2000` ký tự.
   - 4 khóa mục tiêu tùy chọn UUID: `originTicketId?`, `contractId?`, `targetRoomId?`, `targetUserId?` (chuỗi rỗng `""` trong multipart form-data được chuẩn hóa thành `undefined` trước khi validate UUID).
   - Phải có **ít nhất 1 trong 4 trường** (`400 VALIDATION_ERROR` nếu thiếu cả 4).
   - **Cấm truyền đồng thời** `originTicketId` và `contractId` (`400 VALIDATION_ERROR`) (Q1).
4. **4 Nhánh đối tượng, Suy diễn & Anti-IDOR (Q1, Q2, Q5):**
   - **Nhánh A — Leo thang `RepairTicket` (`originTicketId`):**
     - Chỉ `TENANT` có quyền hợp lệ (nếu `LANDLORD` gọi → `404 REPAIR_TICKET_NOT_FOUND`).
     - Nạp `RepairTicket` kèm `property { id, landlordId }`, `room { id }`. Không tồn tại → `404 REPAIR_TICKET_NOT_FOUND`.
     - Kiểm tra quyền cư trú hợp pháp:
       - Nếu `ticket.roomId !== null` (sự cố phòng riêng): hợp lệ nếu `actorId === ticket.createdById` HOẶC người gọi đang là `contract.tenantId` / `ContractResident(leftAt IS NULL)` của hợp đồng `ACTIVE | LIQUIDATING` tại `ticket.roomId`.
       - Nếu `ticket.roomId === null` (sự cố khu vực chung): hợp lệ nếu `actorId === ticket.createdById` HOẶC người gọi đang là `contract.tenantId` / `ContractResident(leftAt IS NULL)` của ít nhất 1 hợp đồng `ACTIVE | LIQUIDATING` tại `ticket.propertyId`.
       - Không thỏa → `404 REPAIR_TICKET_NOT_FOUND`.
     - Kiểm tra điều kiện **72 giờ (`BP-08`)**:
       - `ticket.status !== 'OPEN'` → `422 REPAIR_TICKET_NOT_ESCALATABLE`.
       - `now.getTime() - ticket.createdAt.getTime() < PHASE3_TIME_LIMITS_MS.REPAIR_ESCALATION_WAIT_MS` → **`422 REPAIR_ESCALATION_TOO_EARLY`**.
     - Suy diễn mục tiêu:
       - `resolvedTargetRoomId = ticket.roomId` (có thể `null` nếu khu vực chung).
       - `resolvedTargetUserId = ticket.property.landlordId`.
       - `resolvedContractId`: nếu `ticket.roomId !== null`, tìm hợp đồng `ACTIVE | LIQUIDATING` hiện tại của `ticket.roomId` mà `actorId` là `tenantId` hoặc `ContractResident(leftAt IS NULL)` (nếu không có, ví dụ `createdById` đã thanh lý xong, đặt `null` để không gắn nhầm hợp đồng của người thuê khác!).
       - Kiểm tra lệch input: nếu client truyền `targetRoomId` mà `ticket.roomId === null` hoặc không khớp `ticket.roomId`, HOẶC truyền `targetUserId` khác `ticket.property.landlordId` → `400 VALIDATION_ERROR`.
     - Chống trùng (trong transaction sau `SELECT id FROM repair_tickets WHERE id = $1::uuid FOR UPDATE`): nếu đã có `Complaint` với `originTicketId` và `status IN OPEN_COMPLAINT_STATUSES` → **`409 DUPLICATE_OPEN_COMPLAINT`**.
   - **Nhánh B — Tranh chấp Hợp đồng / Thanh lý (`contractId`):**
     - Nạp `Contract` kèm `room { id, property { landlordId } }`.
     - Chỉ cho phép `actorId === contract.tenantId` hoặc `actorId === contract.room.property.landlordId` (`CO_RESIDENT` và người ngoài → `404 CONTRACT_NOT_FOUND`).
     - Nếu `contract.status === 'DRAFT'` → `422 INVALID_CONTRACT_STATUS`. (Chấp nhận mọi trạng thái còn lại: `PENDING_TENANT_CONFIRMATION`, `AWAITING_DEPOSIT`, `DEPOSIT_CONFIRMED`, `ACTIVE`, `RENEWED`, `LIQUIDATING`, `TERMINATED`, `CANCELLED`, `EXPIRED`.)
     - Suy diễn mục tiêu:
       - `resolvedTargetRoomId = contract.roomId`.
       - `resolvedTargetUserId = (actorId === contract.tenantId) ? contract.room.property.landlordId : contract.tenantId`.
       - Nếu client truyền `targetRoomId` khác `resolvedTargetRoomId` hoặc `targetUserId` khác `resolvedTargetUserId` → `400 VALIDATION_ERROR`.
     - Chống trùng (trong transaction sau `SELECT id FROM contracts WHERE id = $1::uuid FOR UPDATE`): nếu đã có `Complaint` với `(reporterId: actorId, contractId: contract.id, reason: input.reason)` và `status IN OPEN_COMPLAINT_STATUSES` → **`409 DUPLICATE_OPEN_COMPLAINT`**.
   - **Nhánh C — Khiếu nại Phòng trọ (`targetRoomId`, không kèm `originTicketId`/`contractId`):**
     - Nạp `Room` kèm `property { landlordId }`. Không tồn tại → `404 ROOM_NOT_FOUND`.
     - `resolvedTargetRoomId = room.id`, `resolvedTargetUserId = room.property.landlordId`, `resolvedContractId = null`.
     - Nếu client truyền `targetUserId` khác `room.property.landlordId` → `400 VALIDATION_ERROR`.
     - Nếu `resolvedTargetUserId === actorId` → `422 CANNOT_COMPLAINT_SELF`.
   - **Nhánh D — Khiếu nại Người dùng (`targetUserId` đơn lẻ):**
     - Nếu `targetUserId === actorId` → `422 CANNOT_COMPLAINT_SELF`.
     - Nạp `User` (`{ id, role }`). Không tồn tại → `404 USER_NOT_FOUND`.
     - Nếu `targetUser.role === 'ADMIN'` → `422 CANNOT_COMPLAINT_ADMIN`.
     - **Không** chặn khi `targetUser.accountStatus === 'LOCKED'` (Q5 / `BP-05`).
5. **Upload Cloudinary & Transaction Nguyên tử:**
   - Pre-check toàn bộ điều kiện nghiệp vụ trước khi upload Cloudinary (không rác ảnh khi lỗi 400/404/409/422).
   - Nếu có file `evidence`: tạo trước `complaintId = randomUUID()`, upload `rentmate/complaints/${complaintId}/initial_${randomUUID()}` **ngoài** `$transaction`.
   - Trong `ComplaintRepository.withTransaction`:
     1. Khóa hàng gốc (`repair_tickets` cho nhánh A, `contracts` cho nhánh B) và **re-verify** điều kiện nghiệp vụ + chống trùng lặp sau khóa (chống TOCTOU).
     2. Tạo bản ghi `Complaint` với `status = COMPLAINT_STATUS.SUBMITTED`, `evidenceUrl = uploaded?.secureUrl ?? null`.
     3. Ghi `AuditLog`: `actorId = actorId`, `entityType = 'COMPLAINT'`, `entityId = complaint.id`, `action = 'COMPLAINT_SUBMITTED'`, `oldData = null`, `newData = { reason, subject, status: 'SUBMITTED', targetUserId, targetRoomId, originTicketId, contractId, hasEvidence }`.
     4. Gửi `Notification` (`COMPLAINT_SUBMITTED`) via `createNotificationsBatch` (khử trùng lặp theo `recipientId`, bỏ qua `actorId`) tới:
        - `resolvedTargetUserId` (nếu có) — `actionUrl: /complaints/${complaint.id}`.
        - Toàn bộ `User` có `role = 'ADMIN' AND accountStatus = 'ACTIVE'` — `actionUrl: /admin/complaints/${complaint.id}`.
   - Trong `catch`: nếu đã upload ảnh Cloudinary → gọi `cleanupUploadedComplaintEvidence(uploaded.publicId)` (an toàn không nuốt lỗi gốc) rồi rethrow lỗi.
   - Trả `201 Created` với `ComplaintDetailDTO`.

### 4.3. Danh sách & Chi tiết Khiếu nại (`GET /api/v1/complaints`, `GET /api/v1/complaints/{complaintId}`)

1. **Auth:** `requireRole('TENANT', 'LANDLORD', 'ADMIN')` (`ACTIVE`).
2. **Scope Anti-IDOR (`BR-04`):**
   - `ADMIN`: `{}` (xem toàn hệ thống).
   - `TENANT` / `LANDLORD`:
     ```ts
     {
       OR: [
         { reporterId: actorId },
         { targetUserId: actorId },
         { targetRoom: { property: { landlordId: actorId } } },
         {
           contract: {
             OR: [
               { tenantId: actorId },
               { room: { property: { landlordId: actorId } } },
             ],
           },
         },
       ],
     }
     ```
   - `GET /api/v1/complaints/{complaintId}`: không tìm thấy hoặc ngoài scope → **`404 COMPLAINT_NOT_FOUND`**.
3. **Bộ lọc & Phân trang (`GET /api/v1/complaints`):**
   - `status?` (`COMPLAINT_STATUS`), `contractId?` (UUID), `originTicketId?` (UUID), `keyword?` (1..100 ký tự sau `trim()`, từ chối chuỗi rỗng `?keyword=`, lọc `contains` `mode: 'insensitive'` trên `subject`, `description`, `reason`, `resolution`).
   - `page` (`1..10000`, default `1`), `limit` (`1..50`, default `20`), hỗ trợ alias `pageSize` (ưu tiên `limit` nếu truyền cả hai).
   - Sắp xếp: `orderBy: [{ createdAt: 'desc' }, { id: 'desc' }]`.
   - Response: `{ items, total, page, limit, totalPages }`.
4. **Dữ liệu trả về (Q4, Q7):**
   - `UserSummary`: `{ id, fullName, avatarUrl, role }` cho `reporter`, `targetUser`, `handledBy`.
   - `GET /api/v1/complaints/{complaintId}` nạp song song chi tiết `Complaint` và các bản ghi `AuditLog` (`entityType = 'COMPLAINT'`, `entityId = complaintId`, `action IN ['COMPLAINT_EVIDENCE_REQUESTED', 'COMPLAINT_EVIDENCE_SUBMITTED']`, `orderBy: [{ createdAt: 'asc' }, { id: 'asc' }]`) để dựng mảng `evidenceHistory[]`.

### 4.4. Bổ sung Bằng chứng (`POST /api/v1/complaints/{complaintId}/evidence`) — Q4, Q7

1. **Auth:** `requireRole('TENANT', 'LANDLORD')` (`ACTIVE`). `ADMIN` → `403 FORBIDDEN`.
2. **Input & Validation:**
   - Hỗ trợ `multipart/form-data` (0..1 ảnh `evidence` ≤ 5MB, JPEG/PNG/WebP Magic Bytes) hoặc `application/json`.
   - `evidenceNote?`: nếu có, sau `trim()` dài `5..2000` ký tự.
   - Bắt buộc có **ít nhất 1 trong 2**: file `evidence` HOẶC `evidenceNote` (`400 VALIDATION_ERROR` nếu thiếu cả 2).
3. **Pre-check Anti-IDOR & Trạng thái:**
   - Nạp `Complaint` theo `complaintId`. Nếu không tồn tại hoặc `actorId !== complaint.reporterId && actorId !== complaint.targetUserId` → **`404 COMPLAINT_NOT_FOUND`**.
   - Nếu `!OPEN_COMPLAINT_STATUSES.includes(complaint.status)` → **`409 COMPLAINT_ALREADY_CLOSED`**.
4. **Upload & Transaction:**
   - Nếu có file `evidence`: upload `rentmate/complaints/${complaintId}/extra_${randomUUID()}` **ngoài** transaction; nếu DB transaction lỗi → xóa ảnh vừa upload (rollback). **Tuyệt đối không xóa ảnh `extraEvidenceUrl` cũ trên Cloudinary và không ghi đè `evidenceUrl` gốc (Q4).**
   - Trong transaction:
     1. Khóa hàng `complaints FOR UPDATE`, re-check quyền & trạng thái chưa đóng (`409 COMPLAINT_ALREADY_CLOSED`).
     2. Tính trạng thái mới: `nextStatus = (complaint.status === 'NEED_MORE_INFO') ? 'INVESTIGATING' : complaint.status`.
     3. Cập nhật `Complaint`: `status: nextStatus`, `...(uploaded ? { extraEvidenceUrl: uploaded.secureUrl } : {})`, `...(input.evidenceNote !== undefined ? { evidenceNote: input.evidenceNote } : {})`.
     4. Ghi `AuditLog`: `actorId = actorId`, `entityType = 'COMPLAINT'`, `entityId = complaint.id`, `action = 'COMPLAINT_EVIDENCE_SUBMITTED'`, `oldData = { status: complaint.status, extraEvidenceUrl: complaint.extraEvidenceUrl, evidenceNote: complaint.evidenceNote }`, `newData = { status: nextStatus, submittedById: actorId, evidenceUrl: uploaded?.secureUrl ?? null, evidenceNote: input.evidenceNote ?? null }`.
     5. Gửi `Notification` (`COMPLAINT_EVIDENCE_SUBMITTED`, khử trùng lặp, bỏ qua `actorId`) tới:
        - `complaint.handledById` nếu đã có Admin thụ lý (ngược lại toàn bộ `ADMIN` `ACTIVE`).
        - Bên đối lập trong `{ reporterId, targetUserId }` (nếu khác `null` và khác `actorId`).
   - Trả `200 OK` với `ComplaintDetailDTO` mới nhất (kèm `evidenceHistory[]`).

### 4.5. Các Endpoint Xử lý của Admin (`/api/v1/admin/complaints/{complaintId}/*`)

1. **`PATCH /api/v1/admin/complaints/{complaintId}/investigate` (`requireRole('ADMIN')`):**
   - Trong transaction: khóa hàng `complaints FOR UPDATE`. Không tồn tại → `404 COMPLAINT_NOT_FOUND`.
   - Nếu `RESOLVED | REJECTED` → `409 COMPLAINT_ALREADY_CLOSED`.
   - Nếu `status !== 'SUBMITTED'` → `409 COMPLAINT_INVALID_STATUS`.
   - Cập nhật `status = 'INVESTIGATING'`, `handledById = adminId`.
   - Ghi `AuditLog` (`AUDIT_ACTION.COMPLAINT_INVESTIGATED`).
   - Gửi `Notification` (`COMPLAINT_INVESTIGATING`) cho `reporterId` và `targetUserId` (nếu có, khử trùng lặp).
   - Trả `200 OK` với `ComplaintDetailDTO`.

2. **`POST /api/v1/admin/complaints/{complaintId}/evidence-requests` (`requireRole('ADMIN')`):**
   - Body JSON bắt buộc (`application/json`, Zod `.strict()`): `{ recipientUserId: UUID, message: string (10..1000 ký tự sau trim) }`.
   - Trong transaction: khóa hàng `complaints FOR UPDATE`. Không tồn tại → `404 COMPLAINT_NOT_FOUND`.
   - Nếu `RESOLVED | REJECTED` → `409 COMPLAINT_ALREADY_CLOSED`.
   - Kiểm tra `recipientUserId`: phải bằng `complaint.reporterId` HOẶC (`complaint.targetUserId !== null && recipientUserId === complaint.targetUserId`); ngược lại → **`422 INVALID_EVIDENCE_RECIPIENT`**.
   - Cập nhật `status = 'NEED_MORE_INFO'`, `handledById = adminId`, `evidenceRequestMessage = input.message`.
   - Ghi `AuditLog` (`AUDIT_ACTION.COMPLAINT_EVIDENCE_REQUESTED`, `oldData = { status, evidenceRequestMessage, handledById }`, `newData = { status: 'NEED_MORE_INFO', recipientUserId, message: input.message, handledById: adminId }`).
   - Gửi `Notification` (`COMPLAINT_EVIDENCE_REQUESTED`) tới `recipientUserId`.
   - Trả `200 OK` với `ComplaintDetailDTO`.

3. **`PATCH /api/v1/admin/complaints/{complaintId}/resolution` (`requireRole('ADMIN')`):**
   - Body JSON bắt buộc (`application/json`, Zod `.strict()`): `{ status: 'RESOLVED' | 'REJECTED', resolution: string (10..2000 ký tự sau trim) }`.
   - Trong transaction: khóa hàng `complaints FOR UPDATE`. Không tồn tại → `404 COMPLAINT_NOT_FOUND`.
   - Nếu `RESOLVED | REJECTED` → `409 COMPLAINT_ALREADY_CLOSED`. (Cho phép từ cả `SUBMITTED | INVESTIGATING | NEED_MORE_INFO` theo Q4.)
   - Cập nhật `status = input.status`, `handledById = adminId`, `resolution = input.resolution`.
   - Ghi `AuditLog` (`AUDIT_ACTION.COMPLAINT_RESOLVED`, `oldData = { status, handledById, resolution }`, `newData = { status: input.status, handledById: adminId, resolution: input.resolution }`).
   - Xác định ngữ cảnh thanh lý `DISPUTED` (chỉ đọc, không sửa `Liquidation`): nếu `complaint.contract?.liquidation?.status === LIQUIDATION_STATUS.DISPUTED`, bổ sung ghi chú vào `content` thông báo và gắn `metadata: { complaintId, status: input.status, contractId, liquidationId: liquidation.id, liquidationStatus: 'DISPUTED', liquidationFollowUpRequired: true }`.
   - Gửi `Notification` (eventType = `COMPLAINT_RESOLVED` nếu `RESOLVED`, `COMPLAINT_REJECTED` nếu `REJECTED`) cho cả `reporterId` và `targetUserId` (nếu có, khử trùng lặp).
   - Trả `200 OK` với `ComplaintDetailDTO`.

### 4.6. Hàm Dùng Chung `hasOpenComplaintForContract(contractId, db?)` cho `BE-P4-07` (Q6)

```ts
export async function hasOpenComplaintForContract(
  contractId: string,
  db: PrismaDbClient = prisma,
): Promise<boolean>
```

1. Nạp `Contract` theo `contractId` (explicit `select`: `id`, `roomId`, `tenantId`, `startDate`, `activatedAt`, `contractResidents: { select: { userId: true } }`). Nếu không tồn tại → trả `false`.
2. Tính `contractEffectiveStart = contract.activatedAt ?? contract.startDate` và tập `tenantPartyIds = Array.from(new Set([contract.tenantId, ...contract.contractResidents.map((r) => r.userId)]))`.
3. Thực thi 1 truy vấn `db.complaint.findFirst`:
   ```ts
   where: {
     status: { in: [...OPEN_COMPLAINT_STATUSES] },
     OR: [
       { contractId: contract.id },
       {
         contractId: null,
         targetRoomId: contract.roomId,
         createdAt: { gte: contractEffectiveStart },
         OR: [
           { reporterId: { in: tenantPartyIds } },
           { targetUserId: { in: tenantPartyIds } },
         ],
       },
     ],
   },
   select: { id: true },
   ```
4. Trả về `Boolean(found)`.
5. Export trực tiếp từ `ComplaintRepository.hasOpenComplaintForContract`, `ComplaintService.hasOpenComplaintForContract` và named export `hasOpenComplaintForContract` tại `src/modules/complaints/index.ts`.

---

## 5. Ma trận Phân quyền, Anti-IDOR & Bảo mật (`security-review`)

| Endpoint | Middleware | `TENANT` (liên quan) | `LANDLORD` (liên quan) | Người ngoài (`TENANT`/`LANDLORD`) | `ADMIN` (`ACTIVE`) | Tài khoản `LOCKED` | Thiếu/sai JWT |
|---|---|---|---|---|---|---|---|
| `POST /api/v1/complaints` | `requireRole('TENANT', 'LANDLORD')` | `201` | `201` | `404` (nhánh `originTicketId`/`contractId`) | `403 FORBIDDEN` | `403 ACCOUNT_LOCKED` | `401` |
| `GET /api/v1/complaints` | `requireRole('TENANT', 'LANDLORD', 'ADMIN')` | `200` (scope) | `200` (scope) | `200` (scope riêng / rỗng) | `200` (toàn hệ thống) | `403 ACCOUNT_LOCKED` | `401` |
| `GET /api/v1/complaints/:complaintId` | `requireRole('TENANT', 'LANDLORD', 'ADMIN')` | `200` | `200` | `404 COMPLAINT_NOT_FOUND` | `200` | `403 ACCOUNT_LOCKED` | `401` |
| `POST /api/v1/complaints/:complaintId/evidence` | `requireRole('TENANT', 'LANDLORD')` | `200` (`reporterId`/`targetUserId`) | `200` (`reporterId`/`targetUserId`) | `404 COMPLAINT_NOT_FOUND` | `403 FORBIDDEN` | `403 ACCOUNT_LOCKED` | `401` |
| `PATCH /api/v1/admin/complaints/:complaintId/investigate` | `requireRole('ADMIN')` | `403 FORBIDDEN` | `403 FORBIDDEN` | `403 FORBIDDEN` | `200` | `403 ACCOUNT_LOCKED` | `401` |
| `POST /api/v1/admin/complaints/:complaintId/evidence-requests` | `requireRole('ADMIN')` | `403 FORBIDDEN` | `403 FORBIDDEN` | `403 FORBIDDEN` | `200` | `403 ACCOUNT_LOCKED` | `401` |
| `PATCH /api/v1/admin/complaints/:complaintId/resolution` | `requireRole('ADMIN')` | `403 FORBIDDEN` | `403 FORBIDDEN` | `403 FORBIDDEN` | `200` | `403 ACCOUNT_LOCKED` | `401` |

### Kiểm soát Bảo mật Bắt buộc
- **Anti-IDOR (`BR-04`):** Luôn trả `404` khi đối tượng không tồn tại hoặc nằm ngoài quyền truy cập.
- **Privacy-by-Default (`AGENTS.md §2.4`, Q7):** Explicit `select` chỉ `{ id, fullName, avatarUrl, role }`; tuyệt đối không trả/log `passwordHash`, `password_hash`, `email`, `phone`, CCCD.
- **Upload An toàn:** Multer `memoryStorage`, tối đa 1 ảnh `evidence` ≤ 5MB, kiểm tra MIME + Magic Bytes (`JPEG/PNG/WebP`), upload ngoài transaction, rollback Cloudinary khi DB lỗi, không xóa `extraEvidenceUrl` cũ.
- **Concurrency & Parameterized SQL:** `SELECT id FROM ... WHERE id = $1::uuid FOR UPDATE` qua Prisma tagged template, re-check trạng thái/quyền sau khóa.
- **Strict Validation:** Zod `.strict()`, chuẩn hóa UUID lowercase khi so sánh, từ chối tham số rỗng (`?status=`, `?keyword=`), từ chối sai `Content-Type` (`415`).

---

## 6. Bảng Mã Lỗi `ApiError` Chuẩn

| HTTP | `code` | Ngữ cảnh phát sinh |
|---|---|---|
| `400` | `VALIDATION_ERROR` | Sai UUID; thiếu cả 4 trường mục tiêu; truyền đồng thời `originTicketId` & `contractId`; `targetRoomId`/`targetUserId` lệch đối tượng suy diễn; `reason` ngoài `COMPLAINT_REASON_CODE`; `subject`/`description`/`resolution`/`message`/`evidenceNote` sai độ dài; thiếu cả ảnh lẫn `evidenceNote` trên `POST /evidence`; query param rỗng/sai biên; trường thừa trong JSON body |
| `400` | `INVALID_FILE_UPLOAD` | Tên trường file không phải `evidence` hoặc multipart payload lỗi |
| `400` | `EVIDENCE_LIMIT_EXCEEDED` | Gửi nhiều hơn 1 ảnh `evidence` trong một request |
| `401` | `UNAUTHORIZED` | Thiếu, sai hoặc hết hạn Bearer JWT token |
| `403` | `FORBIDDEN` | Vai trò không được phép gọi endpoint |
| `403` | `ACCOUNT_LOCKED` | Tài khoản caller có `accountStatus !== 'ACTIVE'` |
| `404` | `COMPLAINT_NOT_FOUND` | Khiếu nại không tồn tại hoặc người gọi ngoài phạm vi quyền (Anti-IDOR) |
| `404` | `REPAIR_TICKET_NOT_FOUND` | `originTicketId` không tồn tại hoặc người gọi không phải cư dân hợp pháp của ticket đó |
| `404` | `CONTRACT_NOT_FOUND` | `contractId` không tồn tại hoặc người gọi không phải `contract.tenantId` / `property.landlordId` |
| `404` | `ROOM_NOT_FOUND` | `targetRoomId` không tồn tại |
| `404` | `USER_NOT_FOUND` | `targetUserId` không tồn tại |
| `409` | `DUPLICATE_OPEN_COMPLAINT` | Đã có khiếu nại đang mở cho cùng `originTicketId`, hoặc cùng `(reporterId, contractId, reason)` |
| `409` | `COMPLAINT_INVALID_STATUS` | Trạng thái hiện tại không hợp lệ cho thao tác (`investigate` khi không phải `SUBMITTED`) |
| `409` | `COMPLAINT_ALREADY_CLOSED` | Khiếu nại đã đóng (`RESOLVED` hoặc `REJECTED`) |
| `413` | `FILE_TOO_LARGE` | File ảnh `evidence` vượt quá 5MB |
| `415` | `UNSUPPORTED_MEDIA_TYPE` | File không phải JPEG/PNG/WebP hoặc Magic Bytes không khớp MIME, hoặc sai `Content-Type` |
| `422` | `REPAIR_ESCALATION_TOO_EARLY` | `RepairTicket` đang `OPEN` nhưng chưa đủ 72 giờ kể từ `createdAt` |
| `422` | `REPAIR_TICKET_NOT_ESCALATABLE` | `RepairTicket` không còn ở trạng thái `OPEN` |
| `422` | `INVALID_CONTRACT_STATUS` | Hợp đồng đang ở trạng thái `DRAFT` |
| `422` | `CANNOT_COMPLAINT_SELF` | Tự khiếu nại chính mình hoặc tự khiếu nại phòng mình sở hữu |
| `422` | `CANNOT_COMPLAINT_ADMIN` | Gửi khiếu nại nhắm vào tài khoản `ADMIN` |
| `422` | `INVALID_EVIDENCE_RECIPIENT` | `recipientUserId` trong `POST /evidence-requests` không thuộc `{ reporterId, targetUserId }` |
| `502` | `CLOUDINARY_UPLOAD_FAILED` | Upload ảnh bằng chứng lên Cloudinary thất bại |
| `500` | `INTERNAL_ERROR` | Lỗi hệ thống không xác định |
