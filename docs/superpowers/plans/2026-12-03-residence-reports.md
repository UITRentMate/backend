# [BE-P4-06] Residence Reports & CCCD Reminder Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Triển khai hoàn chỉnh phân hệ Xuất danh sách Khai báo Tạm trú (UC-37) & Nhắc bổ sung CCCD (`src/modules/residence-reports/`, 3 endpoints P1) gồm xem trước báo cáo, xuất file `CSV` (UTF-8 BOM, chống CSV injection) & `XLSX` (`exceljs`, giữ nguyên số `0` đầu CCCD/SĐT, ngày `DD/MM/YYYY`), khử trùng lặp 2 tầng `(roomId, userId)` / `userId`, ghi `AuditLog` và gửi thông báo `RESIDENCE_INFO_REMINDER` đúng cư dân thuộc khu trọ sở hữu.

**Architecture:** Layered Modular Monolith (`Routes → Controller → Service → Repository → Prisma Singleton → PostgreSQL` kết hợp exporter `residence-report.exporter.ts` dùng `exceljs`) đặt cô lập trong `src/modules/residence-reports/`. Toàn bộ truy vấn cư dân dùng 1 câu `prisma.contract.findMany` với explicit `select` chống N+1 và bảo vệ PII, kiểm tra quyền sở hữu Anti-IDOR `404 PROPERTY_NOT_FOUND` theo `BR-04`, và tính bộ lọc `newResidentsWithinDays` theo ngày dương lịch Việt Nam (`UTC+7`).

