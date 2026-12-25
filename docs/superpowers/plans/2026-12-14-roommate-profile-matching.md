# [BE-P5-01] Hồ sơ Ở ghép, Lọc cứng 2 chiều & Chấm điểm Tương thích Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Triển khai hoàn chỉnh phân hệ Hồ sơ Ở ghép (`UC-30`), Lọc cứng 2 chiều & Chấm điểm Tương thích (`UC-32`, `BR-20..22`) trong `src/modules/roommates/` với 6 endpoints dành cho `TENANT` `ACTIVE`, bảo đảm Anti-IDOR (`404`), Privacy-by-Default (`email: null`, mở khóa SĐT có điều kiện), và export hàm thuần `calculateRoommateCompatibility` làm Single Source of Truth cho `BE-P5-02` & `BE-P5-07`.

**Architecture:** Layered Modular Monolith cô lập trong `src/modules/roommates/` theo luồng `Routes (requireRole('TENANT')) → Controller (Zod .strict()) → Service (BR-20..22, Anti-IDOR 404) → Pure Compatibility Engine (roommate-compatibility.ts) + Mapper + Repository (Prisma Singleton) → PostgreSQL`. Mount duy nhất 2 dòng trong `src/app.ts` (`import { roommateRouter }` và `app.use(roommateRouter);`) để tránh xung đột với `BE-P5-04` và `BE-P5-06`.

**Tech Stack:** Express 5.3.0, TypeScript (CommonJS), Prisma Client 6.19.3, PostgreSQL, Zod 4.6.7, Node.js 24 Native Test Runner (`node:test`, `node:assert/strict`, `tsx --test`). Không cài thêm dependency ngoài.

**Spec:** [docs/superpowers/specs/2026-12-14-roommate-profile-matching-design.md](../specs/2026-12-14-roommate-profile-matching-design.md)
**OpenAPI:** [docs/openapi/roommate-matching.yaml](../../openapi/roommate-matching.yaml)
**Status:** `REFINED FINAL (Gate #1 Approved)`

---

## Global Constraints

- **Zero DB Schema Drift:** Tuyệt đối không sửa `prisma/schema.prisma`, không tạo migration mới. `RoommateProfile.maxBudget` là `Decimal(14, 2)` — luôn convert `Number(row.maxBudget)` khi tính toán/trả DTO.
- **Zero Dependency Creep:** Không chạy `npm install`; không sửa `package.json` / `package-lock.json`.
- **CommonJS & Prisma Singleton:** Giữ `"module": "CommonJS"`; chỉ import singleton `prisma` từ `src/infrastructure/database/prisma.ts` bên trong `roommate.repository.ts`, không tạo `new PrismaClient()`.
- **Chống xung đột Phase 5 Đợt 1 (`BE-P5-04`, `BE-P5-06`):** Toàn bộ mã nguồn mới nằm trong `src/modules/roommates/` và `tests/roommates/`; không sửa `src/common/**`, `src/modules/conversations/**`, `src/modules/ai/**`; `src/app.ts` chỉ thêm đúng 2 dòng (`roommateRouter`).
- **Tái sử dụng Constants:** Import toàn bộ enum/hằng số từ `src/common/constants/roommate.constants.ts` (không định nghĩa lại).
- **Bảo vệ DB phát triển (`rentmate_dev`):** Live PostgreSQL integration test bắt buộc có guard kiểm tra `RENTMATE_ROOMMATE_TEST_DATABASE_URL` khớp `DATABASE_URL` và từ chối mọi DB URL chứa `rentmate_dev`.

## Review Focus

