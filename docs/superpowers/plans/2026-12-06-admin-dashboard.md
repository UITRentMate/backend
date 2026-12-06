# [BE-P4-08] Admin Dashboard Tổng quan & Xu hướng Vận hành Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Triển khai hoàn chỉnh phân hệ Admin Dashboard Tổng quan & Xu hướng Vận hành (`UC-38`, `API-16`, `src/modules/admin-dashboard/`, 2 endpoints P1 dành riêng cho `ADMIN`) gồm tổng hợp 4 nhóm chỉ số vận hành/an toàn (`GET /api/v1/admin/dashboard`) và chuỗi xu hướng liền mạch không thủng mốc giá trị `0` kèm Top 20 tỷ lệ lấp đầy theo khu trọ (`GET /api/v1/admin/dashboard/trends`), bảo đảm tuyệt đối không rò rỉ dữ liệu tài chính hay PII.

**Architecture:** Layered Modular Monolith cô lập trong `src/modules/admin-dashboard/` theo luồng `Routes (requireRole('ADMIN')) → Controller (Zod .strict(), no-store headers) → Service (UTC+7 range resolution, occupancyRate, zero-filled trend merge — không import prisma) → Helpers + Repository (Prisma Singleton, Promise.all, parameterized Prisma.sql AT TIME ZONE 'Asia/Ho_Chi_Minh') → PostgreSQL`. Mount duy nhất 2 dòng trong `src/app.ts` để chống xung đột với PR `#72`, `#73`, `#74`.

**Tech Stack:** Express 5.3.0, TypeScript (CommonJS), Prisma Client 6.19.3, PostgreSQL, Zod 4.6.7, Node.js 24 Native Test Runner (`node:test`, `node:assert/strict`, `tsx --test`). Không cài thêm bất kỳ dependency ngoài nào.

**Spec:** [docs/superpowers/specs/2026-12-06-admin-dashboard-design.md](../specs/2026-12-06-admin-dashboard-design.md)
**OpenAPI:** [docs/openapi/admin-dashboard.yaml](../../openapi/admin-dashboard.yaml)
**Status:** `Approved (Refine Final — 2026-12-06, Q1–Q8 = Option A)`

## Global Constraints