**Tech Stack:** Express 5.3.0, TypeScript (CommonJS), Prisma Client 6.19.3, PostgreSQL, Zod 4.6.7, ExcelJS (`exceljs` — đã được Owner phê duyệt ngoại lệ Cổng #1 ngày 2026-12-03), Node.js Native Test Runner (`node:test`, `node:assert/strict`).

**Spec:** [docs/superpowers/specs/2026-12-03-residence-reports-design.md](../specs/2026-12-03-residence-reports-design.md)
**OpenAPI:** [docs/openapi/residence-reports.yaml](../../openapi/residence-reports.yaml)
**Status:** `Approved (Refine Final — 2026-12-03)`

## Global Constraints

- **Zero DB Schema Drift:** Tuyệt đối không sửa `prisma/schema.prisma`, không tạo migration mới, không chạy `prisma migrate dev`. Bảng `ContractResident` không có cột `relationship` — vai trò cư trú luôn là `'CONTRACT_HOLDER' | 'CO_RESIDENT'`.
- **Ngoại lệ Dependency duy nhất được Owner duyệt (Q1 Gate #1 — 2026-12-03):** `Feature Builder` được phép cài đặt duy nhất gói **`exceljs`** (`npm install exceljs`) vào `package.json` và `package-lock.json` trên nhánh `feat/be-p4-06-residence-reports`. Tuyệt đối không cài bất kỳ gói nào khác (không cài `xlsx`/SheetJS cũ, không cần `@types/exceljs` vì `exceljs` đã kèm types).
- **CommonJS & Prisma Singleton:** Giữ `"module": "CommonJS"`; chỉ dùng singleton `prisma` từ `src/infrastructure/database/prisma.ts`, không tạo `new PrismaClient()`.
- **Phân tầng kiến trúc riêng của module `residence-reports`:** `residence-report.service.ts` không import trực tiếp `prisma` (để tách biệt data access và thuận tiện unit test; lưu ý `AGENTS.md §2.2` vẫn cho phép Service gọi trực tiếp Prisma singleton ở các module khác khi phù hợp); mọi truy vấn DB, transaction wrapper (`withTransaction`) và ghi `Notification`/`AuditLog` đi qua `residence-report.repository.ts`, trong khi `Service` vẫn trực tiếp điều phối luồng transaction nhiều bảng theo `AGENTS.md §2.2`.
- **Quy tắc nghiệp vụ đã chốt (Q2–Q5 Gate #1):**
  - **Q2:** Hợp đồng `ACTIVE` và `LIQUIDATING` đều giữ Chủ hợp đồng (`CONTRACT_HOLDER`); Người ở cùng (`CO_RESIDENT`) luôn lọc `leftAt IS NULL`.
  - **Q3:** Khử trùng lặp 2 tầng — (1) `residents[]` trên `GET /residence-report` và file xuất `CSV`/`XLSX` khử trùng lặp theo **`(roomId, userId)`** (cùng phòng ưu tiên `CONTRACT_HOLDER`, khác phòng giữ đủ các dòng); (2) `summary` (`totalResidents = completeCount + missingCount`, `missingFieldBreakdown`), `missingRequiredData.incompleteResidents` và `POST /remind` khử trùng lặp theo **`userId`** kèm mảng `roomCodes[]`.
  - **Q4:** `POST /remind` chặn `400 INVALID_RESIDENT_RECIPIENTS` nếu có user ngoài khu trọ/đã rời phòng; tự động bỏ qua cư dân đang cư trú đã đủ 5 trường (`skippedCompleteUserIds`); v1 chưa đặt cooldown 24h.
  - **Q5:** Ghi `AuditLog` (`entityType: 'PROPERTY'`, `action: 'RESIDENCE_REPORT_EXPORTED' | 'RESIDENCE_REMINDER_SENT'`, không lưu CCCD vào `newData`); JSON API dùng `YYYY-MM-DD`, file xuất CSV/XLSX dùng `DD/MM/YYYY`.
- **Anti-IDOR & Bảo vệ PII (`BR-04`, `security-review`):**
  - Toàn bộ 3 endpoint dùng `requireRole('LANDLORD')`; khu trọ không tồn tại hoặc thuộc chủ khác trả `404 PROPERTY_NOT_FOUND` (dùng `OWNERSHIP_ERRORS.PROPERTY`).
  - Không bao giờ select/trả về `passwordHash`, `password_hash`, `email`, `hasBadDebt`, `avatarCloudinaryPublicId`.
  - Gắn `Cache-Control: no-store` trên `GET /residence-report` và `POST /residence-report/export`; không ghi giá trị CCCD vào `console.log` hay `AuditLog.newData`.
- **Cô lập chống xung đột với PR #42, #44, #45:** Không sửa `src/common/constants/*`, `src/common/utils/*`, `src/infrastructure/scheduler/phase3-timers.ts` hay bất kỳ module nào khác; trong `src/app.ts` chỉ thêm 1 dòng import `residenceReportRouter` và 1 dòng `app.use(residenceReportRouter);`.
- **Định dạng lỗi thống nhất:** Mọi lỗi ném qua `ApiError` (`{ success: false, code, message, errors?, traceId }`).

## Review Focus

1. **Lệch biên múi giờ `UTC+7` & trộn lẫn `@db.Date` với `@db.Timestamptz` trong `newResidentsWithinDays`:** Nếu cộng `+7h` hoặc dùng local server timezone sai cách khi so `Contract.startDate` (`@db.Date`) với `Contract.activatedAt` / `ContractResident.joinedAt` (`@db.Timestamptz`), cư dân vào lúc `00:00–06:59` giờ VN sẽ bị lọc sai ngày → Pin bằng unit tests biên `16:59:59.999Z` vs `17:00:00.000Z` ở Task 3 và DB integration test ở Task 5.
2. **CSV / Excel Formula Injection & mất số `0` đầu của CCCD/SĐT trong `exceljs`:** Chuỗi bắt đầu bằng `=`, `+`, `-`, `@`, `\t`, `\r` (hoặc có khoảng trắng trước dấu `=`) trong `fullName` / `address` / `idCardIssuedPlace` có thể kích hoạt DDE/công thức trên Excel; chuỗi số `079200012345` / `0901234567` dễ bị Excel cắt số `0` đầu nếu không đặt `numFmt = '@'` và ghi kiểu `string` → Pin bằng unit tests chống formula injection cho cả CSV và XLSX + đọc ngược buffer bằng `ExcelJS.Workbook().xlsx.load(...)` xác minh `numFmt === '@'` và giá trị chuỗi ở Task 2.
3. **Khử trùng lặp 2 tầng `(roomId, userId)` vs `userId` (Q3) gây sai lệch `summary` hoặc gửi 2 thông báo:** Khi cùng 1 `userId` thuê/ở hợp lệ ở 2 phòng `P.101` và `P.102`, `residents` và file xuất phải có đủ 2 dòng (`summary.totalRecords = 2`), nhưng `summary.totalResidents = 1`, `summary.missingCount = 1`, `incompleteResidents` chỉ có 1 phần tử với `roomCodes = ['P.101', 'P.102']`, và `POST /remind` chỉ tạo đúng **1 bản ghi `Notification`** → Pin bằng unit tests ở Task 3 và live PostgreSQL integration test ở Task 5.
4. **Rò rỉ cư dân đã rời phòng (`leftAt IS NOT NULL`), hợp đồng `DRAFT`/`TERMINATED`, hoặc spam nhắc nhở user ngoài khu trọ:** Nếu thiếu `leftAt: null` trên `contractResidents` hoặc quên chặn `residentUserIds` ngoài khu trọ trong `POST /remind`, hệ thống sẽ khai báo người đã chuyển đi hoặc spam thông báo sang khách khu trọ khác → Pin bằng unit tests ở Task 3 và PostgreSQL integration tests ở Task 5.
5. **Trường nhân thân chỉ chứa khoảng trắng (`"   "`) & HTTP Header Injection tên file:** Kiểm tra `=== null` thuần sẽ bỏ sót chuỗi toàn khoảng trắng `"   "`; tên khu trọ chứa `\r\n`, `"` hoặc ký tự `đ/Đ` có thể gây lỗi header `Content-Disposition` → Pin bằng unit tests `detectMissingFields` ở Task 3 và `buildExportFilename` ở Task 2.

---

## File Structure

- Modify: `package.json`, `package-lock.json` (cài duy nhất `exceljs` theo phê duyệt Q1 Cổng #1)
- Create: `src/modules/residence-reports/residence-report.types.ts`
- Create: `src/modules/residence-reports/residence-report.validation.ts`
- Create: `src/modules/residence-reports/residence-report.exporter.ts`
- Create: `src/modules/residence-reports/residence-report.repository.ts`
- Create: `src/modules/residence-reports/residence-report.service.ts`
- Create: `src/modules/residence-reports/residence-report.controller.ts`
- Create: `src/modules/residence-reports/residence-report.routes.ts`
- Modify: `src/app.ts` (mount `residenceReportRouter`)
- Test: `tests/residence-reports/residence-report.exporter-validation.test.ts`
- Test: `tests/residence-reports/residence-report.service.test.ts`
- Test: `tests/residence-reports/residence-report-api.test.ts`
- Test: `tests/residence-reports/residence-report-db.integration.test.ts`

---

### Task 1: Types & Zod Validation (`src/modules/residence-reports/`)

**Files:**
- Create: `src/modules/residence-reports/residence-report.types.ts`
- Create: `src/modules/residence-reports/residence-report.validation.ts`
- Test: `tests/residence-reports/residence-report.exporter-validation.test.ts` (phần validation)

**Interfaces:**
- Produces in `src/modules/residence-reports/residence-report.types.ts`:
  - `RESIDENCE_REQUIRED_FIELDS = ['idCardNumber', 'idCardIssuedDate', 'idCardIssuedPlace', 'dateOfBirth', 'address'] as const`
  - `RESIDENCE_REQUIRED_FIELD_LABELS: Readonly<Record<ResidenceRequiredField, string>>`
  - `RESIDENCE_REPORT_CONTRACT_STATUSES = [CONTRACT_STATUS.ACTIVE, CONTRACT_STATUS.LIQUIDATING] as const`
  - `ResidenceRole = 'CONTRACT_HOLDER' | 'CO_RESIDENT'`
  - `ResidenceExportFormat = 'CSV' | 'XLSX'`
  - `ResidenceReportQuery = { roomIds?: string[]; residentUserIds?: string[]; newResidentsWithinDays?: number; onlyMissingData: boolean }`
  - `ExportResidenceReportInput = { format: ResidenceExportFormat; roomIds?: string[]; residentUserIds?: string[]; newResidentsWithinDays?: number }`
  - `RemindResidenceInfoInput = { residentUserIds?: string[]; customMessage?: string }`
  - `ResidenceReportSummaryDTO` (gồm `totalRecords`, `totalResidents`, `completeCount`, `missingCount`, `missingFieldBreakdown`)
  - `ResidenceReportItemDTO`, `IncompleteResidentSummaryDTO` (có `roomCode` và `roomCodes: string[]`), `ResidenceReportResponseDTO`, `NotifiedResidentItemDTO` (có `roomCode` và `roomCodes: string[]`), `RemindResidenceInfoResponseDTO`, `ExportResidenceReportResult`
  - Raw DB row interfaces (`OwnedPropertyRow`, `ResidenceContractRow`, `ResidenceUserRow`) — explicit allowlist, không chứa `passwordHash`.
- Produces in `src/modules/residence-reports/residence-report.validation.ts`:
  - `validatePropertyId(propertyId: unknown): string`
  - `validateResidenceReportQuery(query: unknown): ResidenceReportQuery`
  - `validateExportResidenceReportBody(body: unknown): ExportResidenceReportInput`
  - `validateRemindResidenceReportBody(body: unknown): RemindResidenceInfoInput`

- [ ] **Step 1: Write failing validation tests in `tests/residence-reports/residence-report.exporter-validation.test.ts`**

Viết các test cases phủ:
- `validatePropertyId`: chấp nhận UUID hợp lệ (trim khoảng trắng); từ chối chuỗi thường / rỗng với `400 VALIDATION_ERROR` và `errors.propertyId`.
- `validateResidenceReportQuery`:
  - Mặc định `{ onlyMissingData: false }` (các bộ lọc khác `undefined`).
  - Hỗ trợ `roomIds` / `residentUserIds` cả dạng chuỗi phẩy `"uuid1,uuid2"` lẫn mảng `["uuid1", "uuid2"]` và tự khử trùng lặp.
  - Từ chối UUID sai trong `roomIds` / `residentUserIds`, vượt quá `200` phần tử, `newResidentsWithinDays <= 0` hoặc `> 3650` hoặc số thực `3.5`, `onlyMissingData = "yes"` (`400 VALIDATION_ERROR`).
- `validateExportResidenceReportBody`:
  - Body rỗng / `undefined` → mặc định `{ format: 'CSV' }`.
  - Chấp nhận `format: 'CSV' | 'XLSX'`, `roomIds?`, `residentUserIds?`, `newResidentsWithinDays?`.
  - Từ chối `format: 'PDF'`, trường thừa (`.strict()`), `newResidentsWithinDays: 0` (`400 VALIDATION_ERROR`).
- `validateRemindResidenceReportBody`:
  - Body rỗng / `undefined` → `{}`.
  - Chấp nhận `residentUserIds` (1..200 UUID, tự khử trùng lặp) và `customMessage` (trimmed, 1..300 ký tự).
  - Từ chối `residentUserIds: []` (mảng rỗng), UUID sai, `customMessage` dài > 300 ký tự, trường thừa (`.strict()`).

- [ ] **Step 2: Run test to verify it fails**

Run: `npx tsx --test tests/residence-reports/residence-report.exporter-validation.test.ts`
Expected: FAIL (module not found).

- [ ] **Step 3: Implement `residence-report.types.ts` and `residence-report.validation.ts`**

- Dùng `z.object(...).strict()` với Zod 4.6.7 (khớp pattern `src/modules/residents/resident.validation.ts` và `notification.validation.ts`).
- Chuẩn hóa lỗi sang `ApiError(400, 'VALIDATION_ERROR', 'Dữ liệu đầu vào không hợp lệ', errors)`.
- Export `MAX_FILTER_IDS = 200`, `MAX_NEW_RESIDENTS_DAYS = 3650`, `MAX_CUSTOM_MESSAGE_LENGTH = 300`.

- [ ] **Step 4: Run test to verify it passes**

Run: `npx tsx --test tests/residence-reports/residence-report.exporter-validation.test.ts`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add src/modules/residence-reports/residence-report.types.ts src/modules/residence-reports/residence-report.validation.ts tests/residence-reports/residence-report.exporter-validation.test.ts
git commit -m "feat(residence-reports): add types and Zod validation schemas"
```

---

### Task 2: Cài `exceljs` (đã duyệt Q1) & Exporter (`CSV` UTF-8 BOM + `ExcelJS` `XLSX` + Formula Injection Guard)

**Files:**
- Modify: `package.json`, `package-lock.json` (chỉ thêm `exceljs`)
- Create: `src/modules/residence-reports/residence-report.exporter.ts`
- Test: `tests/residence-reports/residence-report.exporter-validation.test.ts` (bổ sung suite exporter)

**Interfaces:**
- Consumes: `exceljs`, `ResidenceReportItemDTO`, `ResidenceExportFormat`, `RESIDENCE_REQUIRED_FIELD_LABELS` (Task 1).
- Produces in `src/modules/residence-reports/residence-report.exporter.ts`:
  - `EXPORT_HEADERS: readonly string[]` (12 cột tiếng Việt chuẩn mẫu CT01)
  - `sanitizeSpreadsheetCell(value: string): string`
  - `escapeCsvCell(value: string): string`
  - `formatIsoDateToVnDisplay(isoDate: string | null): string` (`YYYY-MM-DD` → `DD/MM/YYYY`, `null` → `''`)
  - `buildExportFilename(propertyName: string, format: ResidenceExportFormat, now?: Date): string`
  - `buildResidenceReportCsv(rows: readonly ResidenceReportItemDTO[]): Buffer`
  - `buildResidenceReportXlsx(rows: readonly ResidenceReportItemDTO[], now?: Date): Promise<Buffer>`

- [ ] **Step 1: Cài đặt gói `exceljs` đã được Owner phê duyệt tại Cổng #1**

Run: `npm install exceljs`
Verify: Kiểm tra `git diff package.json` chỉ thêm duy nhất `"exceljs"` trong `"dependencies"`, không sửa đổi dependency nào khác.

- [ ] **Step 2: Add failing exporter unit tests to `tests/residence-reports/residence-report.exporter-validation.test.ts`**

Viết các test cases phủ:
- `sanitizeSpreadsheetCell`:
  - Chuỗi bắt đầu bằng `=SUM(A1)`, `+cmd|' /C calc'!A0`, `-2+3`, `@SUM(1+1)`, `\t=1+1`, `\r+1`, `"  =HYPERLINK(...)"` đều được gắn tiền tố `'`.
  - Chuỗi bình thường (`"Nguyễn Văn An"`, `"079201012345"`, `"0901234567"`, `"15/05/2000"`, `""`) giữ nguyên không thêm `'`.
- `escapeCsvCell`:
  - Bọc `"..."` và nhân đôi `""` khi chứa dấu phẩy, ngoặc kép, `\n` hoặc `\r\n`.
  - Kết hợp formula injection + dấu phẩy (`"=1,2"` → `"'=1,2"` bọc ngoặc kép `"'=1,2"`).
- `buildResidenceReportCsv`:
  - 3 byte đầu chính xác là UTF-8 BOM `[0xEF, 0xBB, 0xBF]`.
  - Dòng đầu gồm đủ 12 cột tiếng Việt có dấu, ngăn cách bằng `\r\n`.
  - Ngày hiển thị theo `DD/MM/YYYY` (`"2001-05-15"` → `"15/05/2001"`).
  - Cư dân thiếu CCCD hiển thị cột `Trạng thái hồ sơ` = `"Thiếu: Số CCCD/CMND, Ngày cấp CCCD, Nơi cấp CCCD"`; đủ hồ sơ hiển thị `"Đầy đủ"`.
  - Danh sách rỗng `[]` vẫn xuất hợp lệ gồm BOM + dòng tiêu đề 12 cột.
- `buildResidenceReportXlsx` (async `await buildResidenceReportXlsx(...)`):
  - 4 byte đầu là ZIP Local File Header `PK\x03\x04` (`[0x50, 0x4B, 0x03, 0x04]`).
  - Đọc ngược `Buffer` bằng `const wb = new ExcelJS.Workbook(); await wb.xlsx.load(buffer);`:
    - Có worksheet `'Danh sách tạm trú'`.
    - Row 1 chứa đủ 12 tiêu đề tiếng Việt có dấu, `font.bold === true`.
    - Row 2 kiểm tra tiếng Việt UTF-8, ngày định dạng `DD/MM/YYYY`, cột `Mã phòng`, `Số CCCD/CMND` (`"079201012345"`), `Số điện thoại` (`"0901234567"`) giữ nguyên kiểu `string` (không rụng số `0` đầu) và có `numFmt === '@'`.
    - Chuỗi công thức (`"=SUM(A1)"`, `"  +1+1"`) được vô hiệu hóa bằng tiền tố `'` (`"'=SUM(A1)"`).
- `buildExportFilename`:
  - Tên khu trọ `"Nhà trọ Đặng Văn Bi \"Q.1\"\r\nX-Injected: 1"` tại `now = 2026-12-03T17:30:00.000Z` (= `2026-12-04 00:30+07:00`) sinh `"khai-bao-tam-tru-nha-tro-dang-van-bi-q-1-x-injected-1-20261204.csv"` (xử lý đúng `đ/Đ` → `d`, không chứa `\r`, `\n`, `"`, dấu tiếng Việt; khớp `/^khai-bao-tam-tru-[a-z0-9-]+-\d{8}\.(csv|xlsx)$/`).

- [ ] **Step 3: Run test to verify it fails**

Run: `npx tsx --test tests/residence-reports/residence-report.exporter-validation.test.ts`
Expected: FAIL (exporter module not found).

- [ ] **Step 4: Implement `src/modules/residence-reports/residence-report.exporter.ts`**

- Implement `sanitizeSpreadsheetCell`, `escapeCsvCell`, `formatIsoDateToVnDisplay`, `buildExportFilename`, `buildResidenceReportCsv`.
- Implement `async buildResidenceReportXlsx(rows, now = new Date()): Promise<Buffer>` dùng `ExcelJS.Workbook`:
  - Worksheet `'Danh sách tạm trú'`, 12 cột có độ rộng rõ ràng, header in đậm + nền `#EEF2F7` + `views: [{ state: 'frozen', ySplit: 1 }]`.
  - Gắn `numFmt = '@'` cho các cột `roomCode`, `dateOfBirth`, `idCardNumber`, `idCardIssuedDate`, `phone`, `moveInDate`.
  - Chạy `sanitizeSpreadsheetCell` cho mọi giá trị chuỗi trước khi thêm row, xuất `const raw = await workbook.xlsx.writeBuffer(); return Buffer.isBuffer(raw) ? raw : Buffer.from(raw);`.

- [ ] **Step 5: Run test to verify it passes**

Run: `npx tsx --test tests/residence-reports/residence-report.exporter-validation.test.ts`
Expected: PASS

- [ ] **Step 6: Commit**

```bash
git add package.json package-lock.json src/modules/residence-reports/residence-report.exporter.ts tests/residence-reports/residence-report.exporter-validation.test.ts
git commit -m "feat(residence-reports): add exceljs dependency and CSV/XLSX exporter with formula-injection protection"
```

---

### Task 3: Repository Layer & Service Layer (UTC+7 Filter, Dual-Dedup Q3, Missing Fields, Anti-IDOR, Remind)

**Files:**
- Create: `src/modules/residence-reports/residence-report.repository.ts`
- Create: `src/modules/residence-reports/residence-report.service.ts`
- Test: `tests/residence-reports/residence-report.service.test.ts`

**Interfaces:**
- Consumes:
  - `prisma` (`src/infrastructure/database/prisma.ts`) — **chỉ trong `residence-report.repository.ts`**
  - `OWNERSHIP_ERRORS` (`src/common/ownership.ts`)
  - `NOTIFICATION_EVENT_TYPE` (`src/common/constants/phase3-status.ts`)
  - `createNotificationsBatch` (`src/common/utils/notification.util.ts`)
  - `recordAuditLog` (`src/common/utils/audit-log.util.ts`)
  - `ApiError` (`src/common/errors/api-error.ts`)
  - Types & Exporter (Task 1 & Task 2)
- Produces (`ResidenceReportRepository`):
  - `findOwnedProperty(propertyId: string, landlordId: string): Promise<OwnedPropertyRow | null>`
  - `findActiveContractsWithResidents(propertyId: string, roomIds?: readonly string[]): Promise<ResidenceContractRow[]>`
  - `recordExportAuditLog(params: ExportAuditLogParams): Promise<void>`
  - `withTransaction<T>(fn: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T>`
  - `createReminderNotificationsInTx(tx: Prisma.TransactionClient, notifications: readonly CreateNotificationInput[]): Promise<number>`
  - `recordReminderAuditInTx(tx: Prisma.TransactionClient, params: ReminderAuditLogParams): Promise<void>`
- Produces (`ResidenceReportService` + exported pure helpers):
  - `detectMissingRequiredFields(user: ResidenceUserRow): ResidenceRequiredField[]`
  - `toVietnamCalendarDate(value: Date, isDateOnly: boolean): { isoDate: string; dayIndex: number }`
  - `ResidenceReportService.getResidenceReport(propertyId: string, query: ResidenceReportQuery, currentUser: CurrentUser, now?: Date): Promise<ResidenceReportResponseDTO>`
  - `ResidenceReportService.exportResidenceReport(propertyId: string, input: ExportResidenceReportInput, currentUser: CurrentUser, now?: Date): Promise<ExportResidenceReportResult>`
  - `ResidenceReportService.remindMissingResidenceInfo(propertyId: string, input: RemindResidenceInfoInput, currentUser: CurrentUser): Promise<RemindResidenceInfoResponseDTO>`

- [ ] **Step 1: Write failing unit tests in `tests/residence-reports/residence-report.service.test.ts`**

Viết unit tests (mock các phương thức trên `ResidenceReportRepository` và khôi phục trong `finally`):
- **Static architecture guard:** đọc `src/modules/residence-reports/residence-report.service.ts` và assert không import `infrastructure/database/prisma` hay gọi `prisma.`.
- `detectMissingRequiredFields`:
  - Thiếu tất cả 5 trường (`null`) → trả đúng thứ tự `['idCardNumber', 'idCardIssuedDate', 'idCardIssuedPlace', 'dateOfBirth', 'address']`.
  - Chuỗi toàn khoảng trắng (`idCardNumber: '   '`, `address: '\t  '`, `idCardIssuedPlace: ''`) bị phát hiện là thiếu.
  - Đủ cả 5 trường → `[]`.
- `toVietnamCalendarDate` & `newResidentsWithinDays` (UTC+7):
  - `now = new Date('2026-12-03T17:00:00.000Z')` (ngày VN `2026-12-04`), `newResidentsWithinDays = 7` (cutoff VN `2026-11-27`):
    - Cư dân `joinedAt = new Date('2026-11-26T17:00:00.000Z')` (`2026-11-27 00:00+07:00`) → **ĐƯỢC GIỮ**.
    - Cư dân `joinedAt = new Date('2026-11-26T16:59:59.999Z')` (`2026-11-26 23:59:59+07:00`) → **BỊ LOẠI**.
  - Hợp đồng có `activatedAt = null`, `startDate = new Date('2026-11-27T00:00:00.000Z')` (`@db.Date`) → `moveInDate = '2026-11-27'` → **ĐƯỢC GIỮ**.
- **Khử trùng lặp 2 tầng (Q3) & Sắp xếp:**
  - Cùng 1 `userId` (thiếu CCCD) thuê `P.101` (`CO_RESIDENT`) và `P.102` (`CONTRACT_HOLDER`):
    - `getResidenceReport`: `residents` chứa **đủ 2 dòng** (1 dòng cho `P.101`, 1 dòng cho `P.102`), `summary.totalRecords === 2`, nhưng `summary.totalResidents === 1`, `summary.completeCount === 0`, `summary.missingCount === 1`, `summary.missingFieldBreakdown.idCardNumber === 1`, và `missingRequiredData.incompleteResidents` chỉ có **1 phần tử** với `roomCode === 'P.101'`, `roomCodes: ['P.101', 'P.102']`, `residentRole === 'CONTRACT_HOLDER'`.
    - `remindMissingResidenceInfo`: tạo đúng **1 thông báo** cho `userId` đó với `roomCodes: ['P.101', 'P.102']` và `content` nhắc cả 2 phòng.
  - Defensive guard trong **cùng 1 phòng**: nếu `contractResidents` chứa nhầm `contract.tenantId` (hoặc trùng `(roomId, userId)`) → khử trùng giữ đúng 1 dòng `CONTRACT_HOLDER`.
  - Sắp xếp đúng: `P.2` trước `P.10`; trong cùng phòng `CONTRACT_HOLDER` trước `CO_RESIDENT`; cùng vai trò sắp theo `fullName ASC` tiếng Việt (`An` trước `Bình`).
- `getResidenceReport`:
  - `findOwnedProperty` trả `null` → ném `404 PROPERTY_NOT_FOUND` (Anti-IDOR).
  - `onlyMissingData: true` chỉ giữ các dòng thiếu trường trong `residents`.
- `exportResidenceReport`:
  - Gọi exporter đúng theo `format` (`CSV` sync hoặc `await buildResidenceReportXlsx(...)` cho `XLSX`), trả kèm `filename`, `contentType`, `buffer`, `rowCount` (theo `(roomId, userId)`), `missingCount` (theo `userId` duy nhất), và gọi `recordExportAuditLog` (assert `newData` KHÔNG chứa số CCCD).
- `remindMissingResidenceInfo`:
  - Bỏ trống `residentUserIds` → tự lọc toàn bộ cư dân thiếu trường (dedup `userId`), Service điều phối qua `withTransaction((tx) => ...)` gọi `createReminderNotificationsInTx` (`eventType = 'RESIDENCE_INFO_REMINDER'`, `actionUrl = '/profile'`, `metadata.updateEndpoint = 'PUT /api/v1/users/me'`) và `recordReminderAuditInTx`.
  - Truyền `residentUserIds` chứa 1 UUID ngoài khu trọ → ném `400 INVALID_RESIDENT_RECIPIENTS` và **không gọi** `withTransaction` / `createReminderNotificationsInTx` / `recordReminderAuditInTx`.
  - Truyền `residentUserIds` gồm 1 cư dân thiếu trường + 1 cư dân đã đủ trường → gửi cho 1 người thiếu (`sentCount: 1`), bỏ qua 1 người đủ (`skippedCompleteCount: 1`, `skippedCompleteUserIds`).
  - Không có ai thiếu thông tin → trả `sentCount: 0` và không gọi `withTransaction`.

- [ ] **Step 2: Run test to verify it fails**

Run: `npx tsx --test tests/residence-reports/residence-report.service.test.ts`
Expected: FAIL (module not found).

- [ ] **Step 3: Implement `residence-report.repository.ts` and `residence-report.service.ts`**

- Trong `residence-report.repository.ts`:
  - `RESIDENT_USER_SELECT` chỉ gồm `{ id, fullName, phone, dateOfBirth, address, idCardNumber, idCardIssuedDate, idCardIssuedPlace }`.
  - `findActiveContractsWithResidents` lọc `status: { in: [...RESIDENCE_REPORT_CONTRACT_STATUSES] }`, `room: { propertyId, ...(roomIds?.length ? { id: { in: [...roomIds] } } : {}) }`, `contractResidents: { where: { leftAt: null }, ... }`.
  - Theo `AGENTS.md §2.2` (Service là nơi điều phối transaction nhiều bảng; lưu ý `AGENTS.md §2.2` vẫn cho phép Service gọi Prisma singleton trực tiếp khi phù hợp), kết hợp **ràng buộc kiến trúc riêng của feature `residence-reports`** là không import trực tiếp `prisma` trong `ResidenceReportService` để tách biệt data access và thuận tiện unit test, Repository cung cấp `withTransaction(fn)` bọc `prisma.$transaction(fn)` cùng 2 hàm nguyên tử `createReminderNotificationsInTx(tx, notifications)` và `recordReminderAuditInTx(tx, params)`.
- Trong `residence-report.service.ts`:
  - Không import `prisma` (ràng buộc kiến trúc riêng của `residence-reports`); điều phối transaction nhắc nhở nhiều bảng (`Notification` + `AuditLog`) theo `AGENTS.md §2.2` qua `ResidenceReportRepository.withTransaction(async (tx) => ...)` gọi `createReminderNotificationsInTx` + `recordReminderAuditInTx`, và gọi `await buildResidenceReportXlsx` / `buildResidenceReportCsv`.

- [ ] **Step 4: Run test to verify it passes**

Run: `npx tsx --test tests/residence-reports/residence-report.service.test.ts`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add src/modules/residence-reports/residence-report.repository.ts src/modules/residence-reports/residence-report.service.ts tests/residence-reports/residence-report.service.test.ts
git commit -m "feat(residence-reports): implement repository and service with dual-dedup, UTC+7 filter, and reminder validation"
```

---

### Task 4: Controller, Routes, App Mount & HTTP API Tests

**Files:**
- Create: `src/modules/residence-reports/residence-report.controller.ts`
- Create: `src/modules/residence-reports/residence-report.routes.ts`
- Modify: `src/app.ts`
- Test: `tests/residence-reports/residence-report-api.test.ts`

**Interfaces:**
- Consumes: `ResidenceReportService` (Task 3), validation functions (Task 1), `requireRole` (`src/common/middleware/require-role.ts`).
- Produces:
  - `residenceReportRouter` (Express `Router`) với 3 routes:
    - `GET /api/v1/properties/:propertyId/residence-report` (`requireRole('LANDLORD')`)
    - `POST /api/v1/properties/:propertyId/residence-report/export` (`requireRole('LANDLORD')`)
    - `POST /api/v1/properties/:propertyId/residence-report/remind` (`requireRole('LANDLORD')`)
  - Mount `app.use(residenceReportRouter);` trong `src/app.ts` (đúng 2 dòng thêm mới).

- [ ] **Step 1: Write failing HTTP API tests in `tests/residence-reports/residence-report-api.test.ts`**

Khởi chạy `http.createServer(app)` với `signAccessToken`, mock `prisma.user.findUnique` (cho `requireRole`) và `ResidenceReportService`:
- Thiếu token → `401 UNAUTHORIZED` trên cả 3 endpoints.
- Tài khoản `LOCKED` → `403 ACCOUNT_LOCKED`.
- `TENANT` và `ADMIN` → `403 FORBIDDEN` trên cả 3 endpoints.
- `propertyId` không phải UUID → `400 VALIDATION_ERROR`.
- `GET /residence-report`: trả `200 OK`, header `Cache-Control: no-store`, body JSON khớp OpenAPI (có `summary.totalRecords`, `incompleteResidents[].roomCodes`).
- `POST /residence-report/export`:
  - `format: 'CSV'` → `200 OK`, `Content-Type: text/csv; charset=utf-8`, `Content-Disposition: attachment; filename="..."`, `Cache-Control: no-store`, `X-Content-Type-Options: nosniff`, `X-Export-Row-Count`, `X-Export-Missing-Count`, `Access-Control-Expose-Headers`, body bắt đầu bằng UTF-8 BOM.
  - `format: 'XLSX'` → `200 OK`, `Content-Type: application/vnd.openxmlformats-officedocument.spreadsheetml.sheet`, body bắt đầu bằng `PK\x03\x04`.
- `POST /residence-report/remind`: trả `200 OK` khớp OpenAPI; truyền `residentUserIds: []` → `400 VALIDATION_ERROR`.

- [ ] **Step 2: Run test to verify it fails**

Run: `npx tsx --test tests/residence-reports/residence-report-api.test.ts`
Expected: FAIL (404 route not mounted / module not found).

- [ ] **Step 3: Implement `residence-report.controller.ts`, `residence-report.routes.ts` and mount in `src/app.ts`**

- Controller trích `res.locals.currentUser` (nếu thiếu ném `401 UNAUTHORIZED`), validate params/query/body, gọi `ResidenceReportService`, đặt đầy đủ security & download headers (`Cache-Control: no-store`, `X-Content-Type-Options: nosniff`, `Access-Control-Expose-Headers`).
- Trong `src/app.ts`: thêm đúng 1 dòng import `residenceReportRouter` (theo thứ tự alphabet cạnh `residentRouter`) và 1 dòng `app.use(residenceReportRouter);`.

- [ ] **Step 4: Run test to verify it passes**

Run: `npx tsx --test tests/residence-reports/residence-report-api.test.ts`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add src/modules/residence-reports/residence-report.controller.ts src/modules/residence-reports/residence-report.routes.ts src/app.ts tests/residence-reports/residence-report-api.test.ts
git commit -m "feat(residence-reports): add controller, routes, app mount, and HTTP API tests"
```

---

### Task 5: PostgreSQL Live DB Integration Tests

**Files:**
- Create: `tests/residence-reports/residence-report-db.integration.test.ts`

**Interfaces:**
- Consumes: `app` (`src/app.ts`), `prisma` (`src/infrastructure/database/prisma.ts`), `signAccessToken` (`src/modules/auth/auth.security.ts`), `ExcelJS` (`exceljs`), `CONTRACT_STATUS`, `NOTIFICATION_EVENT_TYPE`.

- [ ] **Step 1: Write comprehensive PostgreSQL integration tests in `tests/residence-reports/residence-report-db.integration.test.ts`**

Tuân thủ pattern kết nối + cleanup `try ... finally` của `tests/residents/resident-db.integration.test.ts` (dọn sạch `auditLog`, `notification`, `contractResident`, `contract`, `room`, `property`, `user` đã tạo):
1. **Dữ liệu cư dân hợp lệ (`ACTIVE` + `LIQUIDATING`, `leftAt IS NULL`), Loại trừ chính xác & Multi-room Dual-Dedup (Q3):**
   - Tạo Landlord A (Property A với phòng `P.101`, `P.102`, `P.103`) và Landlord B (Property B với phòng `P.201`).
   - `P.101`: Hợp đồng `ACTIVE` — Chủ HĐ 1 (đủ 5 trường CCCD `079201012345`), Co-Resident 1 (`leftAt = null`, thiếu `idCardNumber`, `idCardIssuedDate`, `idCardIssuedPlace`), Co-Resident 2 (`leftAt = now - 2d`, đã rời phòng → **phải loại**).
   - `P.102`: Hợp đồng `LIQUIDATING` — Chủ HĐ là **chính Co-Resident 1** (1 người ở đồng thời 2 phòng `P.101` & `P.102` để kiểm chứng Q3!) và Co-Resident 3 (`leftAt = null`, mới vào 2 ngày trước, thiếu `address` & `dateOfBirth`).
   - `P.103`: Hợp đồng `TERMINATED` và hợp đồng `DRAFT` → **phải loại hoàn toàn**.
   - Gọi `GET /api/v1/properties/{propertyA.id}/residence-report`:
     - Assert `residents.length === 4` (`summary.totalRecords === 4`), sắp xếp `P.101 (CONTRACT_HOLDER)` → `P.101 (CO_RESIDENT)` → `P.102 (CONTRACT_HOLDER)` → `P.102 (CO_RESIDENT)`.
     - Assert `summary.totalResidents === 3`, `summary.completeCount === 1`, `summary.missingCount === 2` (Co-Resident 1 chỉ bị đếm thiếu 1 lần dù ở cả `P.101` và `P.102`!).
     - Assert `missingRequiredData.incompleteResidents.length === 2` và bản ghi của Co-Resident 1 có `roomCodes` gồm `['P.101', 'P.102']`.
     - Assert lọc `?roomIds={p101.id}` chỉ trả 2 người phòng P.101; lọc `?newResidentsWithinDays=5` trả đúng cư dân mới vào theo `UTC+7`.
2. **Export `CSV` & `XLSX` (`exceljs`) thực tế từ DB:**
   - `POST /export` với `{ format: 'CSV' }` (có cư dân tên bắt đầu bằng `=cmd` hoặc địa chỉ bắt đầu bằng `+84`) → assert HTTP `200`, byte đầu `0xEF 0xBB 0xBF`, ngày `DD/MM/YYYY`, có tiền tố `'` chống formula injection, tiếng Việt có dấu chuẩn, `X-Export-Row-Count === '4'`, `X-Export-Missing-Count === '2'`, và có 1 bản ghi `AuditLog` (`action === 'RESIDENCE_REPORT_EXPORTED'`, `newData` không chứa chuỗi CCCD).
   - `POST /export` với `{ format: 'XLSX', roomIds: [p101.id] }` → assert HTTP `200`, đọc ngược buffer bằng `new ExcelJS.Workbook().xlsx.load(buf)` xác minh worksheet `'Danh sách tạm trú'`, giữ nguyên số `0` đầu `079201012345` (`numFmt === '@'`), ngày `DD/MM/YYYY`, chống formula injection.
3. **Nhắc nhở `POST /remind` đúng người (dedup `userId`) & Chống spam user ngoài khu trọ:**
   - `POST /remind` với `{}` → assert `sentCount === 2` (Co-Resident 1 ở 2 phòng nhưng chỉ nhận **đúng 1 Notification** kèm `metadata.roomCodes = ['P.101', 'P.102']`!), kiểm tra trực tiếp `prisma.notification.findMany` có đúng 2 bản ghi `eventType === 'RESIDENCE_INFO_REMINDER'` và có 1 bản ghi `AuditLog` (`RESIDENCE_REMINDER_SENT`).
   - `POST /remind` với `residentUserIds` chứa cư dân của Property B hoặc Co-Resident 2 đã rời phòng (`leftAt != null`) → assert `400 INVALID_RESIDENT_RECIPIENTS` và **0 notification mới** được tạo.
   - `POST /remind` với `residentUserIds` gồm Chủ HĐ 1 (đủ hồ sơ) + Co-Resident 1 (thiếu hồ sơ) → assert `200 OK`, `sentCount === 1`, `skippedCompleteCount === 1`, `skippedCompleteUserIds` chứa Chủ HĐ 1.
4. **Anti-IDOR (`BR-04`):**
   - Landlord B gọi cả 3 endpoints (`GET /residence-report`, `POST /export`, `POST /remind`) trên `propertyA.id` → cả 3 đều trả `404 PROPERTY_NOT_FOUND`.
   - Landlord A gọi trên UUID khu trọ không tồn tại → trả `404 PROPERTY_NOT_FOUND`.

- [ ] **Step 2: Run PostgreSQL integration test suite**

Run: `npx tsx --test tests/residence-reports/residence-report-db.integration.test.ts`
Expected: All tests PASS against live PostgreSQL.

- [ ] **Step 3: Commit**

```bash
git add tests/residence-reports/residence-report-db.integration.test.ts
git commit -m "test(residence-reports): add PostgreSQL integration tests for reporting, exceljs export, reminders, and Anti-IDOR"
```

---

### Task 6: Verification Gate & Kiểm tra Phạm vi trước khi Bàn giao

**Files:**
- Verify all files against `AGENTS.md`, `CONTRIBUTING.md`, `docs/openapi/residence-reports.yaml`.

- [ ] **Step 1: Chạy đủ 5 lệnh kiểm chứng bắt buộc**

```bash
npm run typecheck && npm run build && npm test && npm run db:check && git diff --check
```

Expected:
- `npm run typecheck`: exit 0 (0 lỗi TypeScript)
- `npm run build`: exit 0 (`dist/` biên dịch sạch)
- `npm test`: exit 0 (toàn bộ test cũ + mới PASS 100%)
- `npm run db:check`: exit 0 (kết nối PostgreSQL thành công)
- `git diff --check`: exit 0 (không lỗi trailing whitespace / conflict markers)

- [ ] **Step 2: Kiểm tra `git status` & ranh giới chống xung đột**

Run: `git status`
Expected: Chỉ gồm các file trong `docs/superpowers/*`, `docs/openapi/residence-reports.yaml`, `package.json`, `package-lock.json` (chỉ thêm `exceljs`), `src/modules/residence-reports/*`, `tests/residence-reports/*`, và `src/app.ts` (2 dòng mount router). Không thay đổi `prisma/schema.prisma`, `src/common/*`, hay module của các PR khác.