1. **Chuẩn hóa tiếng Việt chữ `đ`/`Đ` và token ngắn (`< 2` ký tự) trong `districtKeyword`:** `String.prototype.normalize('NFD').replace(/[\u0300-\u036f]/g, '')` không tự chuyển `đ/Đ -> d`; phải replace riêng `/[đĐ]/g -> 'd'`. Tách dấu phẩy, loại bỏ mọi token có độ dài `< 2` ký tự (`token.length >= 2`) trước khi so khớp chuỗi con 2 chiều, và validate `districtKeyword` / `district` dài `2..180` ký tự sau trim → Pin bằng unit tests ở **Task 1** & **Task 2**.
2. **Prisma `Decimal` trên `maxBudget` & ngưỡng lệch 50% (`0.5`):** `Prisma.Decimal` không cộng trừ trực tiếp bằng toán tử JS; biên `diffRatio === 0.5` (ví dụ `4_000_000` vs `2_000_000`) phải **đạt** lọc cứng và nhận **`0` điểm** `maxBudget` (clamp `>= 0` khi gọi trực tiếp cho cặp đã kết nối lệch `> 50%`) → Pin bằng unit tests ở **Task 2**.
3. **Caller đang `PAUSED` vẫn xem được `/candidates`, `/{profileId}`, `/{profileId}/compatibility`, nhưng caller chưa có hồ sơ nhận `422 ROOMMATE_PROFILE_REQUIRED`:** Không được lọc `myProfile.status === 'SEARCHING'` khi kiểm tra quyền caller → Pin bằng HTTP/Service tests ở **Task 4** & PostgreSQL DB integration tests ở **Task 5**.
4. **Anti-IDOR `404` & Ngoại lệ `ACCEPTED` / cùng `RoommateGroup` active (`leftAt IS NULL` và `group.status !== ROOMMATE_GROUP_STATUS.DISSOLVED`):** Truy cập chính mình, user `LOCKED`/`INACTIVE`, hồ sơ `PAUSED`, hoặc lệch lọc cứng đều trả `404 ROOMMATE_CANDIDATE_NOT_FOUND` — **trừ** khi 2 bên đã `ACCEPTED` hoặc đang cùng `RoommateGroup` active (`leftAt IS NULL` và `group.status !== ROOMMATE_GROUP_STATUS.DISSOLVED`) thì miễn **cả `PAUSED` lẫn lọc cứng 2 chiều** và mở khóa `phone` (`isPhoneUnlocked = true`), trong khi `email` luôn `null` → Pin bằng PostgreSQL DB integration tests ở **Task 5**.
5. **Upsert `PUT /me` giữ nguyên `status` khi cập nhật không truyền `status`, mặc định `SEARCHING` khi tạo mới, và cho phép đổi `gender`:** Không được gán cứng `status: 'SEARCHING'` trong nhánh `update` của `prisma.roommateProfile.upsert` → Pin bằng PostgreSQL DB integration tests ở **Task 5**.

---

## File Structure

- Create: `src/modules/roommates/roommate.types.ts`
- Create: `src/modules/roommates/roommate-compatibility.ts`
- Create: `src/modules/roommates/roommate.validation.ts`
- Create: `src/modules/roommates/roommate.mapper.ts`
- Create: `src/modules/roommates/roommate.repository.ts`
- Create: `src/modules/roommates/roommate.service.ts`
- Create: `src/modules/roommates/roommate.controller.ts`
- Create: `src/modules/roommates/roommate.routes.ts`
- Create: `src/modules/roommates/index.ts`
- Modify: `src/app.ts` (+2 dòng: import & mount `roommateRouter`)
- Test: `tests/roommates/roommate-compatibility.test.ts`
- Test: `tests/roommates/roommate.validation.test.ts`
- Test: `tests/roommates/roommate-api.test.ts`
- Test: `tests/roommates/roommate-db.integration.test.ts`

---

### Task 1: Types & Zod Validation (`roommate.types.ts`, `roommate.validation.ts`)

**Files:**
- Create: `src/modules/roommates/roommate.types.ts`
- Create: `src/modules/roommates/roommate.validation.ts`
- Test: `tests/roommates/roommate.validation.test.ts`

