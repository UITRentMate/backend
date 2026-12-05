# Technical Design Specification: Xuất danh sách Khai báo Tạm trú (UC-37) & Nhắc bổ sung CCCD (BE-P4-06)

- **Mã Issue:** `UITRentMate/backend#56` (`[BE-P4-06] Xuất danh sách Khai báo Tạm trú (UC-37) & Nhắc bổ sung CCCD`)
- **Tác giả:** Feature Architect (đối chiếu quyết định Cổng #1 đã chốt giữa Owner & Team Lead)
- **Ngày lập / Phê duyệt:** 2026-12-03
- **Nhánh triển khai:** `feat/be-p4-06-residence-reports` (tách trực tiếp từ `origin/staging` commit `f224edd7c0b1024450778f653d41c60c58326d31`, đã có `BE-P4-00` PR #59)
- **Module mục tiêu:** `src/modules/residence-reports/`
- **Đặc tả OpenAPI 3.1:** [docs/openapi/residence-reports.yaml](../../openapi/residence-reports.yaml)
- **Kế hoạch triển khai:** [docs/superpowers/plans/2026-12-03-residence-reports.md](../plans/2026-12-03-residence-reports.md)
- **Trạng thái:** `Approved (Refine Final — 2026-12-03)`

---

## 1. Mục tiêu Nghiệp vụ & Phạm vi

Xây dựng phân hệ **Xuất danh sách Khai báo Tạm trú & Nhắc bổ sung CCCD** (`UC-37`, `BR-04`, `API-09 / RESIDENT-01`) dành riêng cho **Chủ trọ (`LANDLORD`)** quản lý khu trọ thuộc quyền sở hữu của mình:

1. **Xem trước báo cáo tạm trú & cảnh báo thiếu hồ sơ (`GET /api/v1/properties/:propertyId/residence-report`):**
   - Tổng hợp toàn bộ cư dân đang cư trú hợp lệ tại khu trọ gồm cả **Chủ hợp đồng (`CONTRACT_HOLDER`)** và **Người ở cùng còn ở (`CO_RESIDENT`, `leftAt IS NULL`)** từ các hợp đồng `ACTIVE` hoặc `LIQUIDATING`.
   - Kiểm tra 5 trường nhân thân bắt buộc (`idCardNumber`, `idCardIssuedDate`, `idCardIssuedPlace`, `dateOfBirth`, `address`), gắn `missingFields[]` cho từng bản ghi cư trú và tổng hợp `summary` + `missingRequiredData` (`missingCount`, `incompleteResidents` khử trùng lặp theo `userId`).
   - Hỗ trợ bộ lọc `roomIds`, `residentUserIds`, `newResidentsWithinDays` (theo lịch Việt Nam `UTC+7`), `onlyMissingData`.
2. **Xuất file danh sách tạm trú tải trực tiếp (`POST /api/v1/properties/:propertyId/residence-report/export`):**
   - Xuất trực tiếp binary buffer/download cho định dạng `CSV` (UTF-8 BOM `\uFEFF`, RFC 4180, chống CSV formula injection) và `XLSX` sử dụng thư viện **`exceljs`** *(đã được Owner phê duyệt ngoại lệ `AGENTS.md` tại Cổng #1 ngày 2026-12-03)*.
   - Không tạo bảng `export_jobs`, không lưu file tạm lên Cloudinary hay ổ đĩa (tránh rò rỉ PII CCCD & tránh over-engineering).
   - Cho phép xuất ngay cả khi còn cư dân thiếu trường (kèm cột ghi rõ trạng thái hồ sơ) để Chủ trọ vẫn khai báo kịp cho nhóm cư dân đã đủ thông tin.
3. **Nhắc nhở cư dân bổ sung hồ sơ CCCD (`POST /api/v1/properties/:propertyId/residence-report/remind`):**
   - Gửi `Notification` In-App với `eventType = 'RESIDENCE_INFO_REMINDER'` tới danh sách `residentUserIds` được chọn (hoặc toàn bộ cư dân còn thiếu trường của khu trọ nếu bỏ trống `residentUserIds`), khử trùng lặp theo `userId` (mỗi công dân nhận tối đa 1 thông báo/lần gọi, gộp danh sách phòng liên quan nếu ở nhiều phòng).
   - Xác minh chặt toàn bộ `residentUserIds` thực sự đang cư trú tại khu trọ `propertyId` (chống spam người ngoài khu trọ), tự động bỏ qua cư dân đã đủ hồ sơ (`skippedCompleteUserIds`), liệt kê rõ từng trường còn thiếu và hướng dẫn cập nhật qua `PUT /api/v1/users/me`.

### Ngoài phạm vi (Out of Scope)
- Nộp tờ khai trực tiếp lên cổng Dịch vụ công Quốc gia / VNeID.
- Hàng đợi xuất file bất đồng bộ (`export_jobs`) hoặc lưu trữ file xuất trên Cloudinary/S3.
- Cooldown chống spam 24h cho `POST /remind` (chưa áp đặt ở v1 theo quyết định Q4).
- Thay đổi `prisma/schema.prisma`, tạo migration mới hoặc sửa các module đang có PR mở (`repair-tickets`, `rental-requests`, `contracts`, `deposits`, `phase3-timers.ts`).

---

## 2. Ranh giới Kiến trúc & Đối chiếu Schema hiện tại (Single Source of Truth)

### 2.1. Zero DB Schema Drift — Đối chiếu trực tiếp `prisma/schema.prisma`
Kiểm tra trực tiếp trên `origin/staging` (`f224edd7c0b1024450778f653d41c60c58326d31`, đã merge `BE-P4-00` PR #59):

| Model / Bảng | Cột thực tế dùng trong `#56` | Lưu ý & Hệ quả thiết kế |
|---|---|---|
| `Property` (`properties`) | `id (Uuid)`, `landlordId (Uuid)`, `name (VarChar(200))`, `address (Text)`, `status` | Kiểm tra sở hữu bằng `findFirst({ where: { id: propertyId, landlordId } })` → không khớp trả `404 PROPERTY_NOT_FOUND` (khớp `OWNERSHIP_ERRORS.PROPERTY` trong `src/common/ownership.ts`). |
| `Room` (`rooms`) | `id (Uuid)`, `propertyId (Uuid)`, `roomCode (VarChar(50))`, `floor (Int?)` | Nối từ `Contract.roomId` → `Room.propertyId`. Không loại trừ phòng theo `isArchived` nếu vẫn còn hợp đồng `ACTIVE`/`LIQUIDATING` đang ở thực tế. |
| `Contract` (`contracts`) | `id (Uuid)`, `roomId (Uuid)`, `tenantId (Uuid)`, `startDate (@db.Date)`, `endDate (@db.Date)`, `status (VarChar(32))`, `activatedAt (@db.Timestamptz(6)?)` | Lọc `status: { in: ['ACTIVE', 'LIQUIDATING'] }`, `room: { propertyId }`. Ngày vào ở của `CONTRACT_HOLDER` là `activatedAt ?? startDate`. Đã có sẵn `@@index([status, endDate])`. |
| `ContractResident` (`contract_residents`) | `contractId (Uuid)`, `userId (Uuid)`, `joinedAt (@db.Timestamptz(6))`, `leftAt (@db.Timestamptz(6)?)`, `@@id([contractId, userId])` | **LƯU Ý QUAN TRỌNG:** Schema thực tế **KHÔNG có cột `relationship`**. Bảng chỉ lưu người ở cùng (`CO_RESIDENT`); luôn lọc `leftAt: null` và defensive-skip nếu `userId === contract.tenantId`. |
| `User` (`users`) | `id`, `fullName`, `phone`, `dateOfBirth (@db.Date?)`, `address (Text?)`, `idCardNumber (VarChar(20)?)`, `idCardIssuedDate (@db.Date?)`, `idCardIssuedPlace (VarChar(200)?)` | Dùng explicit `select` — **tuyệt đối không** select/trả về `passwordHash`, `password_hash`, `email`, `hasBadDebt`, `avatarCloudinaryPublicId`. |
| `Notification` (`notifications`) | `recipientId`, `title (VarChar(200))`, `eventType (VarChar(40))`, `payload (JsonB?)` | Hằng số `NOTIFICATION_EVENT_TYPE.RESIDENCE_INFO_REMINDER` (23 ký tự, category `SYSTEM`) đã có sẵn trong `src/common/constants/admin-complaint.constants.ts` và `phase3-status.ts`. Dùng `createNotificationsBatch` từ `src/common/utils/notification.util.ts`. |
| `AuditLog` (`audit_logs`) | `actorId`, `entityType (VarChar(60))`, `entityId (Uuid)`, `action (VarChar(60))`, `oldData`, `newData` | Dùng `recordAuditLog` từ `src/common/utils/audit-log.util.ts` với `entityType: 'PROPERTY'`, `entityId: propertyId` (không lưu giá trị CCCD vào `newData`). |

### 2.2. Phê duyệt Ngoại lệ Dependency (`exceljs` — Q1 Gate #1)
- Tại Cổng #1 (2026-12-03), **Owner đã chính thức phê duyệt ngoại lệ `AGENTS.md`** cho phép `Feature Builder` cài đặt duy nhất gói **`exceljs`** vào `package.json` và `package-lock.json` trên nhánh `feat/be-p4-06-residence-reports`.
- Tuyệt đối **không** cài thêm gói nào khác ngoài `exceljs` (ví dụ không cài `xlsx`/SheetJS cũ). `exceljs` cung cấp sẵn TypeScript types nên không cần cài `@types/exceljs`.

### 2.3. Kiến trúc Phân tầng & Chống Xung đột giữa các PR
Tuân thủ nghiêm ngặt `AGENTS.md` và `docs/folder_structure.md`:

```text
Request ──► residence-report.routes.ts (requireRole('LANDLORD'))
              ──► residence-report.controller.ts (Zod validate, headers binary download)
                    ──► residence-report.service.ts (Anti-IDOR, dual-dedup, sort, UTC+7 filter, missingFields, remind, audit)
                          ├──► residence-report.repository.ts (Prisma Singleton, explicit select, createNotificationsBatch, recordAuditLog)
                          └──► residence-report.exporter.ts (CSV UTF-8 BOM + Formula Injection guard + ExcelJS XLSX builder)
                                ──► PostgreSQL
```

- **Cô lập tuyệt đối chống conflict với PR #42, #44, #45:**
  - Toàn bộ mã nguồn mới nằm gọn trong `src/modules/residence-reports/` và `tests/residence-reports/`.
  - **Không sửa** `prisma/schema.prisma`, `src/common/constants/*`, `src/common/utils/*`, `src/infrastructure/scheduler/phase3-timers.ts`, hay bất kỳ module nào khác.
  - `src/app.ts` chỉ thêm **2 dòng** (1 import `residenceReportRouter` theo thứ tự alphabet và 1 `app.use(residenceReportRouter);`).
  - Header `Access-Control-Expose-Headers: Content-Disposition, X-Export-Row-Count, X-Export-Missing-Count` được đặt trực tiếp tại controller của endpoint `/export`, không sửa middleware CORS toàn cục trong `src/app.ts`.
  - Ngoài phạm vi module, chỉ cập nhật `package.json` + `package-lock.json` cho duy nhất gói `exceljs` đã được Owner phê duyệt.
- Theo ràng buộc kiến trúc riêng của feature `residence-reports` (nhằm tách biệt tầng data access và thuận tiện unit test), `residence-report.service.ts` **không import** `src/infrastructure/database/prisma.ts` (có static guard test), dù `AGENTS.md §2.2` vẫn cho phép Service gọi Prisma singleton trực tiếp ở các module khác khi phù hợp.

---

## 3. Thiết kế Logic Nghiệp vụ Chi tiết

### 3.1. Tập hợp Cư dân Hợp lệ, Quy tắc Khử trùng lặp 2 tầng (Q3) & Sắp xếp
1. **Truy vấn 1 lần chống N+1 (`prisma-patterns` / `backend-patterns`):**
   - Kiểm tra quyền sở hữu `Property` theo `(propertyId, landlordId)` → không có ném `404 PROPERTY_NOT_FOUND`.
   - Trong `ResidenceReportRepository.findActiveContractsWithResidents(propertyId, roomIds?)`: 1 truy vấn `prisma.contract.findMany` với explicit `select`:
     - `where`: `{ status: { in: ['ACTIVE', 'LIQUIDATING'] }, room: { propertyId, ...(roomIds?.length ? { id: { in: roomIds } } : {}) } }`.
     - Lấy `room: { select: { id, roomCode } }`, `tenant: { select: RESIDENT_USER_SELECT }`, `contractResidents: { where: { leftAt: null }, select: { userId, joinedAt, user: { select: RESIDENT_USER_SELECT } } }`.
2. **Trích xuất ứng viên cư trú (Q2):**
   - Từ mỗi hợp đồng (`ACTIVE` hoặc `LIQUIDATING`):
     - Luôn thêm **Chủ hợp đồng (`CONTRACT_HOLDER`)**: `moveInSource = contract.activatedAt ? 'TIMESTAMP' : 'DATE_ONLY'`, `moveInRaw = contract.activatedAt ?? contract.startDate`. (Hợp đồng `LIQUIDATING` vẫn giữ Chủ hợp đồng cho đến khi chuyển sang `TERMINATED`).
     - Với từng phần tử trong `contractResidents` (`leftAt IS NULL`): nếu `resident.userId !== contract.tenantId`, thêm **Người ở cùng (`CO_RESIDENT`)**: `moveInSource = 'TIMESTAMP'`, `moveInRaw = resident.joinedAt`.
3. **Quy tắc Khử trùng lặp 2 tầng (chốt theo Q3):**
   - **Tầng 1 — Bảng báo cáo `GET /residence-report` (`residents[]`) và File xuất `CSV`/`XLSX`:**
     - Khử trùng lặp theo cặp **`(roomId, userId)`**: nếu cùng 1 `userId` xuất hiện nhiều lần trong **cùng 1 phòng**, ưu tiên `CONTRACT_HOLDER` (`0`) trước `CO_RESIDENT` (`1`), sau đó `moveInDate ASC`, `contractId ASC`.
     - Nếu 1 `userId` thuê hoặc ở ghép hợp lệ tại **2 phòng khác nhau** (ví dụ `P.101` và `P.102`) trong cùng khu trọ, **giữ đủ cả 2 dòng theo từng phòng** để tờ khai tạm trú không bị thiếu phòng.
   - **Tầng 2 — Cảnh báo thiếu hồ sơ (`summary`, `missingRequiredData.incompleteResidents`) và Gửi nhắc nhở (`POST /remind`):**
     - Khử trùng lặp theo **`userId`**: mỗi công dân chỉ được tính 1 lần trong `summary.totalResidents`, `summary.completeCount`, `summary.missingCount`, `summary.missingFieldBreakdown`, `missingRequiredData.incompleteResidents` và nhận **tối đa 1 `Notification`** trong `POST /remind`.
     - Khi 1 `userId` xuất hiện ở nhiều phòng, bản ghi đại diện chọn vai trò ưu tiên cao nhất (`CONTRACT_HOLDER` trước `CO_RESIDENT`), `roomId`/`roomCode` là phòng đầu tiên theo `roomCode ASC`, đồng thời gộp toàn bộ mã phòng vào mảng `roomCodes: string[]` (đã khử trùng lặp và sắp xếp `roomCode ASC`, ví dụ `['P.101', 'P.102']`).
4. **Thứ tự sắp xếp xác định (Deterministic Sort):**
   - Cho mảng `residents[]` và file xuất:
     1. `roomCode ASC` (`localeCompare('vi', { numeric: true, sensitivity: 'base' })`, tie-break codepoint).
     2. `residentRole` (`CONTRACT_HOLDER` trước `CO_RESIDENT`).
     3. `fullName ASC` (`localeCompare('vi', { sensitivity: 'base' })`, tie-break codepoint).
     4. `userId ASC`, `roomId ASC`.
   - Cho `incompleteResidents[]` và `notifiedResidents[]`: sắp xếp cùng quy tắc theo `roomCode` đại diện (`roomCodes[0]`) `ASC`, `residentRole`, `fullName ASC`, `userId ASC`.

### 3.2. Bộ lọc `newResidentsWithinDays` theo Múi giờ Việt Nam (`UTC+7`)
Tái sử dụng đúng tư duy dương lịch `UTC+7` của `src/common/utils/billing.util.ts` (`VN_TIMEZONE_OFFSET_MS = 7 * 60 * 60 * 1000`, `DAY_MS = 86_400_000`):
- **Hàm `toVietnamCalendarDate(value: Date, isDateOnly: boolean): { isoDate: string; dayIndex: number }`:**
  - Nếu `isDateOnly === true` (`Contract.startDate`, `User.dateOfBirth`, `User.idCardIssuedDate` là `@db.Date` lưu tại `00:00:00.000Z`): đọc trực tiếp `getUTCFullYear()`, `getUTCMonth()`, `getUTCDate()`.
  - Nếu `isDateOnly === false` (`Contract.activatedAt`, `ContractResident.joinedAt`, `now` là `@db.Timestamptz(6)`): cộng `+7 giờ` (`new Date(value.getTime() + VN_TIMEZONE_OFFSET_MS)`) rồi đọc `getUTCFullYear()`, `getUTCMonth()`, `getUTCDate()`.
  - Trả về `isoDate = 'YYYY-MM-DD'` và `dayIndex = Math.floor(Date.UTC(y, m - 1, d) / DAY_MS)`.
- **Điều kiện lọc khi có `newResidentsWithinDays = N` (`1 <= N <= 3650`):**
  - `todayVnDayIndex = toVietnamCalendarDate(now, false).dayIndex`
  - `cutoffDayIndex = todayVnDayIndex - N`
  - Giữ bản ghi cư trú khi `resident.moveInDayIndex >= cutoffDayIndex` (tính gộp biên `N` ngày lịch VN gần nhất; ví dụ `now = 2026-12-03T17:00:00.000Z` = `2026-12-04 00:00+07:00`, `N = 7` → giữ mọi cư dân có ngày vào ở `UTC+7 >= 2026-11-27`, loại `2026-11-26 23:59:59+07:00`).
- **Thứ tự áp dụng bộ lọc:**
  1. Lọc `roomIds` tại DB trong phạm vi `propertyId` (cô lập Anti-IDOR).
  2. Khử trùng lặp theo `(roomId, userId)`.
  3. Lọc `residentUserIds` (nếu có).
  4. Lọc `newResidentsWithinDays` (nếu có).
  5. Tính `missingFields` cho từng dòng; nếu `onlyMissingData === true` (chỉ có trên `GET`), lọc `residents` còn các dòng `missingFields.length > 0`.
  6. Từ tập `residents` sau lọc, tính `summary` (`totalRecords = residents.length`, gom nhóm duy nhất theo `userId` để tính `totalResidents = completeCount + missingCount` và `missingFieldBreakdown`) cùng `missingRequiredData` (`missingCount`, `incompleteResidents` khử trùng lặp theo `userId`).

### 3.3. Kiểm tra 5 Trường Nhân thân Bắt buộc (`missingRequiredData` — `UC-37`)
Danh sách hằng số chuẩn `RESIDENCE_REQUIRED_FIELDS` theo đúng thứ tự cố định:

| Thứ tự | Tên trường (`field`) | Nhãn tiếng Việt (hiển thị CSV/XLSX & Notification) | Điều kiện coi là thiếu |
|---|---|---|---|
| 1 | `idCardNumber` | `Số CCCD/CMND` | `value === null \|\| value.trim() === ''` |
| 2 | `idCardIssuedDate` | `Ngày cấp CCCD` | `value === null` |
| 3 | `idCardIssuedPlace` | `Nơi cấp CCCD` | `value === null \|\| value.trim() === ''` |
| 4 | `dateOfBirth` | `Ngày sinh` | `value === null` |
| 5 | `address` | `Địa chỉ thường trú` | `value === null \|\| value.trim() === ''` |

- `isComplete = missingFields.length === 0`.
- `summary.totalResidents === summary.completeCount + summary.missingCount` (bất biến luôn đúng theo `userId` duy nhất), và `summary.missingCount === missingRequiredData.missingCount === missingRequiredData.incompleteResidents.length`.
- `summary.totalRecords === residents.length` (tổng số dòng khai báo theo `(roomId, userId)`).

### 3.4. Thiết kế Xuất File An toàn (`CSV` UTF-8 BOM & `ExcelJS` XLSX)

#### 3.4.1. Cấu trúc 12 Cột Xuất File (Định dạng ngày `DD/MM/YYYY` chuẩn Mẫu CT01 VN — Q5)
| STT | Tiêu đề cột | Nguồn & Định dạng | Độ rộng cột (`XLSX`) | Định dạng ô (`XLSX` `numFmt`) |
|---|---|---|---|---|
| 1 | `STT` | Số nguyên `1, 2, 3...` | `6` | Mặc định |
| 2 | `Mã phòng` | `roomCode` (chuỗi text) | `14` | `'@'` |
| 3 | `Vai trò` | `'Chủ hợp đồng'` / `'Người ở cùng'` | `18` | Mặc định |
| 4 | `Họ và tên` | `fullName` | `26` | Mặc định |
| 5 | `Ngày sinh` | `DD/MM/YYYY` (hoặc `''`) | `14` | `'@'` |
| 6 | `Số CCCD/CMND` | `idCardNumber` (chuỗi text, giữ số `0` đầu) | `18` | `'@'` |
| 7 | `Ngày cấp CCCD` | `DD/MM/YYYY` (hoặc `''`) | `15` | `'@'` |
| 8 | `Nơi cấp CCCD` | `idCardIssuedPlace` | `32` | Mặc định |
| 9 | `Địa chỉ thường trú` | `address` | `40` | Mặc định |
| 10 | `Số điện thoại` | `phone` (chuỗi text, giữ số `0` đầu) | `16` | `'@'` |
| 11 | `Ngày bắt đầu cư trú` | `DD/MM/YYYY` theo lịch `UTC+7` | `20` | `'@'` |
| 12 | `Trạng thái hồ sơ` | `'Đầy đủ'` hoặc `'Thiếu: Số CCCD/CMND, ...'` | `38` | Mặc định |

#### 3.4.2. Chống CSV / Excel Formula Injection & UTF-8 BOM (`security-review`)
- **Hàm `sanitizeSpreadsheetCell(raw: string): string`:**
  - Áp dụng cho **cả CSV và XLSX** đối với mọi ô chuỗi dữ liệu.
  - Nếu chuỗi khớp `/^[\t\r\n ]*[=+\-@]/` hoặc bắt đầu bằng `\t` / `\r`: gắn tiền tố dấu nháy đơn `'` (`"'" + raw`) để vô hiệu hóa thực thi công thức (DDE/CSV Injection) trên Microsoft Excel, LibreOffice Calc và Google Sheets.
  - Chuỗi bình thường (kể cả số CCCD `079200012345`, SĐT `0901234567`, ngày `15/05/2000`) không bị thay đổi.
- **Hàm `escapeCsvCell(raw: string): string`:**
  - Chạy `sanitizeSpreadsheetCell(raw)`.
  - Nếu chứa `"`, `,`, `\r`, hoặc `\n`: thay mọi `"` thành `""` và bọc `"..."` theo RFC 4180.
- **Đóng gói CSV (`buildResidenceReportCsv(rows)`):**
  - Ghép dòng header + các dòng dữ liệu bằng `\r\n`, kết thúc bằng `\r\n`.
  - Gắn tiền tố UTF-8 BOM `\uFEFF` (`Buffer.from('\uFEFF' + csvBody, 'utf8')`) → 3 byte đầu luôn là `0xEF 0xBB 0xBF`, mở trực tiếp trên Excel Windows hiển thị tiếng Việt có dấu chuẩn xác.

#### 3.4.3. Xuất `.xlsx` bằng `exceljs` (`buildResidenceReportXlsx(rows): Promise<Buffer>`)
- Khởi tạo `new ExcelJS.Workbook()`, thiết lập `creator = 'RentMate'`, `created = now`, thêm 1 worksheet tên `'Danh sách tạm trú'`.
- Khai báo đủ 12 cột với `header`, `key`, `width` theo bảng Mục 3.4.1; gắn `numFmt = '@'` cho các cột text/định danh (`roomCode`, `dateOfBirth`, `idCardNumber`, `idCardIssuedDate`, `phone`, `moveInDate`) để tuyệt đối không rụng số `0` đầu của CCCD/SĐT và không bị Excel tự chuyển ngày sai locale.
- Định dạng hàng tiêu đề (row 1): in đậm (`font: { bold: true }`), nền nhạt (`fill` solid `#EEF2F7`), căn giữa theo chiều dọc, `wrapText: true`, cố định dòng tiêu đề (`views: [{ state: 'frozen', ySplit: 1 }]`).
- Thêm từng dòng dữ liệu đã qua `sanitizeSpreadsheetCell` (ép mọi cột định danh là `string`, giữ nguyên số `0` đầu) và xuất qua `const raw = await workbook.xlsx.writeBuffer(); return Buffer.isBuffer(raw) ? raw : Buffer.from(raw);`.

#### 3.4.4. Tên file & HTTP Headers an toàn (Chống Header Injection)
- `filenameSlug`: chuyển tên khu trọ về không dấu ASCII lowercase (`normalize('NFD').replace(/[\u0300-\u036f]/g, '')` + đổi `đ/Đ` thành `d`), thay ký tự ngoài `[a-z0-9]` bằng `-`, gom `-` liên tiếp, cắt tối đa 48 ký tự, fallback `'property'`.
- `dateStamp`: `YYYYMMDD` theo lịch Việt Nam `UTC+7`.
- `filename = "khai-bao-tam-tru-${filenameSlug}-${dateStamp}.${ext}"` — chỉ chứa `[a-z0-9-.]`, tuyệt đối không thể chèn CRLF (`\r\n`) hay `"`.
- Response headers:
  - `Content-Type`: `text/csv; charset=utf-8` (CSV) hoặc `application/vnd.openxmlformats-officedocument.spreadsheetml.sheet` (XLSX)
  - `Content-Disposition`: `attachment; filename="<filename>"`
  - `Content-Length`: `<buffer.length>` (luôn gắn bắt buộc trên mọi response `200`)
  - `Cache-Control`: `no-store`
  - `X-Content-Type-Options`: `nosniff`
  - `X-Export-Row-Count`: `<rows.length>` (số dòng trong file theo `(roomId, userId)`)
  - `X-Export-Missing-Count`: `<uniqueMissingCount>` (số công dân duy nhất còn thiếu thông tin trong tập xuất)
  - `Access-Control-Expose-Headers`: `Content-Disposition, X-Export-Row-Count, X-Export-Missing-Count`

### 3.5. Luồng Nhắc bổ sung Thông tin (`POST /remind`)
1. Xác thực `requireRole('LANDLORD')` → kiểm tra sở hữu `propertyId` (`404 PROPERTY_NOT_FOUND`).
2. Nạp toàn bộ cư dân đang cư trú hợp lệ tại `propertyId` (`ACTIVE`/`LIQUIDATING`, `leftAt IS NULL`) rồi gom nhóm duy nhất theo `userId` (kèm mảng `roomCodes[]` đã sắp xếp `roomCode ASC`).
3. Xác định tập mục tiêu:
   - Nếu request **có** `residentUserIds` (mảng không rỗng, tối đa 200 UUID, tự động khử trùng lặp):
     - Xác minh **100% `userId`** trong mảng nằm trong tập cư dân hiện tại của `propertyId`.
     - Nếu có ít nhất 1 `userId` không thuộc tập cư dân hiện tại (user không tồn tại, user khu trọ khác, người đã rời phòng `leftAt != null`, hoặc hợp đồng `TERMINATED`/`DRAFT`) → **từ chối toàn bộ request** với `400 INVALID_RESIDENT_RECIPIENTS` (không gửi thông báo một phần, không tiết lộ UUID có tồn tại ở khu trọ khác hay không).
     - Tách thành `toNotify` (`missingFields.length > 0`) và `skippedCompleteUserIds` (`missingFields.length === 0`).
   - Nếu request **bỏ trống** `residentUserIds` (`undefined`):
     - Tự động chọn toàn bộ cư dân (duy nhất theo `userId`) có `missingFields.length > 0` tại khu trọ; `skippedCompleteUserIds = []`.
4. Nếu `toNotify.length > 0`, `ResidenceReportService` điều phối giao dịch nguyên tử nhiều bảng theo `AGENTS.md §2.2` thông qua `ResidenceReportRepository.withTransaction(async (tx) => ...)` (lưu ý: `AGENTS.md §2.2` vẫn cho phép Service gọi Prisma singleton trực tiếp khi phù hợp; việc không import trực tiếp `prisma` trong `ResidenceReportService` là **ràng buộc kiến trúc riêng của feature `residence-reports`** nhằm tách biệt data access và thuận tiện unit test):
   - Gọi `ResidenceReportRepository.createReminderNotificationsInTx(tx, inputs)` (bên trong gọi `createNotificationsBatch(tx, inputs)`) với **đúng 1 thông báo/người**:
     - `eventType: NOTIFICATION_EVENT_TYPE.RESIDENCE_INFO_REMINDER`
     - `title: "Nhắc bổ sung thông tin khai báo tạm trú - ${property.name}"`
     - `payload`:
       ```ts
       {
         content: `Khu trọ ${property.name} (phòng ${resident.roomCodes.join(', ')}) nhắc bạn bổ sung các trường còn thiếu: ${missingLabels.join(', ')}. Vui lòng cập nhật hồ sơ cá nhân tại PUT /api/v1/users/me.${customMessage ? ` Ghi chú từ chủ trọ: ${customMessage}` : ''}`,
         actionUrl: '/profile',
         relatedEntityType: 'PROPERTY',
         relatedEntityId: property.id,
         metadata: {
           propertyId: property.id,
           propertyName: property.name,
           roomCode: resident.roomCodes[0],
           roomCodes: resident.roomCodes,
           missingFields: resident.missingFields,
           updateEndpoint: 'PUT /api/v1/users/me',
         },
       }
       ```
   - Gọi `ResidenceReportRepository.recordReminderAuditInTx(tx, { actorId: currentUser.id, propertyId: property.id, sentCount, recipientIds: toNotify.map(r => r.userId), skippedCompleteCount: skippedCompleteUserIds.length })` (bên trong gọi `recordAuditLog(tx, ...)` với `entityType: 'PROPERTY'`, `action: 'RESIDENCE_REMINDER_SENT'`).
5. Trả về `200 OK` kèm `notifiedResidents` (có cả `roomCode` và `roomCodes`) và `skippedCompleteUserIds`. Không áp đặt cooldown 24h ở v1 (Q4).

---

## 4. Ma trận Phân quyền, Anti-IDOR & Bảo mật (`security-review`)

| Endpoint | Middleware | Chủ trọ sở hữu `propertyId` | Chủ trọ khác | `TENANT` | `ADMIN` | Tài khoản `LOCKED` | Thiếu/sai JWT |
|---|---|---|---|---|---|---|---|
| `GET /api/v1/properties/:propertyId/residence-report` | `requireRole('LANDLORD')` | `200 OK` | `404 PROPERTY_NOT_FOUND` | `403 FORBIDDEN` | `403 FORBIDDEN` | `403 ACCOUNT_LOCKED` | `401 UNAUTHORIZED` |
| `POST /api/v1/properties/:propertyId/residence-report/export` | `requireRole('LANDLORD')` | `200 OK` (binary) | `404 PROPERTY_NOT_FOUND` | `403 FORBIDDEN` | `403 FORBIDDEN` | `403 ACCOUNT_LOCKED` | `401 UNAUTHORIZED` |
| `POST /api/v1/properties/:propertyId/residence-report/remind` | `requireRole('LANDLORD')` | `200 OK` | `404 PROPERTY_NOT_FOUND` | `403 FORBIDDEN` | `403 FORBIDDEN` | `403 ACCOUNT_LOCKED` | `401 UNAUTHORIZED` |

### Danh sách Kiểm soát Bảo mật Bắt buộc
1. **Anti-IDOR (`BR-04`):** Không phân biệt "khu trọ không tồn tại" với "khu trọ thuộc chủ khác" — cả hai đều trả `404 PROPERTY_NOT_FOUND`.
2. **Bảo vệ PII CCCD:**
   - Gắn `Cache-Control: no-store` trên cả `GET /residence-report` và `POST /residence-report/export`.
   - Tuyệt đối không ghi log số CCCD, ngày sinh, địa chỉ ra `console.log` hoặc `AuditLog.newData`.
   - Tuyệt đối không select hoặc trả về `passwordHash` / `password_hash`.
3. **Chống CSV/Excel Formula Injection:** Mọi ô dữ liệu văn bản (`fullName`, `address`, `idCardIssuedPlace`, `roomCode`, `phone`, `idCardNumber`) đều qua `sanitizeSpreadsheetCell` trước khi ghi ra `.csv` và `.xlsx`.
4. **Chống HTTP Header Injection:** Tên file xuất trong `Content-Disposition` được chuẩn hóa về slug ASCII thuần `[a-z0-9-]`.
5. **Input Validation (Zod `.strict()` & Request Content-Type Guard):** Từ chối trường thừa trong body `POST /export` và `POST /remind`; giới hạn `roomIds <= 200`, `residentUserIds <= 200`, `newResidentsWithinDays ∈ [1, 3650]`, `customMessage <= 300` ký tự (trước khi trim, từ chối chuỗi chỉ gồm khoảng trắng); từ chối query parameter rỗng (ví dụ `?newResidentsWithinDays=`, `?onlyMissingData=`, `?roomIds=`) với `400 VALIDATION_ERROR`; và chặn mọi `POST` request có body (`Content-Length > 0` hoặc `Transfer-Encoding`) nhưng thiếu hoặc sai `Content-Type: application/json` bằng `415 UNSUPPORTED_MEDIA_TYPE` (chỉ mặc định `{}` khi request thực sự không có body).
6. **Chống Spam User Ngoài Khu Trọ:** `POST /remind` xác minh 100% `residentUserIds` thuộc tập cư dân hiện tại của `propertyId` trước khi ghi bất kỳ `Notification` nào.

---

## 5. Đặc tả Mã Lỗi `ApiError` Chuẩn

| HTTP | `code` | Ngữ cảnh phát sinh |
|---|---|---|
| `400` | `VALIDATION_ERROR` | `propertyId` sai UUID; `roomIds`/`residentUserIds` sai UUID, rỗng khi đã truyền (`?roomIds=`), vượt 200 phần tử hoặc mảng rỗng `[]` trên `/export` và `/remind`; `newResidentsWithinDays` rỗng hoặc không phải số nguyên trong `[1, 3650]`; `onlyMissingData` rỗng hoặc không phải boolean; `customMessage` rỗng/toàn khoảng trắng hoặc > 300 ký tự; `format` ngoài `CSV \| XLSX`; trường thừa trong JSON body |
| `400` | `INVALID_RESIDENT_RECIPIENTS` | `POST /remind`: một hoặc nhiều UUID trong `residentUserIds` không phải cư dân đang cư trú (`ACTIVE`/`LIQUIDATING`, `leftAt IS NULL`) của khu trọ `propertyId` |
| `401` | `UNAUTHORIZED` | Thiếu hoặc JWT Access Token không hợp lệ / hết hạn |
| `403` | `ACCOUNT_LOCKED` | Tài khoản không ở trạng thái `ACTIVE` |
| `403` | `FORBIDDEN` | Vai trò không phải `LANDLORD` (`TENANT` hoặc `ADMIN`) |
| `404` | `PROPERTY_NOT_FOUND` | Khu trọ không tồn tại hoặc không thuộc quyền sở hữu của Chủ trọ gọi API (Anti-IDOR) |
| `415` | `UNSUPPORTED_MEDIA_TYPE` | `POST /export` hoặc `POST /remind` gửi kèm payload (`Content-Length > 0` hoặc `Transfer-Encoding`) nhưng thiếu hoặc không phải `Content-Type: application/json` |
| `500` | `INTERNAL_ERROR` | Lỗi hệ thống không mong đợi |

---

## 6. Cấu trúc File Module & Chiến lược Kiểm thử

### 6.1. Files tạo mới / cập nhật ở giai đoạn Feature Builder
- **Cập nhật dependency (đã được Owner phê duyệt Q1):**
  - `package.json`, `package-lock.json` — Cài đặt duy nhất gói `exceljs`.
- **Tạo mới trong `src/modules/residence-reports/`:**
  - `residence-report.types.ts` — Hằng số `RESIDENCE_REQUIRED_FIELDS`, `RESIDENCE_REPORT_CONTRACT_STATUSES`, DTOs, query/body interfaces, raw DB row types.
  - `residence-report.validation.ts` — Zod schemas (`validatePropertyId`, `validateResidenceReportQuery`, `validateExportResidenceReportBody`, `validateRemindResidenceReportBody`).
  - `residence-report.exporter.ts` — `sanitizeSpreadsheetCell`, `escapeCsvCell`, `formatIsoDateToVnDisplay`, `buildExportFilename`, `buildResidenceReportCsv` (UTF-8 BOM), `buildResidenceReportXlsx` (`exceljs`, `numFmt = '@'`, async `Promise<Buffer>`).
  - `residence-report.repository.ts` — Prisma Singleton queries (`findOwnedProperty`, `findActiveContractsWithResidents`, `recordExportAuditLog`, `withTransaction`, `createReminderNotificationsInTx`, `recordReminderAuditInTx`).
  - `residence-report.service.ts` — Logic tổng hợp cư dân, khử trùng lặp 2 tầng `(roomId, userId)` vs `userId`, lọc `UTC+7` `newResidentsWithinDays`, `missingFields`, sắp xếp, xuất file, xác minh người nhận nhắc nhở, điều phối transaction qua `ResidenceReportRepository.withTransaction(...)`.
  - `residence-report.controller.ts` — Express 5 handlers cho 3 endpoints (bao gồm trả binary buffer + headers cho `/export`).
  - `residence-report.routes.ts` — Định nghĩa `residenceReportRouter` với `requireRole('LANDLORD')`.
- **Cập nhật tối thiểu:**
  - `src/app.ts` — Thêm đúng 1 dòng import `residenceReportRouter` và 1 dòng `app.use(residenceReportRouter);`.

### 6.2. Chiến lược Kiểm thử (`tests/residence-reports/`)
1. `tests/residence-reports/residence-report.exporter-validation.test.ts` — Unit tests:
   - CSV UTF-8 BOM (`0xEF 0xBB 0xBF`), tiếng Việt có dấu, định dạng ngày `DD/MM/YYYY`, RFC 4180 quotes/commas/newlines, chống CSV formula injection (`=`, `+`, `-`, `@`, `\t=`, ` =SUM(A1)`).
   - XLSX (`exceljs`): kiểm tra ZIP signature `PK\x03\x04`, đọc ngược lại qua `new ExcelJS.Workbook().xlsx.load(buffer)` xác minh tên sheet `Danh sách tạm trú`, 12 tiêu đề cột, giữ nguyên số `0` đầu của CCCD/SĐT (`numFmt === '@'` & cell string value), định dạng ngày `DD/MM/YYYY`, tiếng Việt UTF-8, chống formula injection.
   - Tên file an toàn chống Header Injection (chữ `đ/Đ`, dấu tiếng Việt, `\r\n`, `"`).
   - Zod validation cho `propertyId`, query `GET`, body `POST /export`, body `POST /remind`.
2. `tests/residence-reports/residence-report.service.test.ts` — Unit tests (mock Repository):
   - Static architecture guard: `residence-report.service.ts` không import `prisma`.
   - Kiểm tra chính xác 5 trường `missingFields` (bao gồm `null` và chuỗi toàn khoảng trắng `"   "`).
   - Bộ lọc `newResidentsWithinDays` tại biên nửa đêm Việt Nam (`UTC+7`, `16:59:59.999Z` vs `17:00:00.000Z`) cho cả `activatedAt` (`Timestamptz`), `startDate` (`@db.Date`) và `joinedAt` (`Timestamptz`).
   - **Khử trùng lặp 2 tầng (Q3):** 1 `userId` thuê/ở 2 phòng khác nhau (`P.101` và `P.102`) → `residents` có đủ **2 dòng**, nhưng `summary.totalResidents`, `missingRequiredData.incompleteResidents` và `POST /remind` chỉ tính **1 người** (gộp `roomCodes: ['P.101', 'P.102']`, gửi đúng 1 `Notification`); trong cùng 1 phòng ưu tiên `CONTRACT_HOLDER` trước `CO_RESIDENT`.
   - Anti-IDOR `404 PROPERTY_NOT_FOUND`, `POST /remind` chặn user ngoài khu trọ (`400 INVALID_RESIDENT_RECIPIENTS`) và bỏ qua cư dân đủ hồ sơ (`skippedCompleteUserIds`).
3. `tests/residence-reports/residence-report-api.test.ts` — HTTP tests qua `http.createServer(app)`:
   - Auth/RBAC (`401`, `403 ACCOUNT_LOCKED`, `403 FORBIDDEN` cho `TENANT`/`ADMIN`), `400 VALIDATION_ERROR`.
   - Kiểm tra HTTP headers của `/export` (`Content-Type`, `Content-Disposition`, `Cache-Control: no-store`, `X-Content-Type-Options: nosniff`, `X-Export-Row-Count`, `X-Export-Missing-Count`, `Access-Control-Expose-Headers`).
4. `tests/residence-reports/residence-report-db.integration.test.ts` — **PostgreSQL Live DB Integration Tests:**
   - Dữ liệu thực tế gồm `ACTIVE`, `LIQUIDATING`, `DRAFT`, `TERMINATED`, `ContractResident` (`leftAt IS NULL` và `leftAt IS NOT NULL`), và 1 cư dân ở đồng thời 2 phòng khác nhau (`P.101` & `P.102`) trong cùng khu trọ.
   - Kiểm chứng `GET /residence-report`, `POST /export` (cả `CSV` lẫn `XLSX` đọc ngược bằng `ExcelJS`), `POST /remind` (đúng 1 notification/người kèm danh sách phòng gộp, chặn user ngoài khu trọ & người đã rời phòng `400 INVALID_RESIDENT_RECIPIENTS`, bỏ qua người đủ hồ sơ), `AuditLog` không chứa CCCD, và Anti-IDOR `404 PROPERTY_NOT_FOUND`.

---

## 7. Quyết định đã chốt sau `grill-me` (Cổng duyệt #1 — 2026-12-03)

Toàn bộ 5 quyết định kỹ thuật/nghiệp vụ sau đã được Owner phê duyệt chính thức và khóa cứng cho giai đoạn triển khai (`Feature Builder`):

| # | Chủ đề | Quyết định đã chốt (Final) |
|---|---|---|
| **Q1** | Thư viện xuất `.xlsx` | **Dùng `exceljs`** — Owner đã phê duyệt ngoại lệ `AGENTS.md` cho phép `Feature Builder` cài `exceljs` vào `package.json` + `package-lock.json` trên nhánh `feat/be-p4-06-residence-reports`. Sheet `Danh sách tạm trú`, cột định danh (`CCCD`, `SĐT`, `Mã phòng`, ngày) đặt `numFmt = '@'`, áp dụng `sanitizeSpreadsheetCell` chống Formula Injection, xuất qua `workbook.xlsx.writeBuffer()`. |
| **Q2** | Chủ hợp đồng của hợp đồng `LIQUIDATING` | **Giữ Chủ hợp đồng (`CONTRACT_HOLDER`)** cho cả `ACTIVE` và `LIQUIDATING` (hợp đồng chỉ kết thúc hẳn ở `TERMINATED`); Người ở cùng (`CO_RESIDENT`) luôn lọc `leftAt IS NULL`. |
| **Q3** | Quy tắc khử trùng lặp nhiều phòng | **Khử trùng lặp 2 tầng:** (1) Trên `GET /residence-report` (`residents[]`) và file xuất `CSV`/`XLSX`, khử trùng lặp theo cặp **`(roomId, userId)`** (cùng phòng ưu tiên `CONTRACT_HOLDER`, khác phòng giữ đủ cả 2 dòng); (2) Trên `summary` (`totalResidents`, `completeCount`, `missingCount`, `missingFieldBreakdown`), `missingRequiredData` (`incompleteResidents`) và `POST /remind`, khử trùng lặp theo **`userId`** (mỗi người tính 1 lần, nhận tối đa 1 thông báo, gộp `roomCodes[]`). |
| **Q4** | `POST /remind`: người đủ hồ sơ & cooldown | User ngoài khu trọ / đã rời phòng → chặn toàn bộ `400 INVALID_RESIDENT_RECIPIENTS`; user đang cư trú nhưng đã đủ 5 trường → **tự động bỏ qua** và trả rõ trong `skippedCompleteUserIds`. **Chưa áp đặt cooldown 24h ở v1.** |
| **Q5** | `AuditLog` & Định dạng ngày xuất file | **Ghi `AuditLog`** (`entityType: 'PROPERTY'`, `action: 'RESIDENCE_REPORT_EXPORTED' \| 'RESIDENCE_REMINDER_SENT'`, không lưu PII CCCD trong `newData`). **API JSON dùng `YYYY-MM-DD`; file xuất `CSV`/`XLSX` hiển thị `DD/MM/YYYY`** theo mẫu CT01 Việt Nam. |