- **Zero DB Schema Drift:** Tuyệt đối không sửa `prisma/schema.prisma`, không tạo migration mới, không chạy `prisma migrate dev` / `prisma db push`. Toàn bộ trạng thái/role trong DB là `VARCHAR` (không phải PG enum); tên bảng hồ sơ chủ trọ là `landlord_applications` (`LandlordApplication`), `Contract` không có `createdAt`, `Property` dùng `status = 'ACTIVE' | 'ARCHIVED'`.
- **Zero Dependency Creep:** Không chạy `npm install` thêm bất kỳ gói nào; không sửa `package.json` / `package-lock.json`. Không thêm bảng snapshot hay Redis cache.
- **CommonJS & Prisma Singleton:** Giữ `"module": "CommonJS"`; chỉ import singleton `prisma` từ `src/infrastructure/database/prisma.ts` bên trong `admin-dashboard.repository.ts`, không tạo `new PrismaClient()`. `admin-dashboard.service.ts` **không import trực tiếp `prisma`** (có static architecture guard test).
- **Chống xung đột PR `#72`, `#73`, `#74`:** Toàn bộ mã nguồn nằm trong `src/modules/admin-dashboard/` và `tests/admin-dashboard/`; không sửa `src/common/**` hay bất kỳ module nào khác; `src/app.ts` chỉ thêm đúng 2 dòng (`import { adminDashboardRouter }` theo thứ tự alphabet và `app.use(adminDashboardRouter);`).
- **Quyết định nghiệp vụ khóa cứng (Cổng duyệt #1 — Q1–Q8 = Option A):**
  - **Q1:** Mọi `YYYY-MM-DD` quy đổi sang nửa khoảng `[from 00:00:00+07:00, nextDay(to) 00:00:00+07:00)`; mặc định `/dashboard` là 30 ngày inclusive (`to = today(UTC+7)`, `from = to - 29d`); từ chối `400 VALIDATION_ERROR` khi truyền 1 đầu mút, `from > to`, `spanDays > 365`, ngày lịch không tồn tại (`2026-02-30`), chuỗi rỗng, tham số thừa, hoặc truyền đồng thời `period` + `from`/`to`; `granularity = DAY` cho `LAST_7_DAYS` / `LAST_30_DAYS` / `from..to <= 90d`, `MONTH` cho `LAST_6_MONTHS` / `91..365d`; lấp đầy `0` mọi mốc trống.
  - **Q2:** `locationKeyword` lọc `Property.address` (escape `%`, `_`, `\`) cho `propertyMetrics`, `newActiveContracts`, `confirmedDepositCount`, `pendingComplaints` (3 đường FK `OR`), `openRepairTickets` (`propertyId`), `contractActivations`, `complaintAndRepairTrends`, `occupancyByArea`; giữ Global cho `userMetrics`, `pendingLandlordVerifications`, `badDebtUsers`, `userGrowth`, kèm `filterScope`.
  - **Q3:** `totalUsers` toàn bảng `users`; `activeTenants` = `TENANT & ACTIVE`; `approvedLandlords` = `LANDLORD & ACTIVE`; `lockedUsers` = `LOCKED`; `newUsersInPeriod` & `userGrowth` chỉ đếm `TENANT | LANDLORD` (loại `ADMIN`).
  - **Q4:** `Property.status = 'ACTIVE'` & `Room.isArchived = false`; `adminLockedRooms` đếm orthogonal (bảo toàn `vacant + held + rented + maintenance === totalRooms`); `occupancyRate` trả `%` `0..100` làm tròn 2 chữ số thập phân (chia `0` trả `0`).
  - **Q5:** `pendingLandlordVerifications` là snapshot `PENDING`; `newActiveContracts` & `contractActivations` theo `Contract.activatedAt IN [from, to)` (kể cả gia hạn và hợp đồng đã đổi trạng thái về sau); `confirmedDepositCount` lọc chặt `DepositReceipt.status = 'CONFIRMED' AND confirmedAt IN [from, to)` (không trả VND).
  - **Q6:** `pendingComplaints`, `openRepairTickets`, `badDebtUsers` là snapshot tồn đọng hiện tại (`badDebtUsers` gồm mọi `hasBadDebt = true`).
  - **Q7:** `occupancyByArea` nhóm theo `Property ACTIVE`, sort `occupancyRate DESC, totalRooms DESC, propertyName ASC, propertyId ASC`, cắt Top 20 + trả `totalMatchedProperties`.
  - **Q8:** JSON phẳng đồng bộ Phase 3–4 + `appliedFilters`, `filterScope`, `generatedAt`, headers `Cache-Control: no-store`, `X-Content-Type-Options: nosniff`.
- **Bảo vệ DB phát triển (`rentmate_dev`):** Live PostgreSQL integration test **bắt buộc** kiểm tra guard `RENTMATE_DASHBOARD_TEST_DATABASE_URL` và khớp `DATABASE_URL === RENTMATE_DASHBOARD_TEST_DATABASE_URL` (đồng thời từ chối DB tên chứa `_dev` / `rentmate_dev`), không bao giờ ghi/xóa dữ liệu trên `rentmate_dev`.

## Review Focus

1. **`DepositReceipt.confirmedAt` được ghi cả khi `REJECTED` (`src/modules/deposits/deposit.service.ts:142-144`):** Nếu truy vấn chỉ kiểm tra `confirmedAt IN [from, to)` mà quên `status = 'CONFIRMED'`, `confirmedDepositCount` sẽ đếm nhầm biên nhận bị từ chối → Pin bằng live DB integration test ở Task 5 (tạo 1 biên nhận `CONFIRMED` + 1 biên nhận `REJECTED` đều có `confirmedAt` trong kỳ và assert `confirmedDepositCount === 1`).
2. **Ranh giới nửa đêm `Asia/Ho_Chi_Minh` (`16:59:59.999Z` vs `17:00:00.000Z`) & ngày lịch ảo (`2026-02-30`) / năm nhuận (`2024-02-29`):** JavaScript `new Date('2026-02-30')` tự cuộn sang `2026-03-02` nếu không kiểm vòng tròn UTC; SQL không dùng `AT TIME ZONE 'Asia/Ho_Chi_Minh'` sẽ đẩy sự kiện `00:05+07:00` về ngày hôm trước → Pin bằng unit tests ở Task 1 & Task 2 và live DB test biên `16:59:59Z` vs `17:00:00Z` ở Task 5.
3. **SQL LIKE Wildcard Injection (`%`, `_`, `\`) & `BigInt` từ `COUNT(*)` trong `$queryRaw`:** `locationKeyword = "%"` hoặc `"_"` chưa escape sẽ khớp mọi khu trọ; `COUNT(*)` chưa cast `::int` trả `BigInt` làm `res.json()` throw lỗi 500 → Pin bằng unit tests `escapeSqlLike` ở Task 2 và live DB integration test truyền `locationKeyword = "%"` / `"100%"` ở Task 5.
4. **Sự cố khu vực chung (`RepairTicket.roomId = null`), Khiếu nại 3 nhánh FK nullable & Khu trọ `ARCHIVED`:** Join `repair_tickets` qua `room_id` sẽ làm mất sự cố khu vực chung khi lọc `locationKeyword`; quên lọc `Property.status = 'ACTIVE'` sẽ tính nhầm phòng chưa archive trong khu trọ đã archive → Pin bằng live DB integration test phủ đủ 3 nhánh `Complaint` (`targetRoom`, `originTicket`, `contract`), `RepairTicket` `roomId = null`, và `Property.status = 'ARCHIVED'` ở Task 5.
5. **Giao thoa `Room.adminLocked = true` trên phòng `RENTED` (BP-05) & hợp đồng từng kích hoạt sau đó chuyển `TERMINATED`/`RENEWED`:** Phải giữ nguyên bất biến `vacant + held + rented + maintenance === totalRooms` đồng thời đếm `adminLockedRooms`, và không làm hụt `newActiveContracts` / `contractActivations` khi hợp đồng đổi trạng thái về sau → Pin bằng unit test ở Task 4 và live DB integration test ở Task 5.

---

## File Structure

- Create: `src/modules/admin-dashboard/admin-dashboard.types.ts`
- Create: `src/modules/admin-dashboard/admin-dashboard.validation.ts`
- Create: `src/modules/admin-dashboard/admin-dashboard.helpers.ts`
- Create: `src/modules/admin-dashboard/admin-dashboard.repository.ts`
- Create: `src/modules/admin-dashboard/admin-dashboard.service.ts`
- Create: `src/modules/admin-dashboard/admin-dashboard.controller.ts`
- Create: `src/modules/admin-dashboard/admin-dashboard.routes.ts`
- Modify: `src/app.ts` (+2 dòng: import & mount `adminDashboardRouter`)
- Test: `tests/admin-dashboard/admin-dashboard.validation-helpers.test.ts`
- Test: `tests/admin-dashboard/admin-dashboard.service.test.ts`
- Test: `tests/admin-dashboard/admin-dashboard-api.test.ts`
- Test: `tests/admin-dashboard/admin-dashboard-db.integration.test.ts`

---

### Task 1: Constants, Types & Zod Validation (`admin-dashboard.types.ts`, `admin-dashboard.validation.ts`)

**Files:**
- Create: `src/modules/admin-dashboard/admin-dashboard.types.ts`
- Create: `src/modules/admin-dashboard/admin-dashboard.validation.ts`
- Test: `tests/admin-dashboard/admin-dashboard.validation-helpers.test.ts` (phần validation)

**Interfaces:**
- Consumes:
  - `ApiError` (`src/common/errors/api-error.ts`)
  - `OPEN_COMPLAINT_STATUSES` (`src/common/constants/admin-complaint.constants.ts`)
  - `REPAIR_TICKET_STATUS`, `DEPOSIT_RECEIPT_STATUS`, `LANDLORD_APPLICATION_STATUS` (`src/common/constants/phase3-status.ts`)
- Produces in `src/modules/admin-dashboard/admin-dashboard.types.ts`:
  - `ADMIN_DASHBOARD_TIMEZONE = 'Asia/Ho_Chi_Minh' as const`
  - `MAX_DATE_RANGE_DAYS = 365 as const`
  - `DEFAULT_OVERVIEW_DAYS = 30 as const`
  - `TRENDS_DAILY_THRESHOLD_DAYS = 90 as const`
  - `MAX_LOCATION_KEYWORD_LENGTH = 100 as const`
  - `MAX_OCCUPANCY_AREAS = 20 as const`
  - `OPEN_REPAIR_TICKET_STATUSES = [REPAIR_TICKET_STATUS.OPEN, REPAIR_TICKET_STATUS.IN_PROGRESS, REPAIR_TICKET_STATUS.AWAITING_CONFIRMATION] as const`
  - `DASHBOARD_TREND_PERIODS = ['LAST_7_DAYS', 'LAST_30_DAYS', 'LAST_6_MONTHS'] as const`
  - `DashboardTrendPeriod = (typeof DASHBOARD_TREND_PERIODS)[number]`
  - `DashboardTrendGranularity = 'DAY' | 'MONTH'`
  - `OVERVIEW_FILTER_SCOPE: DashboardFilterScope` (khớp 100% OpenAPI `defaultOverview` example)
  - `TRENDS_FILTER_SCOPE: DashboardFilterScope` (khớp 100% OpenAPI `last7DaysFiltered` example)
  - `AdminDashboardOverviewQuery = { from?: string; to?: string; locationKeyword?: string }`
  - `AdminDashboardTrendsQuery = { period?: DashboardTrendPeriod; from?: string; to?: string; locationKeyword?: string }`
  - `ResolvedDateRange = { from: string; to: string; fromStartUtc: Date; toEndExclusiveUtc: Date; spanDays: number }`
  - `ResolvedTrendsRange = ResolvedDateRange & { period: DashboardTrendPeriod | null; granularity: DashboardTrendGranularity }`
  - Response DTOs khớp 100% `docs/openapi/admin-dashboard.yaml`: `DashboardFilterScope`, `AdminDashboardOverviewFiltersDTO`, `AdminDashboardTrendsFiltersDTO`, `DashboardUserMetricsDTO`, `DashboardPropertyMetricsDTO`, `DashboardWorkflowMetricsDTO`, `DashboardSafetyMetricsDTO`, `AdminDashboardOverviewResponseDTO`, `TrendCountPointDTO`, `ComplaintAndRepairTrendPointDTO`, `OccupancyByAreaItemDTO`, `AdminDashboardTrendsResponseDTO`
  - Repository raw result interfaces: `UserMetricsAggregateRow`, `PropertyRoomsAggregateRow`, `TimeSeriesBucketRow`, `OccupancyByAreaRawRow`
- Produces in `src/modules/admin-dashboard/admin-dashboard.validation.ts`:
  - `validateAdminDashboardOverviewQuery(query: unknown): AdminDashboardOverviewQuery`
  - `validateAdminDashboardTrendsQuery(query: unknown): AdminDashboardTrendsQuery`

- [ ] **Step 1: Write failing validation unit tests in `tests/admin-dashboard/admin-dashboard.validation-helpers.test.ts`**

Viết suite `describe('Admin Dashboard Validation')` kiểm tra đầy đủ edge cases Q1:
- `validateAdminDashboardOverviewQuery`:
  - `{}` → trả `{}` hợp lệ.
  - `{ from: '2026-11-07', to: '2026-12-06', locationKeyword: '  Thủ Đức  ' }` → trả `{ from: '2026-11-07', to: '2026-12-06', locationKeyword: 'Thủ Đức' }`.
  - Biên đúng 365 ngày (`from: '2026-01-01', to: '2026-12-31'`) và năm nhuận (`from: '2024-02-29', to: '2024-02-29'`) → PASS.
  - Từ chối với `ApiError(400, 'VALIDATION_ERROR')`:
    - Chỉ truyền `from` (thiếu `to`) hoặc chỉ truyền `to` (thiếu `from`).
    - `from > to` (`2026-12-07` > `2026-12-06`).
    - Khoảng 366 ngày (`from: '2025-12-31', to: '2026-12-31'`).
    - Ngày không tồn tại (`2026-02-30`, `2026-04-31`, `2026-13-01`, `2025-02-29`) hoặc sai định dạng (`06-12-2026`).
    - Chuỗi rỗng `?from=`, `?to=`, `?locationKeyword=`, `?locationKeyword=   `.
    - `locationKeyword` dài 101 ký tự.
    - Tham số thừa (`.strict()`), ví dụ `{ location: 'Thủ Đức' }` hoặc `{ period: 'LAST_7_DAYS' }` trên `/dashboard`.
    - Tham số lặp mảng (Express query array `from: ['2026-11-01', '2026-11-02']`).
- `validateAdminDashboardTrendsQuery`:
  - `{}` → trả `{}` hợp lệ (service mặc định `LAST_30_DAYS`).
  - `{ period: 'LAST_7_DAYS' }`, `{ period: 'LAST_30_DAYS' }`, `{ period: 'LAST_6_MONTHS', locationKeyword: 'Quận 1' }` → PASS.
  - `{ from: '2026-01-01', to: '2026-06-30' }` → PASS.
  - Từ chối với `ApiError(400, 'VALIDATION_ERROR')`:
    - Truyền đồng thời `period` và `from`/`to` (cả 3 biến thể: `period + from + to`, `period + from`, `period + to`).
    - Chỉ truyền 1 trong 2 `from`/`to`.
    - `period` ngoài enum (`LAST_90_DAYS`, `''`).
    - `from > to`, `spanDays > 365`, ngày ảo `2026-02-30`, tham số thừa.

- [ ] **Step 2: Run test to verify it fails**

Run: `npx tsx --test tests/admin-dashboard/admin-dashboard.validation-helpers.test.ts`
Expected: FAIL (cannot find module `admin-dashboard.validation`).

- [ ] **Step 3: Implement `admin-dashboard.types.ts` and `admin-dashboard.validation.ts`**

- Trong `admin-dashboard.types.ts`: định nghĩa đủ hằng số, filterScope cố định (`OVERVIEW_FILTER_SCOPE`, `TRENDS_FILTER_SCOPE`), DTOs và repository row types khớp 100% OpenAPI 3.1.
- Trong `admin-dashboard.validation.ts`:
  - Dùng `z.object(...).strict()` với Zod 4.6.7.
  - Validate ngày thực bằng hàm kiểm regex `/^\d{4}-\d{2}-\d{2}$/` + kiểm vòng tròn `Date.UTC(y, m - 1, d)` (không dùng `Date.parse` lỏng lẻo).
  - Dùng `.superRefine()` để kiểm tra đủ cặp `from`/`to`, `from <= to`, `spanDays <= 365`, và mutual exclusion `period` vs `from`/`to`.
  - Chuyển mọi `ZodError` sang `ApiError(400, 'VALIDATION_ERROR', 'Dữ liệu đầu vào không hợp lệ', errors)`.

- [ ] **Step 4: Run test to verify it passes**

Run: `npx tsx --test tests/admin-dashboard/admin-dashboard.validation-helpers.test.ts`
Expected: PASS (0 failures).

- [ ] **Step 5: Commit (optional checkpoint for Feature Builder)**

```bash
git add src/modules/admin-dashboard/admin-dashboard.types.ts src/modules/admin-dashboard/admin-dashboard.validation.ts tests/admin-dashboard/admin-dashboard.validation-helpers.test.ts
git commit -m "feat(admin-dashboard): add types, constants, and strict Zod query validation"
```

---

### Task 2: Pure Helpers (`UTC+7` Range, `DAY`/`MONTH` Zero-Fill Buckets, `occupancyRate`, `escapeSqlLike`) & Privacy Key Guard

**Files:**
- Create: `src/modules/admin-dashboard/admin-dashboard.helpers.ts`
- Test: `tests/admin-dashboard/admin-dashboard.validation-helpers.test.ts` (bổ sung suite helpers & privacy guard)

**Interfaces:**
- Consumes: `AdminDashboardOverviewQuery`, `AdminDashboardTrendsQuery`, `DashboardTrendGranularity`, `ResolvedDateRange`, `ResolvedTrendsRange`, `TimeSeriesBucketRow`, `TrendCountPointDTO`, `ComplaintAndRepairTrendPointDTO`, hằng số từ Task 1.
- Produces in `src/modules/admin-dashboard/admin-dashboard.helpers.ts`:
  - `isValidCalendarDate(dateStr: string): boolean`
  - `calendarDateToDayIndex(dateStr: string): number`
  - `formatVietnamDate(date: Date): string` (trả `YYYY-MM-DD` theo `UTC+7`)
  - `shiftCalendarDate(dateStr: string, deltaDays: number): string`
  - `toVnHalfOpenUtcRange(from: string, to: string): { fromStartUtc: Date; toEndExclusiveUtc: Date }`
  - `resolveOverviewDateRange(query: Pick<AdminDashboardOverviewQuery, 'from' | 'to'>, now?: Date): ResolvedDateRange`
  - `resolveTrendsDateRange(query: Pick<AdminDashboardTrendsQuery, 'period' | 'from' | 'to'>, now?: Date): ResolvedTrendsRange`
  - `buildContinuousLabels(from: string, to: string, granularity: DashboardTrendGranularity): string[]`
  - `fillCountTrendSeries(labels: readonly string[], rows: readonly TimeSeriesBucketRow[]): TrendCountPointDTO[]`
  - `fillComplaintAndRepairSeries(labels: readonly string[], complaintRows: readonly TimeSeriesBucketRow[], repairRows: readonly TimeSeriesBucketRow[]): ComplaintAndRepairTrendPointDTO[]`
  - `calculateOccupancyRate(rentedRooms: number, totalRooms: number): number`
  - `escapeSqlLike(keyword: string): string` (escape `\`, `%`, `_`)
  - `buildSqlLikePattern(keyword: string): string` (`%${escapeSqlLike(keyword)}%`)

- [ ] **Step 1: Add failing helper & privacy guard unit tests to `tests/admin-dashboard/admin-dashboard.validation-helpers.test.ts`**

Viết các test cases phủ:
- `formatVietnamDate` & `toVnHalfOpenUtcRange`:
  - `new Date('2026-12-05T16:59:59.999Z')` → `'2026-12-05'`; `new Date('2026-12-05T17:00:00.000Z')` → `'2026-12-06'` (đúng biên nửa đêm `UTC+7`).
  - `toVnHalfOpenUtcRange('2026-11-07', '2026-12-06')` → `fromStartUtc.toISOString() === '2026-11-06T17:00:00.000Z'`, `toEndExclusiveUtc.toISOString() === '2026-12-06T17:00:00.000Z'`.
- `resolveOverviewDateRange`:
  - Mặc định với `now = new Date('2026-12-06T03:00:00.000Z')` → `from = '2026-11-07'`, `to = '2026-12-06'`, `spanDays = 30`.
- `resolveTrendsDateRange`:
  - Mặc định (`{}`) → `period = 'LAST_30_DAYS'`, `granularity = 'DAY'`, `from = '2026-11-07'`, `to = '2026-12-06'`, 30 labels.
  - `LAST_7_DAYS` → `granularity = 'DAY'`, `from = '2026-11-30'`, `to = '2026-12-06'`, 7 labels.
  - `LAST_6_MONTHS` với `now = '2026-03-15T05:00:00.000Z'` (vắt qua năm cũ!) → `granularity = 'MONTH'`, `from = '2025-10-01'`, `to = '2026-03-15'`, 6 labels `['2025-10', '2025-11', '2025-12', '2026-01', '2026-02', '2026-03']`.
  - Custom `from`/`to` đúng biên 90 ngày (`2026-09-08..2026-12-06`) → `period = null`, `granularity = 'DAY'`, 90 labels.
  - Custom `from`/`to` biên 91 ngày (`2026-09-07..2026-12-06`) → `period = null`, `granularity = 'MONTH'`, 4 labels `['2026-09', '2026-10', '2026-11', '2026-12']`.
- `buildContinuousLabels`, `fillCountTrendSeries`, `fillComplaintAndRepairSeries`:
  - Xử lý qua năm nhuận `2024-02-28..2024-03-01` (`['2024-02-28', '2024-02-29', '2024-03-01']`).
  - Input rows rỗng `[]` vẫn trả đủ mốc với `count = 0` / `complaintsCount = 0, repairTicketsCount = 0`.
  - Merge đúng số lượng cho mốc có dữ liệu và giữ `0` cho mốc khuyết.
- `calculateOccupancyRate`:
  - `(0, 0) === 0`, `(3, 0) === 0`, `(1, 3) === 33.33`, `(2, 3) === 66.67`, `(392, 512) === 76.56`, `(10, 10) === 100`.
- `escapeSqlLike` & `buildSqlLikePattern`:
  - `'100%_test\\path'` → `'100\\%\\_test\\\\path'`, pattern `'%100\\%\\_test\\\\path%'`.
- Shared test utility `assertNoForbiddenDashboardKeys(payload)` (đặt trong test helper hoặc dùng lại ở Task 4 & Task 5): đệ quy kiểm tra toàn bộ keys của JSON object/array không chứa `revenue`, `monthlyRent`, `depositRequired`, `rentSnapshot`, `depositSnapshot`, `totalAmount`, `baseAmount`, `paidAmount`, `lateFee`, `repairCost`, `finalBalance`, `passwordHash`, `password_hash`, `email`, `phone`, `idCardNumber`, `cccd`, `dateOfBirth`.

- [ ] **Step 2: Run test to verify it fails**

Run: `npx tsx --test tests/admin-dashboard/admin-dashboard.validation-helpers.test.ts`
Expected: FAIL (cannot find module `admin-dashboard.helpers`).

- [ ] **Step 3: Implement `src/modules/admin-dashboard/admin-dashboard.helpers.ts`**

- Sử dụng `VN_OFFSET_MS = 7 * 60 * 60 * 1000` và phép tính `Date.UTC` thuần túy (độc lập với timezone hệ điều hành Windows/Linux của máy chạy server).
- Tái sử dụng `isValidCalendarDate` và `calendarDateToDayIndex` trong `admin-dashboard.validation.ts` để giữ DRY (tránh trùng logic kiểm ngày lịch).
- Cài đặt `calculateOccupancyRate` = `totalRooms <= 0 ? 0 : Math.round((rentedRooms / totalRooms) * 10000) / 100`.

- [ ] **Step 4: Run test to verify it passes**

Run: `npx tsx --test tests/admin-dashboard/admin-dashboard.validation-helpers.test.ts`
Expected: PASS (0 failures).

- [ ] **Step 5: Commit (optional checkpoint for Feature Builder)**

```bash
git add src/modules/admin-dashboard/admin-dashboard.helpers.ts src/modules/admin-dashboard/admin-dashboard.validation.ts tests/admin-dashboard/admin-dashboard.validation-helpers.test.ts
git commit -m "feat(admin-dashboard): add UTC+7 date range, zero-fill bucket, and SQL LIKE escape helpers"
```

---

### Task 3: Repository Layer (`admin-dashboard.repository.ts`)

**Files:**
- Create: `src/modules/admin-dashboard/admin-dashboard.repository.ts`

**Interfaces:**
- Consumes:
  - `prisma` (`src/infrastructure/database/prisma.ts`), `Prisma` (`@prisma/client`)
  - `OPEN_COMPLAINT_STATUSES` (`src/common/constants/admin-complaint.constants.ts`)
  - `DEPOSIT_RECEIPT_STATUS`, `LANDLORD_APPLICATION_STATUS` (`src/common/constants/phase3-status.ts`)
  - `buildSqlLikePattern` (Task 2)
  - `DashboardTrendGranularity`, `MAX_OCCUPANCY_AREAS`, `OPEN_REPAIR_TICKET_STATUSES`, raw row types (Task 1)
- Produces (`AdminDashboardRepository`):
  - `getOverviewMetrics(params: { fromStartUtc: Date; toEndExclusiveUtc: Date; locationKeyword?: string }): Promise<{ users: UserMetricsAggregateRow; totalProperties: number; rooms: PropertyRoomsAggregateRow; pendingLandlordVerifications: number; newActiveContracts: number; confirmedDepositCount: number; pendingComplaints: number; openRepairTickets: number }>`
  - `getTrendsData(params: { fromStartUtc: Date; toEndExclusiveUtc: Date; granularity: DashboardTrendGranularity; locationKeyword?: string }): Promise<{ userGrowthRows: TimeSeriesBucketRow[]; contractActivationRows: TimeSeriesBucketRow[]; complaintTrendRows: TimeSeriesBucketRow[]; repairTicketTrendRows: TimeSeriesBucketRow[]; totalMatchedProperties: number; occupancyByAreaRows: OccupancyByAreaRawRow[] }>`

- [ ] **Step 1: Implement `src/modules/admin-dashboard/admin-dashboard.repository.ts`**

Chi tiết truy vấn bắt buộc (100% parameterized `Prisma.sql`, **không bao giờ** select cột tiền tệ hay PII):
1. **`getOverviewMetrics` chạy 8 truy vấn độc lập đồng thời qua `Promise.all`:**
   - **(1) `users` (1 câu `$queryRaw` duy nhất cho `userMetrics` + `badDebtUsers`):**
     ```sql
     SELECT
       COUNT(*)::int AS "totalUsers",
       COUNT(*) FILTER (WHERE role = 'TENANT' AND account_status = 'ACTIVE')::int AS "activeTenants",
       COUNT(*) FILTER (WHERE role = 'LANDLORD' AND account_status = 'ACTIVE')::int AS "approvedLandlords",
       COUNT(*) FILTER (WHERE account_status = 'LOCKED')::int AS "lockedUsers",
       COUNT(*) FILTER (
         WHERE role IN ('TENANT', 'LANDLORD')
           AND created_at >= ${fromStartUtc}
           AND created_at < ${toEndExclusiveUtc}
       )::int AS "newUsersInPeriod",
       COUNT(*) FILTER (WHERE has_bad_debt = true)::int AS "badDebtUsers"
     FROM users
     ```
   - **(2) `totalProperties` (`$queryRaw` hoặc `prisma.property.count`):** `properties.status = 'ACTIVE'` (+ `address ILIKE ${likePattern} ESCAPE '\'` khi có `locationKeyword`).
   - **(3) `rooms` (1 câu `$queryRaw` trên `rooms r INNER JOIN properties p ON p.id = r.property_id`):**
     - `WHERE r.is_archived = false AND p.status = 'ACTIVE'` (+ `AND p.address ILIKE ${likePattern} ESCAPE '\'` khi có `locationKeyword`).
     - `COUNT(*)::int AS "totalRooms"`, `COUNT(*) FILTER (WHERE r.occupancy_status = 'VACANT')::int AS "vacantRooms"`, `HELD`, `RENTED`, `MAINTENANCE`, `COUNT(*) FILTER (WHERE r.admin_locked = true)::int AS "adminLockedRooms"`.
   - **(4) `pendingLandlordVerifications`:** `prisma.landlordApplication.count({ where: { status: LANDLORD_APPLICATION_STATUS.PENDING } })` (global snapshot).
   - **(5) `newActiveContracts`:** `$queryRaw` trên `contracts c` (khi có `locationKeyword` `INNER JOIN rooms r ON r.id = c.room_id INNER JOIN properties p ON p.id = r.property_id AND p.address ILIKE ${likePattern} ESCAPE '\'`), `WHERE c.activated_at >= ${fromStartUtc} AND c.activated_at < ${toEndExclusiveUtc}` (`COUNT(*)::int`).
   - **(6) `confirmedDepositCount`:** `$queryRaw` trên `deposit_receipts dr` (khi có `locationKeyword` `INNER JOIN contracts c ON c.id = dr.contract_id INNER JOIN rooms r ON r.id = c.room_id INNER JOIN properties p ON p.id = r.property_id AND p.address ILIKE ${likePattern} ESCAPE '\'`), **`WHERE dr.status = ${DEPOSIT_RECEIPT_STATUS.CONFIRMED} AND dr.confirmed_at >= ${fromStartUtc} AND dr.confirmed_at < ${toEndExclusiveUtc}`** (`COUNT(*)::int`).
   - **(7) `pendingComplaints`:** `$queryRaw` trên `complaints cp`:
     - `WHERE cp.status = ANY(${[...OPEN_COMPLAINT_STATUSES]}::text[])`
     - Khi có `locationKeyword`: thêm `LEFT JOIN rooms tr ON tr.id = cp.target_room_id LEFT JOIN properties tp ON tp.id = tr.property_id LEFT JOIN repair_tickets rt ON rt.id = cp.origin_ticket_id LEFT JOIN properties rtp ON rtp.id = rt.property_id LEFT JOIN contracts c ON c.id = cp.contract_id LEFT JOIN rooms cr ON cr.id = c.room_id LEFT JOIN properties crp ON crp.id = cr.property_id` và `AND (tp.address ILIKE ${likePattern} ESCAPE '\' OR rtp.address ILIKE ${likePattern} ESCAPE '\' OR crp.address ILIKE ${likePattern} ESCAPE '\')`.
   - **(8) `openRepairTickets`:** `$queryRaw` trên `repair_tickets rt` (khi có `locationKeyword` `INNER JOIN properties p ON p.id = rt.property_id AND p.address ILIKE ${likePattern} ESCAPE '\'`), `WHERE rt.status = ANY(${[...OPEN_REPAIR_TICKET_STATUSES]}::text[])` (lọc trực tiếp qua `rt.property_id`, bảo toàn phiếu khu vực chung `room_id IS NULL`!).
2. **`getTrendsData` chạy 6 truy vấn độc lập đồng thời qua `Promise.all`:**
   - Chọn nhánh tĩnh theo `granularity` (`'DAY'` dùng `date_trunc('day', <col> AT TIME ZONE 'Asia/Ho_Chi_Minh')` + `'YYYY-MM-DD'`; `'MONTH'` dùng `date_trunc('month', ...)` + `'YYYY-MM'`), **tuyệt đối không dùng `Prisma.raw` từ input người dùng**.
   - **(1) `userGrowthRows`:** `users` (`role IN ('TENANT', 'LANDLORD')`, `created_at >= fromStartUtc AND created_at < toEndExclusiveUtc`, global).
   - **(2) `contractActivationRows`:** `contracts` (`activated_at >= fromStartUtc AND activated_at < toEndExclusiveUtc`, optional `locationKeyword` via `rooms → properties`).
   - **(3) `complaintTrendRows`:** `complaints` (`created_at >= fromStartUtc AND created_at < toEndExclusiveUtc`, optional `locationKeyword` via 3-path `OR` `LEFT JOIN`).
   - **(4) `repairTicketTrendRows`:** `repair_tickets` (`created_at >= fromStartUtc AND created_at < toEndExclusiveUtc`, optional `locationKeyword` via `properties` on `rt.property_id`).
   - **(5) `totalMatchedProperties`:** `COUNT(*)::int` trên `properties` với `status = 'ACTIVE'` (+ optional `address ILIKE ${likePattern} ESCAPE '\'`).
   - **(6) `occupancyByAreaRows`:** `properties p LEFT JOIN rooms r ON r.property_id = p.id AND r.is_archived = false` với `WHERE p.status = 'ACTIVE'` (+ optional `locationKeyword`), `GROUP BY p.id, p.name, p.address`, `ORDER BY occupancyRate DESC, totalRooms DESC, p.name ASC, p.id ASC`, `LIMIT ${MAX_OCCUPANCY_AREAS}`.

- [ ] **Step 2: Run TypeScript typecheck to verify SQL typing & imports compile cleanly**

Run: `npm run typecheck`
Expected: PASS (0 errors).

- [ ] **Step 3: Commit (optional checkpoint for Feature Builder)**

```bash
git add src/modules/admin-dashboard/admin-dashboard.repository.ts
git commit -m "feat(admin-dashboard): implement parameterized PostgreSQL repository with Promise.all"
```

---

### Task 4: Service, Controller, Routes, App Mount & Service Unit Tests

**Files:**
- Create: `src/modules/admin-dashboard/admin-dashboard.service.ts`
- Create: `src/modules/admin-dashboard/admin-dashboard.controller.ts`
- Create: `src/modules/admin-dashboard/admin-dashboard.routes.ts`
- Modify: `src/app.ts` (+2 dòng: import + `app.use(adminDashboardRouter);`)
- Test: `tests/admin-dashboard/admin-dashboard.service.test.ts`

**Interfaces:**
- Consumes:
  - `AdminDashboardRepository` (Task 3)
  - Pure helpers (Task 2)
  - Types & validators (Task 1)
  - `requireRole` (`src/common/middleware/require-role.ts`)
- Produces:
  - `AdminDashboardService.getOverview(query: AdminDashboardOverviewQuery, now?: Date): Promise<AdminDashboardOverviewResponseDTO>`
  - `AdminDashboardService.getTrends(query: AdminDashboardTrendsQuery, now?: Date): Promise<AdminDashboardTrendsResponseDTO>`
  - `getAdminDashboardOverviewController`, `getAdminDashboardTrendsController` (`admin-dashboard.controller.ts`)
  - `adminDashboardRouter` (`admin-dashboard.routes.ts`) mounting:
    - `GET /api/v1/admin/dashboard` với `requireRole('ADMIN')`
    - `GET /api/v1/admin/dashboard/trends` với `requireRole('ADMIN')`

- [ ] **Step 1: Write failing service unit tests in `tests/admin-dashboard/admin-dashboard.service.test.ts`**

Viết unit tests (mock `AdminDashboardRepository.getOverviewMetrics` và `AdminDashboardRepository.getTrendsData`, khôi phục trong `finally`):
- **Static architecture guard:** Đọc nội dung `src/modules/admin-dashboard/admin-dashboard.service.ts` và assert KHÔNG chứa `infrastructure/database/prisma` hay `prisma.`.
- `AdminDashboardService.getOverview`:
  - Khi `totalRooms === 0` → `occupancyRate === 0` (không chia `0` / `NaN` / `Infinity`).
  - Khi có phòng vừa `RENTED` vừa `adminLocked = true` → bảo toàn `vacantRooms + heldRooms + rentedRooms + maintenanceRooms === totalRooms` và `adminLockedRooms` trả chính xác độc lập; `occupancyRate` làm tròn 2 chữ số thập phân (`0..100`).
  - Trả đúng `appliedFilters` (`from`, `to`, `timezone: 'Asia/Ho_Chi_Minh'`, `locationKeyword: query.locationKeyword ?? null`), `filterScope` (`OVERVIEW_FILTER_SCOPE`), và `generatedAt` ISO-8601.
  - Gọi `assertNoForbiddenDashboardKeys(overview)` → 0 lỗi.
- `AdminDashboardService.getTrends`:
  - Preset `LAST_7_DAYS` và `LAST_6_MONTHS` và custom `from`/`to`: kiểm tra repository nhận đúng `fromStartUtc`, `toEndExclusiveUtc`, `granularity`, `locationKeyword`.
  - Repository trả sparse rows (hoặc rỗng `[]`) → `userGrowth`, `contractActivations`, `complaintAndRepairTrends` vẫn có độ dài đầy đủ theo `labels`, mốc khuyết có giá trị `0`.
  - `occupancyByArea` tính `occupancyRate` an toàn khi một khu trọ có `totalRooms = 0` → `occupancyRate = 0`, kèm `totalMatchedProperties`.
  - Gọi `assertNoForbiddenDashboardKeys(trends)` → 0 lỗi.

- [ ] **Step 2: Run test to verify it fails**

Run: `npx tsx --test tests/admin-dashboard/admin-dashboard.service.test.ts`
Expected: FAIL (module not found).

- [ ] **Step 3: Implement `admin-dashboard.service.ts`, `admin-dashboard.controller.ts`, `admin-dashboard.routes.ts` and mount in `src/app.ts`**

- `admin-dashboard.service.ts`:
  - **Không import `prisma`**.
  - Dùng `resolveOverviewDateRange` / `resolveTrendsDateRange`, gọi `AdminDashboardRepository`, lắp ghép DTO phẳng theo đúng OpenAPI 3.1.
- `admin-dashboard.controller.ts`:
  - Validate `req.query` bằng `validateAdminDashboardOverviewQuery` / `validateAdminDashboardTrendsQuery`.
  - Đặt `res.setHeader('Cache-Control', 'no-store')` và `res.setHeader('X-Content-Type-Options', 'nosniff')`.
  - Trả `res.status(200).json(result)`.
- `admin-dashboard.routes.ts`:
  - `adminDashboardRouter.get('/api/v1/admin/dashboard', requireRole('ADMIN'), getAdminDashboardOverviewController);`
  - `adminDashboardRouter.get('/api/v1/admin/dashboard/trends', requireRole('ADMIN'), getAdminDashboardTrendsController);`
- `src/app.ts`:
  - Thêm đúng 1 dòng `import { adminDashboardRouter } from './modules/admin-dashboard/admin-dashboard.routes';` theo thứ tự alphabet (trên `authRoutes`) và 1 dòng `app.use(adminDashboardRouter);` trước `app.use(errorHandler);`.

- [ ] **Step 4: Run test to verify it passes**

Run: `npx tsx --test tests/admin-dashboard/admin-dashboard.service.test.ts`
Expected: PASS (0 failures).

- [ ] **Step 5: Commit (optional checkpoint for Feature Builder)**

```bash
git add src/modules/admin-dashboard/admin-dashboard.service.ts src/modules/admin-dashboard/admin-dashboard.controller.ts src/modules/admin-dashboard/admin-dashboard.routes.ts src/app.ts tests/admin-dashboard/admin-dashboard.service.test.ts
git commit -m "feat(admin-dashboard): implement service, controller, routes, and mount router in app"
```

---

### Task 5: HTTP API Tests & Live PostgreSQL Integration Tests (`rentmate_test` Isolated Guard)

**Files:**
- Test: `tests/admin-dashboard/admin-dashboard-api.test.ts`
- Test: `tests/admin-dashboard/admin-dashboard-db.integration.test.ts`

**Interfaces:**
- Consumes: `app` (`src/app.ts`), `prisma` (`src/infrastructure/database/prisma.ts`), `signAccessToken` (`src/modules/auth/auth.security.ts`), `AdminDashboardService` (mock trong HTTP test), `AdminDashboardOverviewResponseDTO` & `AdminDashboardTrendsResponseDTO` (Task 1).

- [ ] **Step 1: Write HTTP API tests in `tests/admin-dashboard/admin-dashboard-api.test.ts`**

Khởi chạy `http.createServer(app)` trên port ngẫu nhiên `0`, mock `prisma.user.findUnique` (hoặc dùng token với user mock) và `AdminDashboardService`, khôi phục sạch trong `after` / `finally`:
- Cả `GET /api/v1/admin/dashboard` và `GET /api/v1/admin/dashboard/trends`:
  - Không có `Authorization` header → `401 UNAUTHORIZED`.
  - JWT sai/hết hạn → `401 UNAUTHORIZED`.
  - Role `TENANT` (`ACTIVE`) → `403 FORBIDDEN`.
  - Role `LANDLORD` (`ACTIVE`) → `403 FORBIDDEN`.
  - Role `ADMIN` nhưng `accountStatus = 'LOCKED'` → `403 ACCOUNT_LOCKED`.
  - Query validation error (`from > to`, chỉ truyền `from`, `spanDays > 365`, `period` + `from`/`to`, tham số thừa) → `400 VALIDATION_ERROR`.
  - Role `ADMIN` (`ACTIVE`) với query hợp lệ → `200 OK`, xác minh response headers `cache-control === 'no-store'` và `x-content-type-options === 'nosniff'`, và body khớp DTO + `assertNoForbiddenDashboardKeys`.

- [ ] **Step 2: Run HTTP API tests**

Run: `npx tsx --test tests/admin-dashboard/admin-dashboard-api.test.ts`
Expected: PASS (0 failures).

- [ ] **Step 3: Write Live PostgreSQL Integration Tests in `tests/admin-dashboard/admin-dashboard-db.integration.test.ts`**

**Guard bảo vệ `rentmate_dev` bắt buộc ở đầu file (khớp mẫu `contract-renewal-db.integration.test.ts`):**
```ts
const testDbUrl = process.env.RENTMATE_DASHBOARD_TEST_DATABASE_URL?.trim();
const isDevDb = (url?: string) => Boolean(url && /\/rentmate_dev(\?|$)/i.test(url));
const isolatedDb = Boolean(testDbUrl)
  && process.env.DATABASE_URL === testDbUrl
  && !isDevDb(testDbUrl)
  && !isDevDb(process.env.DATABASE_URL);
```
Dùng `describe('Admin Dashboard PostgreSQL Live DB Integration Tests', { skip: isolatedDb ? false : 'Cần DATABASE_URL trỏ đến DB test riêng (rentmate_test) khớp RENTMATE_DASHBOARD_TEST_DATABASE_URL' }, () => { ... })`.

**Kịch bản seed & kiểm chứng live DB phủ 100% Q1–Q8 (dọn sạch dữ liệu seed theo IDs trong `after`, không truncate bảng người khác trừ khi DB test cô lập; dùng mốc ngày cố định rõ ràng và `locationKeyword` duy nhất theo run prefix để assert chính xác tuyệt đối):**
1. **User Metrics (Q3) & Safety `badDebtUsers` (Q6):**
   - Tạo `ADMIN` (`ACTIVE`), `TENANT` (`ACTIVE`, tạo trong kỳ), `LANDLORD` (`ACTIVE`, tạo trong kỳ), `TENANT` (`LOCKED`, `hasBadDebt = true`, tạo ngoài kỳ), `ADMIN` tạo trong kỳ → xác minh delta `totalUsers`, `activeTenants`, `approvedLandlords`, `lockedUsers`, `badDebtUsers`, và xác minh `newUsersInPeriod` + `userGrowth` **KHÔNG đếm `ADMIN`**.
2. **Property Metrics (Q4) & `ARCHIVED` + `adminLocked` overlap:**
   - Tạo khu trọ `ACTIVE` tại khu vực test (`addrA`), gồm: 1 phòng `VACANT`, 1 phòng `HELD`, 1 phòng `RENTED` + `adminLocked = true`, 1 phòng `MAINTENANCE`, và 1 phòng `isArchived = true` (bị loại).
   - Tạo thêm 1 khu trọ `status = 'ARCHIVED'` cùng `addrA` có 1 phòng `isArchived = false` → xác minh bị loại hoàn toàn khỏi `totalProperties`, `totalRooms`, và `occupancyByArea`.
   - Assert `totalProperties === 1`, `totalRooms === 4`, `vacantRooms === 1`, `heldRooms === 1`, `rentedRooms === 1`, `maintenanceRooms === 1`, `adminLockedRooms === 1`, `occupancyRate === 25`.
3. **Workflow Metrics (Q5) — gồm bẫy `DepositReceipt` `REJECTED` & `Contract` đổi trạng thái:**
   - Tạo `LandlordApplication` `PENDING` nộp từ 60 ngày trước → vẫn được đếm trong `pendingLandlordVerifications` (snapshot).
   - Tạo 1 `Contract` kích hoạt trong kỳ `from..to` nhưng hiện đã chuyển `TERMINATED`, + 1 `Contract` gia hạn (`renewedFromId`) kích hoạt trong kỳ, + 1 `Contract` `DRAFT` (`activatedAt = null`) → assert `newActiveContracts === 2` (lọc theo `addrA`).
   - Tạo 1 `DepositReceipt` `status = 'CONFIRMED'` (`confirmedAt` trong kỳ) + 1 `DepositReceipt` `status = 'REJECTED'` (`confirmedAt` cũng trong kỳ!) → assert **`confirmedDepositCount === 1`** (không đếm nhầm `REJECTED`).
4. **Safety Metrics (Q6) & `locationKeyword` 3 nhánh `Complaint` + `RepairTicket.roomId = null` (Q2):**
   - Tạo 3 `Complaint` mở (`SUBMITTED`, `INVESTIGATING`, `NEED_MORE_INFO`) gắn lần lượt qua `targetRoomId`, `originTicketId`, và `contractId` tại `addrA`, + 1 `Complaint` `RESOLVED` (không đếm), + 1 `Complaint` chỉ gắn `targetUserId` (không gắn property — không khớp khi lọc `locationKeyword = addrA`). Assert `pendingComplaints === 3` khi lọc `addrA`.
   - Tạo 1 `RepairTicket` `OPEN` với **`roomId = null`** gắn `propertyId` tại `addrA`, + 1 `RepairTicket` `IN_PROGRESS` gắn phòng, + 1 `RepairTicket` `CLOSED` → assert `openRepairTickets === 2` khi lọc `addrA`.
5. **Biên nửa đêm `UTC+7` (`16:59:59Z` vs `17:00:00Z`), `SQL LIKE` escape (`%`) & Zero-filled Trends (Q1, Q2):**
   - Tạo sự kiện lúc `2026-11-30T16:59:59.000Z` (`2026-11-30 23:59:59+07:00`) và `2026-11-30T17:00:00.000Z` (`2026-12-01 00:00:00+07:00`) → gọi `/trends?from=2026-11-30&to=2026-12-02` và assert 2 sự kiện rơi chính xác vào 2 bucket `'2026-11-30'` và `'2026-12-01'`, còn bucket `'2026-12-02'` vẫn tồn tại với giá trị `0`.
   - Gọi `/trends?from=2026-07-01&to=2026-12-06` (`> 90 ngày`) → assert `granularity === 'MONTH'` và đủ 6 mốc `'2026-07'..'2026-12'`.
   - Gọi `/dashboard?locationKeyword=%` (ký tự wildcard) → không trả toàn bộ khu trọ (đã escape `\%`).
6. **`occupancyByArea` Top 20 & Sort Order (Q7):**
   - Tạo 22 khu trọ `ACTIVE` cùng từ khóa riêng `top20Tag` với tỷ lệ lấp đầy khác nhau → gọi `/trends?locationKeyword=<top20Tag>` → assert `totalMatchedProperties === 22`, `occupancyByArea.length === 20`, và thứ tự sắp xếp khớp `occupancyRate DESC, totalRooms DESC, propertyName ASC, propertyId ASC`.
7. **Privacy & Non-Financial Assert (Q8):**
   - Chạy `assertNoForbiddenDashboardKeys` đệ quy trên cả response `GET /api/v1/admin/dashboard` và `GET /api/v1/admin/dashboard/trends` → xác nhận **0** forbidden keys tài chính/PII, headers `Cache-Control: no-store`, `X-Content-Type-Options: nosniff`.
8. **RBAC trên live app:** `TENANT` / `LANDLORD` gọi cả 2 endpoint → `403 FORBIDDEN`.

- [ ] **Step 4: Run Live PostgreSQL Integration Tests on `rentmate_test`**

Run (PowerShell — tuyệt đối trỏ `rentmate_test`):
```powershell
$env:RENTMATE_DASHBOARD_TEST_DATABASE_URL = "postgresql://<user>:<pass>@localhost:5432/rentmate_test"
$env:DATABASE_URL = $env:RENTMATE_DASHBOARD_TEST_DATABASE_URL
npx tsx --test tests/admin-dashboard/admin-dashboard-db.integration.test.ts
```
Expected: PASS (toàn bộ test cases đều chạy thực tế — 0 skipped, 0 failed).

- [ ] **Step 5: Commit (optional checkpoint for Feature Builder)**

```bash
git add tests/admin-dashboard/admin-dashboard-api.test.ts tests/admin-dashboard/admin-dashboard-db.integration.test.ts
git commit -m "test(admin-dashboard): add HTTP RBAC tests and live PostgreSQL integration tests"
```

---

### Task 6: Verification Checklist & Self-Review trước khi báo cáo PR

**Files:**
- Verify only (không tạo file ngoài phạm vi).

- [ ] **Step 1: TypeScript Typecheck & Build**

Run:
```bash
npm run typecheck
npm run build
```
Expected: Exit code `0` cho cả hai lệnh (`tsc --noEmit` và `tsc`).

- [ ] **Step 2: Database Connection Check**

Run:
```bash
npm run db:check
```
Expected: Exit code `0` (kết nối PostgreSQL an toàn).

- [ ] **Step 3: OpenAPI 3.1 YAML & `$ref` + Privacy Check**

Run: Kiểm tra parse YAML (`docs/openapi/admin-dashboard.yaml`), xác minh `brokenRefs === 0` và `forbiddenFinancialOrPiiKeys === 0`.
Expected: PASS (0 lỗi).

- [ ] **Step 4: Targeted Module Tests on `rentmate_test` + Full Repo Test Suite**

Run:
```powershell
$env:RENTMATE_DASHBOARD_TEST_DATABASE_URL = "postgresql://<user>:<pass>@localhost:5432/rentmate_test"
$env:DATABASE_URL = $env:RENTMATE_DASHBOARD_TEST_DATABASE_URL
npx tsx --test tests/admin-dashboard/*.test.ts
```
Và chạy full suite (sau khi khôi phục env mặc định):
```bash
npm test
```
Expected: Toàn bộ `tests/admin-dashboard/*.test.ts` PASS (0 skipped khi có `rentmate_test`), full `npm test` PASS.

- [ ] **Step 5: Diff Cleanliness, Conflict Scope & Privacy Self-Review**

Run:
```bash
git status --short
git diff --check
git diff --stat src/app.ts
```
Expected:
- `git diff --check` trả exit code `0` (không có lỗi whitespace/conflict markers).
- `prisma/schema.prisma`, `package.json`, `package-lock.json`, `src/common/**`, `.env` **không bị sửa đổi**.
- `src/app.ts` chỉ thêm đúng 2 dòng (`import` + `app.use(adminDashboardRouter);`).
- Không có bất kỳ trường doanh thu, giá phòng, tiền cọc VND hay PII nào trong toàn bộ module `src/modules/admin-dashboard/`.