**Interfaces:**
- Consumes: `ApiError` (`src/common/errors/api-error.ts`), constants từ `src/common/constants/roommate.constants.ts`.
- Produces in `roommate.types.ts`: `CompatibilityProfileInput`, `CompatibilityFactorKey`, `CompatibilityFactor`, `CompatibilityResult`, `UpsertRoommateProfileInput`, `UpdateRoommateVisibilityInput`, `ListRoommateCandidatesQuery` (gồm `page`, `pageSize`, `district?`, `university?`, `minBudget?`, `maxBudget?`, `preferredGender?`, `sleepSchedule?`, `smoking?`, `hasPets?`), `MyRoommateProfileDTO`, `RoommateCandidateSummaryDTO`, `RoommateCandidateDetailDTO`, `PaginatedRoommateCandidatesDTO`, `RoommateCompatibilityResponseDTO`, `RoommateProfileWithUserRecord`.
- Produces in `roommate.validation.ts`: `validateUpsertRoommateProfileBody(body: unknown)`, `validateUpdateRoommateVisibilityBody(body: unknown)`, `validateListRoommateCandidatesQuery(query: unknown)`, `validateProfileIdParam(profileId: unknown): string`.

- [ ] **Step 1: Write failing validation unit tests in `tests/roommates/roommate.validation.test.ts`**
  - Kiểm tra `validateUpsertRoommateProfileBody`: từ chối thiếu field bắt buộc, `maxBudget <= 0`, `districtKeyword` rỗng / `< 2` ký tự sau trim / chuỗi chỉ có token `< 2` ký tự (như `", , a"`), `gender` ngoài enum, field thừa (`.strict()`), `bio > 2000` ký tự; chấp nhận hợp lệ cả khi có/không có `status` và nullable `university`/`major`/`hometown`/`bio`.
  - Kiểm tra `validateUpdateRoommateVisibilityBody`: chỉ chấp nhận `SEARCHING | PAUSED`, từ chối field thừa.
  - Kiểm tra `validateListRoommateCandidatesQuery`: mặc định `page = 1, pageSize = 10`; chấp nhận `?university=` (`1..150` ký tự sau trim) và `?district=` (`2..180` ký tự sau trim); từ chối `district` `< 2` ký tự, `university` rỗng hoặc `> 150` ký tự, `pageSize > 50`, `minBudget > maxBudget`, `smoking` không phải boolean string, tham số thừa.
  - Kiểm tra `validateProfileIdParam`: chấp nhận UUID hợp lệ, từ chối chuỗi không phải UUID với `ApiError(400, 'VALIDATION_ERROR')`.
- [ ] **Step 2: Run test to verify it fails**
  - Run: `npx tsx --test tests/roommates/roommate.validation.test.ts`
  - Expected: FAIL (`Cannot find module`).
- [ ] **Step 3: Implement `roommate.types.ts` and `roommate.validation.ts`**
  - Dùng `zod` `.strict()`, parse query boolean (`'true' | 'false'`), số (`z.coerce.number()`), trim chuỗi.
- [ ] **Step 4: Run test to verify it passes**
  - Run: `npx tsx --test tests/roommates/roommate.validation.test.ts`
  - Expected: PASS.
- [ ] **Step 5: Commit**
  - `git add src/modules/roommates/roommate.types.ts src/modules/roommates/roommate.validation.ts tests/roommates/roommate.validation.test.ts`
  - `git commit -m "feat(roommates): add types and zod validation for BE-P5-01"`

---

### Task 2: Pure Compatibility & Hard-Filter Engine (`roommate-compatibility.ts`)

**Files:**
- Create: `src/modules/roommates/roommate-compatibility.ts`
- Test: `tests/roommates/roommate-compatibility.test.ts`

**Interfaces:**
- Produces (exported for `roommate.service.ts`, `BE-P5-02`, `BE-P5-07`):
  - `normalizeVietnameseText(input: string): string`
  - `splitDistrictKeywords(raw: string): string[]`
  - `matchDistrictKeywords(keywordA: string, keywordB: string): boolean`
  - `passesTwoWayHardFilter(profileA: CompatibilityProfileInput, profileB: CompatibilityProfileInput): boolean`
  - `calculateRoommateCompatibility(profileA: CompatibilityProfileInput, profileB: CompatibilityProfileInput): CompatibilityResult`

