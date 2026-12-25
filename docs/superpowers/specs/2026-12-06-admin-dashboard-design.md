# Technical Design Specification: Admin Dashboard Tổng quan & Xu hướng Vận hành (UC-38 / BE-P4-08)

- **Mã Issue:** `UITRentMate/backend#58` (`[BE-P4-08] Admin Dashboard Tổng quan & Xu hướng Vận hành (UC-38)`)
- **Tài liệu tham chiếu:** `API-16 (DASH-01..02 & Business Rules)`, `ssd-admin-dashboard.puml` (UC-38)
- **Tác giả:** Feature Architect (đối chiếu quyết định Cổng #1 đã chốt giữa Owner & Team Lead)
- **Ngày lập / Phê duyệt:** 2026-12-06
- **Nhánh triển khai:** `feat/be-p4-08-admin-dashboard` (tách trực tiếp từ `origin/staging` commit `3e309e3012e2b714dc18d815495b96eaa40cab7f`, đã có `BE-P4-00` PR #59, `BE-P3-06` PR #70, `BE-P4-05` PR #71)
- **Module mục tiêu:** `src/modules/admin-dashboard/`, `tests/admin-dashboard/`
- **Đặc tả OpenAPI 3.1:** [docs/openapi/admin-dashboard.yaml](../../openapi/admin-dashboard.yaml)
- **Kế hoạch triển khai:** [docs/superpowers/plans/2026-12-06-admin-dashboard.md](../plans/2026-12-06-admin-dashboard.md)
- **Trạng thái:** `Approved (Refine Final — 2026-12-06, Q1–Q8 = Option A)`

---

## 1. Mục tiêu Nghiệp vụ, Phạm vi & Ranh giới Tuyệt đối

Xây dựng phân hệ **Admin Dashboard Tổng quan & Xu hướng Vận hành (`UC-38`, `API-16`)** dành riêng cho Quản trị viên hệ thống (`ADMIN` ở trạng thái `ACTIVE`) để theo dõi sức khỏe vận hành, quy mô cung–cầu phòng trọ, tiến độ nghiệp vụ và các chỉ số an toàn/tranh chấp toàn nền tảng:

1. **Tổng quan Vận hành (`GET /api/v1/admin/dashboard` — `DASH-01`):**
   - Trả về 4 nhóm chỉ số cốt lõi: `userMetrics`, `propertyMetrics`, `workflowMetrics`, `safetyMetrics`, kèm `appliedFilters`, `filterScope` và `generatedAt` (ISO-8601 UTC).
   - Hỗ trợ lọc khoảng thời gian `from`, `to` (`YYYY-MM-DD`, theo múi giờ Việt Nam `Asia/Ho_Chi_Minh` / `UTC+7`, tối đa 365 ngày dương lịch) và bộ lọc khu vực `locationKeyword` (tìm kiếm không phân biệt hoa thường trên `Property.address`).
2. **Xu hướng Vận hành & Tỷ lệ Lấp đầy theo Khu vực (`GET /api/v1/admin/dashboard/trends` — `DASH-02`):**
   - Trả về 3 chuỗi dữ liệu biểu đồ liền mạch theo thời gian (bảo đảm **không thủng trục thời gian**, mọi mốc ngày/tháng không có phát sinh vẫn trả giá trị `0`):
     - `userGrowth`: tăng trưởng tài khoản đăng ký mới (`[{ label, count }]`).
     - `contractActivations`: số hợp đồng được kích hoạt (`[{ label, count }]`).
     - `complaintAndRepairTrends`: biến động khiếu nại và phiếu sự cố phát sinh (`[{ label, complaintsCount, repairTicketsCount }]`).
   - Trả về `occupancyByArea`: thống kê quy mô phòng và tỷ lệ lấp đầy theo từng khu trọ (`Property` `ACTIVE`, Top 20 kèm `totalMatchedProperties`, không kèm giá phòng hay doanh thu).
   - Hỗ trợ chọn nhanh `period` (`LAST_7_DAYS | LAST_30_DAYS | LAST_6_MONTHS`) **hoặc** truyền cặp `from`/`to` tùy chọn (loại trừ lẫn nhau), kết hợp bộ lọc `locationKeyword`.

### Ranh giới Tuyệt đối (Privacy & Non-Financial Scope — `API-16`, `UC-38`)
- **TUYỆT ĐỐI KHÔNG** truy vấn, tính toán hay trả về bất kỳ số liệu tài chính/doanh thu nào: giá thuê phòng (`monthlyRent`, `rentSnapshot`), tiền cọc (`depositRequired`, `depositSnapshot`, `DepositReceipt.amount`), tổng tiền hóa đơn (`Invoice.totalAmount`, `baseAmount`, `paidAmount`, `lateFee`), chi phí sửa chữa (`RepairTicket.repairCost`), hay số dư thanh lý (`Liquidation.finalBalance`).
- **TUYỆT ĐỐI KHÔNG** trả về bất kỳ dữ liệu cá nhân nhạy cảm (PII) hoặc bí mật nào: `passwordHash` / `password_hash`, `email`, `phone`, `idCardNumber`, `dateOfBirth`, `landlord.fullName`, `avatarUrl`.
- **Không over-engineer (`AGENTS.md §1.1`):** Truy vấn tổng hợp trực tiếp trên PostgreSQL thông qua `Promise.all` trong `AdminDashboardRepository`; không tạo bảng snapshot, không thêm Redis cache, không cài thêm dependency mới (`Zero Dependency Creep`), không sửa `prisma/schema.prisma`.

### Ngoài phạm vi (Out of Scope)
- Báo cáo doanh thu / dòng tiền cho Chủ trọ hoặc kế toán.
- Xuất file CSV/PDF cho Dashboard Admin.
- Lưu trữ snapshot lịch sử theo cron job hoặc hệ thống BI/Data Warehouse riêng.

---

## 2. Đối chiếu Schema Hiện tại (`prisma/schema.prisma` trên `origin/staging` `3e309e3`) & Chống Xung đột

### 2.1. Zero DB Schema Drift — Bảng đối chiếu thực tế
Toàn bộ các bảng và cột dưới đây đã được kiểm tra trực tiếp trên `origin/staging` (`3e309e3012e2b714dc18d815495b96eaa40cab7f`, đã merge `BE-P4-00` PR #59). **Không cần bất kỳ thay đổi schema hay migration nào.**

| Model / Bảng PostgreSQL | Cột thực tế dùng trong `#58` | Giá trị trạng thái thực tế trong codebase | Phát hiện quan trọng & Hệ quả thiết kế |
|---|---|---|---|
| `User` (`users`) | `id`, `role`, `account_status`, `has_bad_debt`, `created_at` | `role`: `'TENANT' \| 'LANDLORD' \| 'ADMIN'`<br>`accountStatus`: `'ACTIVE' \| 'LOCKED' \| 'INACTIVE'` | Toàn bộ trạng thái là `VARCHAR`, không dùng PG enum. `hasBadDebt` là boolean snapshot (không có cột timestamp đánh dấu nợ xấu). Cấm select `passwordHash`, `email`, `phone`, `idCardNumber`. |
| `LandlordApplication` (`landlord_applications`) | `id`, `status`, `submitted_at` | `LANDLORD_APPLICATION_STATUS`: `'PENDING' \| 'APPROVED' \| 'REJECTED'` (`phase3-status.ts`) | **Lưu ý tên bảng:** Tên model là `LandlordApplication` (không phải `LandlordVerification`). **Không có cột `propertyId` hay `address`** → chỉ số `pendingLandlordVerifications` là **global** (không lọc được theo `locationKeyword`). |
| `Property` (`properties`) | `id`, `name`, `address`, `status`, `created_at` | `'ACTIVE' \| 'ARCHIVED'` (`property.repository.ts:40,194`) | **Không có** `isArchived`/`deletedAt` và **không có** cột `district`/`ward`/`city` riêng — chỉ có `address` (`TEXT` tự do) và `status`. Luôn lọc `status = 'ACTIVE'` để loại khu trọ đã lưu trữ. |
| `Room` (`rooms`) | `id`, `property_id`, `occupancy_status`, `is_archived`, `admin_locked` | `occupancyStatus`: `'VACANT' \| 'HELD' \| 'RENTED' \| 'MAINTENANCE'` (`room-management.repository.ts`) | `adminLocked` là cờ boolean **độc lập** với `occupancyStatus` (theo `BP-05`/`BE-P4-04`, phòng đang `RENTED` vẫn có thể bị `adminLocked = true`). Cấm select `monthlyRent`, `depositRequired`, `electricityRate`, `waterRate`. |
| `Contract` (`contracts`) | `id`, `room_id`, `renewed_from_id`, `status`, `activated_at` | `CONTRACT_STATUS` + `'RENEWED'` (`phase3-status.ts`, `contract-lifecycle.constants.ts`) | **Không có cột `createdAt`!** Cả bàn giao (`contract.service.ts:501`) và gia hạn (`contract-renewal.service.ts:251`) đều ghi `activatedAt = now` khi kích hoạt `ACTIVE`. Lọc theo `activatedAt` đo chính xác sự kiện kích hoạt trong kỳ mà không bị hụt ngược khi hợp đồng về sau chuyển sang `RENEWED`/`LIQUIDATING`/`TERMINATED`/`EXPIRED`. |
| `DepositReceipt` (`deposit_receipts`) | `id`, `contract_id`, `status`, `confirmed_at` | `DEPOSIT_RECEIPT_STATUS`: `'PENDING' \| 'CONFIRMED' \| 'REJECTED'` (`phase3-status.ts`) | **Lưu ý quan trọng từ `deposit.service.ts:142-144`:** Code hiện tại ghi `confirmedAt = now` cho **CẢ** `CONFIRMED` lẫn `REJECTED`! Do đó truy vấn **bắt buộc** lọc `status = 'CONFIRMED' AND confirmedAt >= fromUtc AND confirmedAt < toExclusiveUtc`. Cấm select/sum cột `amount`. |
| `Complaint` (`complaints`) | `id`, `target_room_id`, `origin_ticket_id`, `contract_id`, `status`, `created_at` | `OPEN_COMPLAINT_STATUSES`: `'SUBMITTED' \| 'INVESTIGATING' \| 'NEED_MORE_INFO'` (`admin-complaint.constants.ts`) | **Không có `propertyId` trực tiếp.** Quan hệ địa lý đi qua 3 FK nullable: `targetRoom → Property`, `originTicket → Property`, `contract → Room → Property`. Đã có index `complaints_status_created_at_idx`. |
| `RepairTicket` (`repair_tickets`) | `id`, `property_id`, `room_id`, `status`, `created_at` | `REPAIR_TICKET_STATUS`: `'OPEN' \| 'IN_PROGRESS' \| 'AWAITING_CONFIRMATION' \| 'CLOSED'` (`phase3-status.ts`) | **`propertyId` luôn NOT NULL** (kể cả sự cố khu vực chung khi `roomId IS NULL`!). Lọc `locationKeyword` phải đi trực tiếp qua `repair_tickets.property_id → properties.address`, tuyệt đối không join qua `room_id`. Đã có index `repair_tickets_property_id_status_idx`. Cấm select `repairCost`. |

### 2.2. Kiến trúc Phân tầng & Chống Xung đột với các PR song song (`#72`, `#73`, `#74`)
Tuân thủ chặt chẽ `AGENTS.md`, `docs/folder_structure.md` và Issue #58 §2.1:

```text
Request ──► admin-dashboard.routes.ts (requireRole('ADMIN'))
              ──► admin-dashboard.controller.ts (Zod .strict() query validation, Cache-Control: no-store, X-Content-Type-Options: nosniff)
                    ──► admin-dashboard.service.ts (UTC+7 range resolution, occupancyRate, zero-filled trend merge, DTO mapping — KHÔNG import prisma)
                          ├──► admin-dashboard.helpers.ts (pure UTC+7 date range, DAY/MONTH bucket generator, occupancyRate rounding, escapeSqlLike)
                          └──► admin-dashboard.repository.ts (Prisma Singleton, Promise.all, parameterized Prisma.sql)
                                ──► PostgreSQL
```

- **Ranh giới cô lập chống xung đột (PR #72 `invoice-payments`, PR #73 `complaints`, PR #74 `liquidations`):**
  - Toàn bộ mã nguồn mới nằm gọn trong `src/modules/admin-dashboard/` và `tests/admin-dashboard/`.
  - **Không sửa** `prisma/schema.prisma`, `package.json`, `src/common/**`, hay bất kỳ module nào khác.
  - `src/app.ts` chỉ bổ sung đúng **2 dòng** (1 dòng `import { adminDashboardRouter } ...` theo thứ tự alphabet và 1 dòng `app.use(adminDashboardRouter);`) — giảm tối đa nguy cơ conflict merge với `#72`, `#73`, `#74`.
  - Theo ràng buộc kiến trúc riêng của module `admin-dashboard`, `admin-dashboard.service.ts` **không import trực tiếp** `prisma` singleton (toàn bộ truy vấn DB đóng gói trong `AdminDashboardRepository`) để tách biệt sạch sẽ giữa logic tính toán và SQL/Prisma, đồng thời thuận lợi cho unit test thuần túy (có static architecture guard test).

---

## 3. Thiết kế Logic Nghiệp vụ Chi tiết (Approved — Q1–Q8 = Option A)

### 3.1. Chuẩn Múi giờ Việt Nam (`Asia/Ho_Chi_Minh`, `UTC+7`) & Xử lý `from`, `to`, `period` (Q1)

#### Quy tắc Quy đổi Thời gian (`UTC+7`, không dùng DST)
- Hằng số múi giờ: `VN_TIMEZONE = 'Asia/Ho_Chi_Minh'`, `VN_OFFSET_MS = 7 * 60 * 60 * 1000` (Việt Nam không có DST nên offset cố định `+07:00`).
- Mỗi ngày lịch `YYYY-MM-DD` được quy đổi sang nửa khoảng UTC đóng–mở `[fromStartUtc, toEndExclusiveUtc)`:
  - `fromStartUtc = new Date("${from}T00:00:00.000+07:00")`
  - `toEndExclusiveUtc = new Date("${nextDay(to)}T00:00:00.000+07:00")`
  - Điều kiện SQL/Prisma trên mọi cột `timestamptz`: `col >= fromStartUtc AND col < toEndExclusiveUtc` — **index-friendly** (không bọc cột bằng hàm trong mệnh đề `WHERE`).
- Validate ngày chặt:
  - Phải khớp regex `/^\d{4}-\d{2}-\d{2}$/` VÀ là ngày lịch có thật (từ chối `2026-02-30`, `2026-04-31`, `2026-13-01` bằng kiểm tra vòng tròn `UTC year/month/day`; chấp nhận năm nhuận hợp lệ như `2024-02-29`).
  - Bắt buộc `from <= to`.
  - Số ngày dương lịch tính gộp biên: `spanDays = dayIndex(to) - dayIndex(from) + 1 <= 365` (tối đa **365 ngày**; từ ngày thứ 366 trả `400 VALIDATION_ERROR`).

#### Quy tắc Tham số cho `GET /api/v1/admin/dashboard` (Q1)
- **Bỏ trống cả `from` và `to`:** Mặc định **30 ngày dương lịch gần nhất (inclusive)** theo `UTC+7`:
  - `to = today(UTC+7)`
  - `from = today(UTC+7) - 29 ngày` (ví dụ hôm nay `2026-12-06` → `from = 2026-11-07`, `to = 2026-12-06`, tổng cộng đúng 30 ngày lịch).
- **Truyền chỉ 1 trong 2 (`from` không có `to`, hoặc `to` không có `from`):** Trả `400 VALIDATION_ERROR`.
- **`locationKeyword` (tùy chọn):** Chuỗi sau khi `trim()` có độ dài `1..100` ký tự; truyền rỗng `?locationKeyword=` hoặc chỉ gồm khoảng trắng trả `400 VALIDATION_ERROR`.

#### Quy tắc Tham số & Granularity cho `GET /api/v1/admin/dashboard/trends` (Q1)
- Hỗ trợ **1 trong 2 chế độ loại trừ lẫn nhau**:
  1. **Chế độ Preset (`period`):** `LAST_7_DAYS` | `LAST_30_DAYS` (mặc định nếu không truyền cả `period` lẫn `from`/`to`) | `LAST_6_MONTHS`.
  2. **Chế độ Tùy chọn (`from` + `to`):** Bắt buộc truyền đủ cả `from` và `to`, thỏa `from <= to` và `spanDays <= 365`.
- **Truyền đồng thời `period` và (`from` hoặc `to`):** Trả `400 VALIDATION_ERROR` (không silent override).
- **Ánh xạ khoảng thời gian & độ phân giải trục thời gian (`granularity: 'DAY' | 'MONTH'`):**

| Chế độ đầu vào | Khoảng thời gian (`UTC+7`, inclusive) | `granularity` | Định dạng `label` | Số bucket trả về |
|---|---|---|---|---|
| `period = LAST_7_DAYS` | `[today - 6d, today]` | `DAY` | `YYYY-MM-DD` | Đúng 7 điểm |
| `period = LAST_30_DAYS` *(mặc định)* | `[today - 29d, today]` | `DAY` | `YYYY-MM-DD` | Đúng 30 điểm |
| `period = LAST_6_MONTHS` | `[ngày 01 của (currentMonth - 5), today]` | `MONTH` | `YYYY-MM` | Đúng 6 điểm |
| `from` + `to` với `spanDays <= 90` | `[from, to]` | `DAY` | `YYYY-MM-DD` | Đúng `spanDays` điểm (`1..90`) |
| `from` + `to` với `91 <= spanDays <= 365` | `[from, to]` | `MONTH` | `YYYY-MM` | Đúng số tháng lịch cắt qua (`4..13` điểm) |

---

### 3.2. Ma trận Phạm vi Tác động của `locationKeyword` & `from..to` (Q2, Q5, Q6)

| Endpoint | Nhóm / Trường chỉ số | Lọc theo `from..to`? | Lọc theo `locationKeyword` (`Property.address ILIKE %kw%`)? | Ghi chú nguồn dữ liệu |
|---|---|---|---|---|
| `GET /dashboard` | `userMetrics.totalUsers`, `activeTenants`, `approvedLandlords`, `lockedUsers` | Không (Snapshot hiện tại) | **Không (Global)** | `users` |
| `GET /dashboard` | `userMetrics.newUsersInPeriod` | **Có** (`createdAt`) | **Không (Global)** | `users` (`role IN ('TENANT','LANDLORD')`) |
| `GET /dashboard` | `propertyMetrics.*` (toàn bộ 8 trường) | Không (Snapshot hiện tại) | **Có** (`properties.address`) | `properties` (`ACTIVE`), `rooms` (`isArchived = false`) |
| `GET /dashboard` | `workflowMetrics.pendingLandlordVerifications` | Không (Snapshot backlog hiện tại — Q5) | **Không (Global)** (schema không có FK tới `Property`) | `landlord_applications` (`status = 'PENDING'`) |
| `GET /dashboard` | `workflowMetrics.newActiveContracts` | **Có** (`activatedAt`) | **Có** (`contract.room.property.address`) | `contracts` (`activatedAt IN [from, to)`) |
| `GET /dashboard` | `workflowMetrics.confirmedDepositCount` | **Có** (`confirmedAt`) | **Có** (`deposit.contract.room.property.address`) | `deposit_receipts` (`status = 'CONFIRMED' AND confirmedAt IN [from, to)`) |
| `GET /dashboard` | `safetyMetrics.pendingComplaints` | Không (Snapshot mở hiện tại — Q6) | **Có** (`OR` qua 3 đường `targetRoom`, `originTicket`, `contract`) | `complaints` (`status IN OPEN_COMPLAINT_STATUSES`) |
| `GET /dashboard` | `safetyMetrics.openRepairTickets` | Không (Snapshot mở hiện tại — Q6) | **Có** (`repairTicket.property.address`, gồm cả `roomId = null`) | `repair_tickets` (`status IN ('OPEN','IN_PROGRESS','AWAITING_CONFIRMATION')`) |
| `GET /dashboard` | `safetyMetrics.badDebtUsers` | Không (Snapshot hiện tại — Q6) | **Không (Global)** | `users` (`hasBadDebt = true`) |
| `GET /trends` | `userGrowth` | **Có** (`createdAt`) | **Không (Global)** | `users` (`role IN ('TENANT','LANDLORD')`) |
| `GET /trends` | `contractActivations` | **Có** (`activatedAt`) | **Có** (`contract.room.property.address`) | `contracts` (`activatedAt IN [from, to)`) |
| `GET /trends` | `complaintAndRepairTrends` | **Có** (`createdAt`) | **Có** (`Complaint`: 3 đường `OR`; `RepairTicket`: `property.address`) | `complaints`, `repair_tickets` |
| `GET /trends` | `occupancyByArea` | Không (Snapshot hiện tại) | **Có** (`properties.address`) | `properties` (`ACTIVE`) `LEFT JOIN rooms` (`isArchived = false`) |

---

### 3.3. Định nghĩa Chính xác Từng Chỉ số (`GET /api/v1/admin/dashboard`)

#### A. `userMetrics` (Q3)
- `totalUsers`: `COUNT(*)` trên bảng `users` (toàn bộ tài khoản mọi vai trò và trạng thái).
- `activeTenants`: `COUNT(*)` với `role = 'TENANT' AND account_status = 'ACTIVE'`.
- `approvedLandlords`: `COUNT(*)` với `role = 'LANDLORD' AND account_status = 'ACTIVE'`.
- `lockedUsers`: `COUNT(*)` với `account_status = 'LOCKED'`.
- `newUsersInPeriod`: `COUNT(*)` với `role IN ('TENANT', 'LANDLORD') AND created_at >= fromStartUtc AND created_at < toEndExclusiveUtc` (loại `ADMIN` để không nhiễu tốc độ tăng trưởng người dùng nền tảng).

#### B. `propertyMetrics` (Q4)
- Tập khu trọ hợp lệ: `Property` có `status = 'ACTIVE'` (và `address ILIKE %escapedKeyword% ESCAPE '\'` nếu truyền `locationKeyword`).
- Tập phòng hợp lệ: `Room` có `is_archived = false` thuộc tập khu trọ hợp lệ trên (`property.status = 'ACTIVE'`).
- Các chỉ số:
  - `totalProperties`: số khu trọ trong tập khu trọ hợp lệ.
  - `totalRooms`: tổng số phòng trong tập phòng hợp lệ.
  - `vacantRooms`: số phòng có `occupancy_status = 'VACANT'`.
  - `heldRooms`: số phòng có `occupancy_status = 'HELD'`.
  - `rentedRooms`: số phòng có `occupancy_status = 'RENTED'`.
  - `maintenanceRooms`: số phòng có `occupancy_status = 'MAINTENANCE'`.
  - `adminLockedRooms`: số phòng có `admin_locked = true` (**độc lập/orthogonal** với `occupancy_status` — phòng vừa `RENTED` vừa `admin_locked = true` được tính vào cả `rentedRooms` lẫn `adminLockedRooms`, bảo toàn bất biến `vacantRooms + heldRooms + rentedRooms + maintenanceRooms === totalRooms`).
  - `occupancyRate`:
    ```ts
    totalRooms === 0 ? 0 : Math.round((rentedRooms / totalRooms) * 10000) / 100
    ```
    Trả **tỷ lệ phần trăm `0..100` làm tròn 2 chữ số thập phân** (ví dụ `76.56` tương ứng `76.56%`; chia `0` an toàn trả `0`).

#### C. `workflowMetrics` (Q5)
- `pendingLandlordVerifications`: `COUNT(*)` trên `landlord_applications` với `status = 'PENDING'` (**snapshot backlog hiện tại**, global).
- `newActiveContracts`: `COUNT(*)` trên `contracts` với `activated_at >= fromStartUtc AND activated_at < toEndExclusiveUtc` (tùy chọn lọc `room.property.address` theo `locationKeyword`; bao gồm cả hợp đồng gia hạn mới kích hoạt `renewed_from_id IS NOT NULL`; giữ nguyên số đếm ngay cả khi hợp đồng sau đó chuyển sang `RENEWED`/`LIQUIDATING`/`TERMINATED`/`EXPIRED`).
- `confirmedDepositCount`: `COUNT(*)` trên `deposit_receipts` với **`status = 'CONFIRMED'`** AND `confirmed_at >= fromStartUtc AND confirmed_at < toEndExclusiveUtc` (tùy chọn lọc `contract.room.property.address` theo `locationKeyword`; **tuyệt đối không trả tổng tiền VND**).

#### D. `safetyMetrics` (Q6)
- `pendingComplaints`: `COUNT(*)` trên `complaints` với `status IN ('SUBMITTED', 'INVESTIGATING', 'NEED_MORE_INFO')` (`OPEN_COMPLAINT_STATUSES`). Khi có `locationKeyword`, lọc theo điều kiện `OR` trên 3 quan hệ địa lý:
  - `targetRoom.property.address ILIKE %kw% ESCAPE '\'`
  - `originTicket.property.address ILIKE %kw% ESCAPE '\'`
  - `contract.room.property.address ILIKE %kw% ESCAPE '\'`
  *(Khiếu nại thuần theo user không gắn phòng/ticket/hợp đồng không khớp bộ lọc khu vực cụ thể, nhưng luôn được tính khi không truyền `locationKeyword`.)*
- `openRepairTickets`: `COUNT(*)` trên `repair_tickets` với `status IN ('OPEN', 'IN_PROGRESS', 'AWAITING_CONFIRMATION')`. Khi có `locationKeyword`, lọc trực tiếp qua `property.address ILIKE %kw% ESCAPE '\'` (bao phủ cả phiếu khu vực chung có `roomId = null`!).
- `badDebtUsers`: `COUNT(*)` trên `users` với `has_bad_debt = true` (snapshot hiện tại, global, bao gồm cả user `LOCKED`).

---

### 3.4. Thiết kế Chuỗi Xu hướng & `occupancyByArea` (`GET /api/v1/admin/dashboard/trends`) (Q1, Q7)

#### A. Chiến lược Gom Bucket Time-Series An toàn & Không Thủng Mốc (`postgres-patterns` + `security-review`)
1. **Tại PostgreSQL (`AdminDashboardRepository`):**
   - Dùng `prisma.$queryRaw` với `Prisma.sql` parameterized (tuyệt đối không nối chuỗi SQL động).
   - Biểu thức gom bucket theo `UTC+7` chọn bằng nhánh tĩnh an toàn (không nội suy chuỗi từ input):
     - `granularity === 'DAY'`: `to_char(date_trunc('day', <col> AT TIME ZONE 'Asia/Ho_Chi_Minh'), 'YYYY-MM-DD')`
     - `granularity === 'MONTH'`: `to_char(date_trunc('month', <col> AT TIME ZONE 'Asia/Ho_Chi_Minh'), 'YYYY-MM')`
   - Mệnh đề lọc khoảng thời gian đặt trực tiếp trên cột `timestamptz` nguyên bản:
     `WHERE <col> >= ${fromStartUtc} AND <col> < ${toEndExclusiveUtc}` (tận dụng index PostgreSQL).
   - Ép kiểu `COUNT(*)::int` để tránh `BigInt` làm lỗi `JSON.stringify`.
   - Escape wildcard LIKE cho `locationKeyword`: `escapeSqlLike(keyword)` escape `\`, `%`, `_` rồi ghép `%${escaped}%` với `ILIKE ${pattern} ESCAPE '\'`.
2. **Tại `AdminDashboardService` / `admin-dashboard.helpers.ts` (hàm thuần túy dễ Unit Test):**
   - Sinh danh sách toàn bộ mốc `labels[]` liên tục từ `from` đến `to` theo `granularity` (`DAY` hoặc `MONTH`) theo lịch `UTC+7`.
   - Merge kết quả sparse từ DB vào `Map<label, count>`, gán mặc định `0` cho mọi mốc không có dữ liệu:
     - `userGrowth`: `labels.map(label => ({ label, count: userMap.get(label) ?? 0 }))`
     - `contractActivations`: `labels.map(label => ({ label, count: contractMap.get(label) ?? 0 }))`
     - `complaintAndRepairTrends`: `labels.map(label => ({ label, complaintsCount: complaintMap.get(label) ?? 0, repairTicketsCount: repairMap.get(label) ?? 0 }))`

#### B. `occupancyByArea` (Q7)
- Truy vấn 1 câu SQL trên `properties p LEFT JOIN rooms r ON r.property_id = p.id AND r.is_archived = false` với `WHERE p.status = 'ACTIVE'` (và `p.address ILIKE ${pattern} ESCAPE '\'` nếu có `locationKeyword`).
- Gom nhóm theo `p.id, p.name, p.address`:
  - `propertyId`, `propertyName`, `address`
  - `totalRooms`, `rentedRooms`, `vacantRooms`, `heldRooms`, `maintenanceRooms`, `adminLockedRooms`
  - `occupancyRate` (`0..100`, làm tròn 2 chữ số thập phân; `0` nếu `totalRooms = 0`).
- Sắp xếp xác định:
  - SQL `ORDER BY (CASE WHEN COUNT(r.id) = 0 THEN 0::numeric ELSE ROUND((COUNT(r.id) FILTER (WHERE r.occupancy_status = 'RENTED')::numeric / COUNT(r.id)::numeric) * 100, 2) END) DESC, COUNT(r.id) DESC, p.name ASC, p.id ASC LIMIT 20`
  - Khớp 100% quy tắc `occupancyRate DESC, totalRooms DESC, propertyName ASC, propertyId ASC` (`MAX_OCCUPANCY_AREAS = 20`).
- Trả kèm `totalMatchedProperties` (tổng số khu trọ `ACTIVE` khớp bộ lọc trước khi cắt Top 20). **Tuyệt đối không kèm bất kỳ trường giá thuê, doanh thu hay thông tin cá nhân chủ trọ nào.**

---

## 4. Chiến lược Hiệu năng Truy vấn (`postgres-patterns` & `prisma-patterns`)

1. **Thực thi song song (`Promise.all`):**
   - `GET /admin/dashboard`: Gom `userMetrics` + `badDebtUsers` vào **1** câu SQL `COUNT(*) FILTER (...)` trên `users`; gom 7 chỉ số phòng vào **1** câu SQL `COUNT(*) FILTER (...)` trên `rooms JOIN properties`; chạy song song cùng `totalProperties`, `pendingLandlordVerifications`, `newActiveContracts`, `confirmedDepositCount`, `pendingComplaints`, `openRepairTickets` → tổng cộng **8 truy vấn nhẹ chạy đồng thời** trong 1 batch `Promise.all`.
   - `GET /admin/dashboard/trends`: Chạy song song **6 truy vấn độc lập** (`userGrowth`, `contractActivations`, `complaintTrends`, `repairTicketTrends`, `occupancyByArea`, `totalMatchedProperties`) trong 1 batch `Promise.all`.
2. **Bảo vệ Connection Pool:** Sử dụng duy nhất `prisma` singleton từ `src/infrastructure/database/prisma.ts`, không bọc các lệnh đọc thống kê bằng `$transaction`.
3. **Đánh giá Index hiện hữu (Zero Schema Drift):**
   - Đã có sẵn: `complaints(status, created_at DESC)`, `repair_tickets(property_id, status)`, `contracts(status, end_date)`.
   - Ở quy mô đồ án, các bảng `users`, `properties`, `rooms`, `contracts`, `deposit_receipts`, `landlord_applications` thực thi `COUNT(*) FILTER` và `date_trunc` trong vài mili-giây mà không cần migration mới.

---

## 5. Ma trận Phân quyền, Bảo mật & Privacy-by-Default (`security-review`)

| Endpoint | Middleware | `ADMIN` (`ACTIVE`) | `LANDLORD` (`ACTIVE`) | `TENANT` (`ACTIVE`) | Tài khoản `LOCKED` / `INACTIVE` (kể cả `ADMIN`) | Thiếu / sai / hết hạn JWT |
|---|---|---|---|---|---|---|
| `GET /api/v1/admin/dashboard` | `requireRole('ADMIN')` | `200 OK` | `403 FORBIDDEN` | `403 FORBIDDEN` | `403 ACCOUNT_LOCKED` | `401 UNAUTHORIZED` |
| `GET /api/v1/admin/dashboard/trends` | `requireRole('ADMIN')` | `200 OK` | `403 FORBIDDEN` | `403 FORBIDDEN` | `403 ACCOUNT_LOCKED` | `401 UNAUTHORIZED` |

### Danh sách Kiểm soát Bảo mật Bắt buộc
1. **Strict RBAC (`requireRole('ADMIN')`):** Kiểm tra JWT hợp lệ, nạp `User` từ DB bằng explicit `select` (`id, role, accountStatus, fullName`), chặn mọi tài khoản không `ACTIVE` (`403 ACCOUNT_LOCKED`) và mọi role khác `ADMIN` (`403 FORBIDDEN`).
2. **Chống SQL Injection tuyệt đối:** Toàn bộ truy vấn `$queryRaw` dùng `Prisma.sql` parameterized; `granularity` chọn qua nhánh tĩnh an toàn; escape wildcard `%`, `_`, `\` trên `locationKeyword` (`ESCAPE '\'`).
3. **Strict Query Validation (Zod `.strict()`):**
   - Từ chối tham số thừa (ví dụ `?location=` viết nhầm thay vì `?locationKeyword=`).
   - Từ chối chuỗi rỗng (`?from=`, `?to=`, `?period=`, `?locationKeyword=   `).
   - Giới hạn độ dài `locationKeyword <= 100` ký tự và khoảng ngày tối đa `365` ngày (chống DoS sinh mảng bucket lớn).
4. **Privacy-by-Default & Non-Financial Guarantee (`UC-38`, `API-16`, Q8):**
   - Gắn header `Cache-Control: no-store` và `X-Content-Type-Options: nosniff` cho cả 2 endpoint.
   - Tuyệt đối không chọn hay trả về bất kỳ trường tiền tệ/doanh thu hoặc PII người dùng nào.
   - Kiểm chứng tự động bằng hàm quét đệ quy forbidden keys trong cả Unit Tests và Live DB Integration Tests.

---

## 6. Đặc tả Mã Lỗi `ApiError` Chuẩn

| HTTP | `code` | Ngữ cảnh phát sinh |
|---|---|---|
| `400` | `VALIDATION_ERROR` | Sai định dạng ngày `YYYY-MM-DD` hoặc ngày không tồn tại (`2026-02-30`); `from > to`; khoảng thời gian vượt quá `365` ngày; chỉ truyền 1 trong 2 `from`/`to`; truyền đồng thời `period` và `from`/`to` trên `/trends`; `period` ngoài `LAST_7_DAYS \| LAST_30_DAYS \| LAST_6_MONTHS`; `locationKeyword` rỗng/toàn khoảng trắng hoặc > 100 ký tự; truyền tham số query không được hỗ trợ |
| `401` | `UNAUTHORIZED` | Thiếu header `Authorization: Bearer <token>`, JWT sai/hết hạn hoặc tài khoản không tồn tại |
| `403` | `ACCOUNT_LOCKED` | Tài khoản gọi API có `accountStatus !== 'ACTIVE'` |
| `403` | `FORBIDDEN` | Vai trò người gọi không phải `ADMIN` (`TENANT` hoặc `LANDLORD`) |
| `500` | `INTERNAL_ERROR` | Lỗi hệ thống / CSDL không mong đợi |

---

## 7. Quyết định đã chốt sau `grill-me` (Cổng duyệt #1 — 2026-12-06)

Toàn bộ 8 quyết định nghiệp vụ và thiết kế dưới đây đã được Owner phê duyệt chính thức (`Q1–Q8 = Phương án A`) và khóa cứng cho giai đoạn triển khai (`Feature Builder`):

| # | Chủ đề | Quyết định đã chốt (Final — Option A) |
|---|---|---|
| **Q1** | Chuẩn `UTC+7`, mặc định `from`/`to`, 1 đầu mút, `period` & `granularity` | Half-open `[from 00:00:00+07:00, nextDay(to) 00:00:00+07:00)`; mặc định `/dashboard` là 30 ngày inclusive (`to = today(UTC+7)`, `from = to - 29d`); từ chối `400 VALIDATION_ERROR` khi chỉ truyền 1 trong 2 `from`/`to` hoặc truyền đồng thời `period` + `from`/`to`; `granularity = DAY` (`YYYY-MM-DD`) cho `LAST_7_DAYS`, `LAST_30_DAYS`, và `from..to <= 90d`; `granularity = MONTH` (`YYYY-MM`) cho `LAST_6_MONTHS` và `from..to` `91..365d`; lấp đầy `0` mọi mốc trống. |
| **Q2** | Phạm vi lọc `locationKeyword` (`Property.address`) | Lọc `Property.address` (escape `%`, `_`, `\`) cho `propertyMetrics`, `newActiveContracts`, `confirmedDepositCount`, `pendingComplaints` (3 đường FK `OR`), `openRepairTickets` (`propertyId`), `contractActivations`, `complaintAndRepairTrends`, `occupancyByArea`; giữ Global cho `userMetrics`, `pendingLandlordVerifications`, `badDebtUsers`, `userGrowth`, trả kèm `filterScope`. |
| **Q3** | Định nghĩa `userMetrics` | `totalUsers` đếm toàn bảng `users`; `activeTenants` = `TENANT & ACTIVE`; `approvedLandlords` = `LANDLORD & ACTIVE`; `lockedUsers` = `accountStatus = 'LOCKED'`; `newUsersInPeriod` & `userGrowth` chỉ đếm `TENANT \| LANDLORD` (loại `ADMIN`). |
| **Q4** | `Property.status = 'ARCHIVED'`, giao thoa `adminLocked` & `occupancyRate` | Lọc `Property.status = 'ACTIVE'` & `Room.isArchived = false`; `adminLockedRooms` đếm orthogonal (bảo toàn `vacant + held + rented + maintenance === totalRooms`); `occupancyRate` trả `%` `0..100` làm tròn 2 chữ số thập phân (chia `0` trả `0`). |
| **Q5** | `workflowMetrics` | `pendingLandlordVerifications` là snapshot `PENDING` (global); `newActiveContracts` & `contractActivations` theo `Contract.activatedAt IN [from, to)` (gồm cả hợp đồng gia hạn & giữ nguyên khi trạng thái thay đổi về sau); `confirmedDepositCount` lọc chặt `DepositReceipt.status = 'CONFIRMED' AND confirmedAt IN [from, to)` (không trả VND). |
| **Q6** | `safetyMetrics` | Toàn bộ `pendingComplaints`, `openRepairTickets`, `badDebtUsers` là snapshot tồn đọng hiện tại (không cắt theo `from..to`); `badDebtUsers` gồm mọi user `hasBadDebt = true` (kể cả `LOCKED`). |
| **Q7** | `occupancyByArea` | Nhóm theo từng `Property ACTIVE`, sắp xếp `occupancyRate DESC, totalRooms DESC, propertyName ASC, propertyId ASC`, cắt **Top 20** và trả kèm `totalMatchedProperties`. |
| **Q8** | Response Envelope & Cache Header | JSON phẳng đồng bộ Phase 3–4 + `appliedFilters`, `filterScope`, `generatedAt`, gắn headers `Cache-Control: no-store`, `X-Content-Type-Options: nosniff`, và bộ test tự động kiểm tra đệ quy `0` forbidden financial/PII keys. |

---

## 8. Cấu trúc File Module & Chiến lược Kiểm thử

### 8.1. Files tạo mới / cập nhật ở giai đoạn Feature Builder
- **Tạo mới trong `src/modules/admin-dashboard/`:**
  - `admin-dashboard.types.ts` — Hằng số (`ADMIN_DASHBOARD_TIMEZONE`, `MAX_DATE_RANGE_DAYS`, `MAX_OCCUPANCY_AREAS`, `OVERVIEW_FILTER_SCOPE`, `TRENDS_FILTER_SCOPE`), DTOs, query interfaces, raw repository row types.
  - `admin-dashboard.validation.ts` — Zod `.strict()` schemas (`validateAdminDashboardOverviewQuery`, `validateAdminDashboardTrendsQuery`).
  - `admin-dashboard.helpers.ts` — Pure helpers (`isValidCalendarDate`, `parseCalendarDateToDayIndex`, `formatTodayVn`, `shiftCalendarDate`, `toVnHalfOpenUtcRange`, `resolveOverviewDateRange`, `resolveTrendsDateRange`, `buildContinuousLabels`, `calculateOccupancyRate`, `escapeSqlLike`, `assertNoForbiddenDashboardKeys` / test helper).
  - `admin-dashboard.repository.ts` — `AdminDashboardRepository` dùng `prisma` singleton, `Promise.all`, parameterized `Prisma.sql` `AT TIME ZONE 'Asia/Ho_Chi_Minh'`, `COUNT(*)::int`, 3-path Complaint filter, `RepairTicket.propertyId`, `DepositReceipt.status = 'CONFIRMED'`.
  - `admin-dashboard.service.ts` — `AdminDashboardService` (không import `prisma` trực tiếp) lắp ghép DTO tổng quan và chuỗi xu hướng lấp đầy mốc `0`.
  - `admin-dashboard.controller.ts` — Express 5 handlers gắn `Cache-Control: no-store` và `X-Content-Type-Options: nosniff`.
  - `admin-dashboard.routes.ts` — `adminDashboardRouter` gắn `requireRole('ADMIN')` cho 2 routes.
- **Cập nhật tối thiểu:**
  - `src/app.ts` — Thêm đúng 2 dòng (`import { adminDashboardRouter }` + `app.use(adminDashboardRouter);`).

### 8.2. Bộ Kiểm thử (`tests/admin-dashboard/`)
1. `tests/admin-dashboard/admin-dashboard.validation-helpers.test.ts` — Unit tests cho Zod validation (full edge cases Q1) và pure helpers (`UTC+7`, `DAY`/`MONTH` buckets, năm nhuận, `occupancyRate`, `escapeSqlLike`).
2. `tests/admin-dashboard/admin-dashboard.service.test.ts` — Service unit tests (mock `AdminDashboardRepository`, static guard `service` không import `prisma`, zero-fill merge, `occupancyRate`, recursive forbidden financial/PII key scan).
3. `tests/admin-dashboard/admin-dashboard-api.test.ts` — HTTP API tests qua `http.createServer(app)` (`401`, `403 FORBIDDEN` cho `TENANT`/`LANDLORD`, `403 ACCOUNT_LOCKED`, `400 VALIDATION_ERROR`, headers `Cache-Control: no-store` & `X-Content-Type-Options: nosniff`).
4. `tests/admin-dashboard/admin-dashboard-db.integration.test.ts` — **PostgreSQL Live DB Integration Tests** chạy trên `rentmate_test` với guard `RENTMATE_DASHBOARD_TEST_DATABASE_URL` (tuyệt đối bảo vệ `rentmate_dev`), phủ toàn bộ `Q1–Q8` và recursive `0 forbidden keys`.