- [ ] **Step 1: Write failing unit tests in `tests/roommates/roommate-compatibility.test.ts`**
  - `normalizeVietnameseText`: `"Thủ Đức, Đống Đa"` → `"thu duc, dong da"`, xử lý `đ/Đ`, khoảng trắng thừa.
  - `splitDistrictKeywords` & `matchDistrictKeywords`:
    - `"Thủ Đức, Quận 9"` vs `"TP. Thủ Đức"` → `true`; `"Quận 1"` vs `"Bình Thạnh"` → `false`.
    - Bắt buộc: `"Thủ Đức, q"` **không** khớp `"Quận 1"` qua token `"q"` (`false`); `", , a"` → `splitDistrictKeywords` trả `[]` và `matchDistrictKeywords` trả `false`.
  - `passesTwoWayHardFilter`:
    - Giới tính 2 chiều (`ANY` ↔ `MALE`, `MALE` ↔ `FEMALE` fail).
    - Ngân sách biên `4_000_000` vs `2_000_000` (`diffRatio = 0.5` → `true`), `4_000_000` vs `1_999_999` (`false`), `0` hoặc âm (`false`).
  - `calculateRoommateCompatibility`:
    - 3 test vectors từ Spec Mục 4.3 (score `100`, `65`, `0`).
    - Kiểm tra `maxBudget` clamp `>= 0` khi gọi trực tiếp cho cặp lệch `> 50%`.
    - Kiểm tra đủ 7 `factors[]` và `sum(factors.score) === matchScore`.
- [ ] **Step 2: Run test to verify it fails**
  - Run: `npx tsx --test tests/roommates/roommate-compatibility.test.ts`
  - Expected: FAIL.
- [ ] **Step 3: Implement `src/modules/roommates/roommate-compatibility.ts`**
  - Pure, deterministic, zero DB/Express imports.
- [ ] **Step 4: Run test to verify it passes**
  - Run: `npx tsx --test tests/roommates/roommate-compatibility.test.ts`
  - Expected: PASS.
- [ ] **Step 5: Commit**
  - `git add src/modules/roommates/roommate-compatibility.ts tests/roommates/roommate-compatibility.test.ts`
  - `git commit -m "feat(roommates): add pure hard-filter and compatibility scoring engine"`

---

### Task 3: Mapper & Repository (`roommate.mapper.ts`, `roommate.repository.ts`)

**Files:**
- Create: `src/modules/roommates/roommate.mapper.ts`
- Create: `src/modules/roommates/roommate.repository.ts`

**Interfaces:**
- Consumes: `prisma` singleton (`src/infrastructure/database/prisma.ts`), `ROOMMATE_PROFILE_STATUS`, `ROOMMATE_CONNECTION_STATUS`, `ROOMMATE_GROUP_STATUS`, `ROOMMATE_RULES` (`src/common/constants/roommate.constants.ts`).
- Produces in `roommate.mapper.ts`:
  - `toCompatibilityProfileInput(record): CompatibilityProfileInput`
  - `mapToMyRoommateProfileDTO(record): MyRoommateProfileDTO`
  - `mapToCandidateSummaryDTO(record, matchScore): RoommateCandidateSummaryDTO` (`phone: null`, `email: null`, `isPhoneUnlocked: false`)
  - `mapToCandidateDetailDTO(record, compatibility, isPhoneUnlocked): RoommateCandidateDetailDTO` (`phone: isPhoneUnlocked ? record.user.phone : null`, `email: null`)
- Produces in `roommate.repository.ts`:
  - `RoommateRepository.findProfileByUserId(userId)`
  - `RoommateRepository.upsertProfileByUserId(userId, input)` (create với `status ?? 'SEARCHING'`; update chỉ set `status` nếu `input.status !== undefined`)
  - `RoommateRepository.updateProfileStatus(profileId, status)`
  - `RoommateRepository.findCandidatePool(myProfile, query)` (DB pre-filter: `id !== myProfile.id`, `status = 'SEARCHING'`, `user: { accountStatus: 'ACTIVE', role: 'TENANT' }`, 2-way gender, `maxBudget` trong `[myBudget * 0.5, myBudget * 2]`, plus `minBudget`/`maxBudget`/`preferredGender`/`sleepSchedule`/`smoking`/`hasPets`, và `university: { not: null }` khi có `query.university`)
  - `RoommateRepository.findProfileWithUserById(profileId)`
  - `RoommateRepository.hasContactUnlockRelation(profileIdA, profileIdB)` (kiểm tra `RoommateConnection.status = ROOMMATE_CONNECTION_STATUS.ACCEPTED` 2 chiều HOẶC cùng `RoommateGroupMember` với **cả** `leftAt IS NULL` **và** `group: { status: { not: ROOMMATE_GROUP_STATUS.DISSOLVED } }`)

- [ ] **Step 1: Implement `roommate.mapper.ts` và `roommate.repository.ts`**
  - Select allowlist tường minh trên `User`: `{ id, fullName, phone, avatarUrl, role, accountStatus }` — tuyệt đối không select `passwordHash`, `idCardNumber`, `dateOfBirth`, `address`, `hasBadDebt`.
- [ ] **Step 2: Run typecheck to verify compilation**
  - Run: `npm run typecheck`
  - Expected: 0 errors.
- [ ] **Step 3: Commit**
  - `git add src/modules/roommates/roommate.mapper.ts src/modules/roommates/roommate.repository.ts`
  - `git commit -m "feat(roommates): add mapper and prisma repository for BE-P5-01"`

---

### Task 4: Service, Controller, Routes, Barrel Export & Mount `src/app.ts`

**Files:**
- Create: `src/modules/roommates/roommate.service.ts`
- Create: `src/modules/roommates/roommate.controller.ts`
- Create: `src/modules/roommates/roommate.routes.ts`
- Create: `src/modules/roommates/index.ts`
- Modify: `src/app.ts` (+2 dòng: `import { roommateRouter }` và `app.use(roommateRouter);`)
- Test: `tests/roommates/roommate-api.test.ts`

- [ ] **Step 1: Write failing HTTP API & Auth/RBAC tests in `tests/roommates/roommate-api.test.ts`**
  - Kiểm tra tất cả 6 endpoints:
    - Thiếu token → `401 UNAUTHORIZED`.
    - Role `LANDLORD` hoặc `ADMIN` → `403 FORBIDDEN`.
    - `accountStatus = 'LOCKED'` → `403 ACCOUNT_LOCKED`.
    - `profileId` sai định dạng UUID → `400 VALIDATION_ERROR`.
    - Body/query sai chuẩn `.strict()` → `400 VALIDATION_ERROR`.
    - `PATCH /visibility`, `GET /candidates`, `GET /{profileId}`, `GET /{profileId}/compatibility` khi chưa tạo hồ sơ → `422 ROOMMATE_PROFILE_REQUIRED`.
    - `GET /roommate-profiles/me` khi chưa tạo hồ sơ → `404 ROOMMATE_PROFILE_NOT_FOUND`.
    - `GET /{profileId}` khi chính mình / user `LOCKED` / `PAUSED` chưa kết nối / lệch lọc cứng → `404 ROOMMATE_CANDIDATE_NOT_FOUND`.
- [ ] **Step 2: Run test to verify it fails**
  - Run: `npx tsx --test tests/roommates/roommate-api.test.ts`
  - Expected: FAIL.
- [ ] **Step 3: Implement `roommate.service.ts`, `roommate.controller.ts`, `roommate.routes.ts`, `index.ts` and mount in `src/app.ts`**
  - Trong `roommate.service.ts`: lọc `?university=` bằng `candidate.university !== null && normalizeVietnameseText(candidate.university).includes(normalizeVietnameseText(query.university))`; lọc `?district=` bằng `matchDistrictKeywords`; giữ `phone: null, isPhoneUnlocked: false` trên `/candidates`; miễn `PAUSED` và lọc cứng 2 chiều tại `GET /{profileId}` & `/{profileId}/compatibility` khi `hasContactUnlockRelation === true` và target user `ACTIVE`.
- [ ] **Step 4: Run test to verify it passes**
  - Run: `npx tsx --test tests/roommates/roommate-api.test.ts`
  - Expected: PASS.
- [ ] **Step 5: Commit**
  - `git add src/modules/roommates/ src/app.ts tests/roommates/roommate-api.test.ts`
  - `git commit -m "feat(roommates): wire service, controller, routes and mount roommateRouter"`

---

### Task 5: PostgreSQL Live DB Integration Tests (`roommate-db.integration.test.ts`)

**Files:**
- Create: `tests/roommates/roommate-db.integration.test.ts`

- [ ] **Step 1: Write comprehensive PostgreSQL live DB integration tests**
  - Bắt buộc có guard `isIsolatedRoommateTestDb()` (chặn `rentmate_dev`, yêu cầu `DATABASE_URL === RENTMATE_ROOMMATE_TEST_DATABASE_URL`).
  - Kịch bản test bắt buộc:
    1. `PUT /me` tạo mới không truyền `status` → `SEARCHING`; cập nhật không truyền `status` giữ nguyên `PAUSED`; cho phép sửa `gender`.
    2. `PATCH /me/visibility` chuyển `SEARCHING` ↔ `PAUSED`.
    3. Caller đang `PAUSED` vẫn gọi được `GET /candidates`, `GET /{profileId}`, `GET /{profileId}/compatibility`.
    4. `GET /candidates`: lọc cứng 2 chiều (giới tính 2 chiều + `maxBudget` lệch `> 50%` bị loại), loại user `LOCKED`, loại hồ sơ `PAUSED`, lọc `?district=` tiếng Việt không dấu/có `đ`, lọc `?university=` khớp không dấu/không phân biệt hoa thường và **loại ứng viên `university: null`**, lọc `?preferredGender=` (mâu thuẫn `myProfile.preferredGender` → `items: []`), sắp xếp `matchScore DESC, updatedAt DESC, id ASC`, phân trang `page`/`pageSize`, ứng viên đã `ACCEPTED` vẫn hiện nếu `SEARCHING` nhưng luôn giữ `phone: null`, `email: null`, `isPhoneUnlocked: false`, `displayName = fullName`.
    5. `GET /{profileId}` & `/{profileId}/compatibility`:
       - Chưa kết nối: `isPhoneUnlocked = false`, `phone = null`, `email = null`.
       - Có `RoommateConnection.status = 'ACCEPTED'` (cả 2 chiều): `isPhoneUnlocked = true`, trả `phone` thật, `email = null`, và vẫn xem được kể cả khi đối phương chuyển sang `PAUSED` **hoặc** `maxBudget` lệch `> 50%`.
       - Cùng `RoommateGroupMember` với `leftAt IS NULL` và `group.status !== ROOMMATE_GROUP_STATUS.DISSOLVED`: `isPhoneUnlocked = true`, trả `phone` thật, vẫn xem được khi đối phương `PAUSED`; khi `leftAt` khác `null` **hoặc** `group.status === ROOMMATE_GROUP_STATUS.DISSOLVED` (dù `leftAt IS NULL`) → không mở khóa SĐT và trả `404` nếu đối phương `PAUSED` hoặc lệch lọc cứng.
- [ ] **Step 2: Run integration tests (against isolated test DB if configured)**
  - Run: `npx tsx --test tests/roommates/roommate-db.integration.test.ts`
- [ ] **Step 3: Commit**
  - `git add tests/roommates/roommate-db.integration.test.ts`
  - `git commit -m "test(roommates): add PostgreSQL integration tests for BE-P5-01"`

---

### Task 6: Final Verification Gate

- [ ] **Step 1: Run all 4 required checks (`AGENTS.md §4`)**
  - `npm run typecheck` (Expected: 0 TypeScript errors)
  - `npm run build` (Expected: clean build to `dist/`)
  - `npm test` (Expected: all unit, API, and integration tests pass)
  - `npm run db:check` (Expected: PostgreSQL connection OK)
  - `git diff --check` (Expected: no trailing whitespace / conflict markers)
  - `git status --short` (Expected: clean working tree with only expected files)
