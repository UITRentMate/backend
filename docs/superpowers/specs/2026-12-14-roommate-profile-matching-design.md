# Technical Design Specification: Hồ sơ Ở ghép, Lọc cứng 2 chiều & Chấm điểm Tương thích (UC-30, UC-32 / BE-P5-01)

- **Mã Issue:** `UITRentMate/backend#107` (`[BE-P5-01] Hồ sơ Ở ghép (UC-30), Lọc cứng 2 chiều & Chấm điểm tương thích (UC-32, BR-20..22)`)
- **Tài liệu tham chiếu:** `UC-30`, `UC-32`, `BR-20`, `BR-21`, `BR-22`, `AGENTS.md`, `CONTRIBUTING.md`, `docs/folder_structure.md`
- **Tác giả:** Feature Architect (đối chiếu 14 quyết định nghiệp vụ & kỹ thuật đã chốt giữa Owner & Team Lead qua `/grill-me` vòng 1 & vòng 2)
- **Ngày lập / Phê duyệt:** 2026-12-14
- **Nhánh triển khai:** `feat/be-p5-01-roommate-profile-matching` (tách trực tiếp từ `origin/staging`, đã có `BE-P5-00` PR #115)
- **Module mục tiêu:** `src/modules/roommates/`, `tests/roommates/`
- **Đặc tả OpenAPI 3.1:** [docs/openapi/roommate-matching.yaml](../../openapi/roommate-matching.yaml)
- **Kế hoạch triển khai:** [docs/superpowers/plans/2026-12-14-roommate-profile-matching.md](../plans/2026-12-14-roommate-profile-matching.md)
- **Trạng thái:** **`REFINED FINAL (Gate #1 Approved)`**

---

## 1. Mục tiêu Nghiệp vụ, Phạm vi & Ranh giới Module

Xây dựng phân hệ **Hồ sơ Ở ghép (`UC-30`), Lọc cứng 2 chiều & Chấm điểm Tương thích (`UC-32`, `BR-20..22`)** dành riêng cho Người thuê trọ (`role = 'TENANT'`, `accountStatus = 'ACTIVE'`) với **6 endpoints**:

1. `PUT /api/v1/roommate-profiles/me` — Tạo mới hoặc cập nhật đầy đủ Hồ sơ ở ghép (`UC-30`).
2. `GET /api/v1/roommate-profiles/me` — Xem hồ sơ ở ghép của chính mình.
3. `PATCH /api/v1/roommate-profiles/me/visibility` — Bật/tắt trạng thái tìm bạn (`SEARCHING` ↔ `PAUSED`).
4. `GET /api/v1/roommate-matches/candidates` — Tìm & lọc danh sách ứng viên phù hợp, lọc cứng 2 chiều (`BR-20`), chấm điểm tương thích `0..100` (`BR-21`), sắp xếp `matchScore DESC, updatedAt DESC, id ASC`, ẩn thông tin liên hệ (`BR-22`).
5. `GET /api/v1/roommate-matches/{profileId}` — Xem chi tiết hồ sơ ứng viên, chỉ mở khóa SĐT (`isPhoneUnlocked = true`) khi đã `ACCEPTED` hoặc đang cùng `RoommateGroup` active (`leftAt IS NULL` và `group.status !== ROOMMATE_GROUP_STATUS.DISSOLVED`) (`BR-22`).
6. `GET /api/v1/roommate-matches/{profileId}/compatibility` — Xem điểm tương thích tổng (`0..100`) kèm phân rã `factors[]` theo từng tiêu chí.

### Ranh giới Chống xung đột Phase 5 Đợt 1
- Song song Đợt 1 có `BE-P5-04` (#110: `src/modules/conversations/`, `docs/openapi/conversations.yaml`) và `BE-P5-06` (#112: `src/modules/ai/`, `docs/openapi/ai-assistant.yaml`). `BE-P5-01` **tuyệt đối không chạm** vào các module/file đó.
- `BE-P5-01` chỉ sở hữu:
  - `src/modules/roommates/` (gồm phần `profile` + `matching`, thiết kế sẵn cấu trúc để `BE-P5-02` kết nối 1-1 và `BE-P5-03` nhóm ở ghép mở rộng sạch).
  - `docs/openapi/roommate-matching.yaml` (tổ chức tags + reusable `components` để `BE-P5-02` & `BE-P5-03` nối thêm endpoint không cần refactor).
  - Đăng ký duy nhất `roommateRouter` trong `src/app.ts` (`+2` dòng: `import { roommateRouter }` theo alphabet + `app.use(roommateRouter);`).
- **Không sửa** `prisma/schema.prisma`, `package.json`, `src/common/**`.
- **Single Source of Truth cho `BE-P5-02` (#108) & `BE-P5-07` (#113):** Hàm thuần `calculateRoommateCompatibility(profileA, profileB)` được tách riêng trong `src/modules/roommates/roommate-compatibility.ts` (không phụ thuộc Prisma/DB/Express) và export qua `src/modules/roommates/index.ts`.

### Ngoài phạm vi (Out of Scope)
- Gửi/chấp nhận/từ chối/hủy lời mời kết nối 1-1 (`RoommateConnection` — thuộc `BE-P5-02` #108).
- Tạo/quản lý nhóm ở ghép & lời mời vào nhóm (`RoommateGroup`, `RoommateGroupMember`, `RoommateGroupInvitation` — thuộc `BE-P5-03` #109).
- Gợi ý ở ghép qua AI Assistant (`BE-P5-07` #113).

---

## 2. Đối chiếu Schema & Constants Hiện tại (`origin/staging`)

Toàn bộ bảng, cột, kiểu dữ liệu, index và constants dưới đây đã được đối chiếu trực tiếp từ `prisma/schema.prisma` và `src/common/constants/roommate.constants.ts`. **Zero DB Schema Drift — không cần migration mới.**

### 2.1. Bảng đối chiếu `prisma/schema.prisma`

| Model / Bảng PostgreSQL | Cột sử dụng | Kiểu Prisma / PostgreSQL | Ghi chú & Ràng buộc quan trọng |
|---|---|---|---|
| `RoommateProfile` (`roommate_profiles`) | `id` | `String @id @default(uuid()) @db.Uuid` | Khóa chính hồ sơ ở ghép (`profileId`). |
| | `userId` | `String @unique @db.Uuid` | FK `users(id)` (`ON DELETE RESTRICT`). 1 user chỉ có tối đa 1 `RoommateProfile`. |
| | `gender` | `String @db.VarChar(12)` | `'MALE' \| 'FEMALE'` (`ROOMMATE_GENDER`). |
| | `preferredGender` | `String @map("preferred_gender") @db.VarChar(12)` | `'MALE' \| 'FEMALE' \| 'ANY'` (`PREFERRED_GENDER`). |
| | `districtKeyword` | `String @map("district_keyword") @db.VarChar(180)` | Chuỗi khu vực mong muốn (có thể phân tách nhiều khu vực bằng dấu phẩy `,`; độ dài `2..180` ký tự sau trim và phải có ít nhất 1 token dài `>= 2` ký tự sau chuẩn hóa). |
| | `maxBudget` | `Decimal @map("max_budget") @db.Decimal(14, 2)` | **Lưu ý:** Prisma trả về `Prisma.Decimal`! Luôn convert `Number(row.maxBudget)` khi tính toán & trả DTO. |
| | `sleepSchedule` | `String @map("sleep_schedule") @db.VarChar(20)` | `'EARLY' \| 'FLEXIBLE' \| 'LATE'` (`SLEEP_SCHEDULE`). |
| | `smoking` | `Boolean` | `true \| false`. |
| | `hasPets` | `Boolean @map("has_pets")` | `true \| false`. |
| | `cookingFrequency` | `String @map("cooking_frequency") @db.VarChar(20)` | `'RARELY' \| 'OCCASIONALLY' \| 'FREQUENTLY'` (`COOKING_FREQUENCY`). |
| | `noiseLevel` | `String @map("noise_level") @db.VarChar(20)` | `'QUIET' \| 'MODERATE' \| 'LIVELY'` (`NOISE_LEVEL`). |
| | `university` | `String? @db.VarChar(150)` | Nullable. |
| | `major` | `String? @db.VarChar(150)` | Nullable. |
| | `hometown` | `String? @db.VarChar(150)` | Nullable. |
| | `bio` | `String? @db.Text` | Nullable. |
| | `status` | `String @db.VarChar(20)` | `'SEARCHING' \| 'PAUSED'` (`ROOMMATE_PROFILE_STATUS`). |
| | `createdAt`, `updatedAt` | `DateTime @db.Timestamptz(6)` | Dùng `updatedAt DESC` làm tiêu chí phụ khi sắp xếp candidates. |
| | *Indexes hiện có* | `@@unique([userId])`, `@@index([status, gender, preferredGender])` | Index composite hỗ trợ lọc `status = 'SEARCHING'` + giới tính 2 chiều. |
| `User` (`users`) | `id`, `fullName`, `phone`, `avatarUrl`, `role`, `accountStatus` | `Uuid`, `VarChar(150)`, `VarChar(20)`, `Text?`, `VarChar(20)`, `VarChar(25)` | **Cấm tuyệt đối** select `passwordHash`, `idCardNumber`, `dateOfBirth`, `address`, `hasBadDebt`. Chỉ trả `phone` khi mở khóa; `email` luôn `null`. |
| `RoommateConnection` (`roommate_connections`) | `senderProfileId`, `receiverProfileId`, `status` | `Uuid`, `Uuid`, `VarChar(20)` | Mở khóa SĐT & miễn `PAUSED`/lọc cứng khi có bản ghi `status = ROOMMATE_CONNECTION_STATUS.ACCEPTED` (`'ACCEPTED'`) giữa `(myProfileId, targetProfileId)` theo **cả 2 chiều**. |
| `RoommateGroup` (`roommate_groups`) | `id`, `status` | `Uuid`, `VarChar(25)` | `ROOMMATE_GROUP_STATUS`: `'OPEN' \| 'FULL' \| 'LOCKED_IN_RENTAL' \| 'DISSOLVED'`. Nhóm đã `'DISSOLVED'` (`ROOMMATE_GROUP_STATUS.DISSOLVED`) **không** được tính là nhóm active. |
| `RoommateGroupMember` (`roommate_group_members`) | `groupId`, `profileId`, `leftAt` | `Uuid`, `Uuid`, `Timestamptz(6)?` | Mở khóa SĐT & miễn `PAUSED`/lọc cứng khi 2 bên cùng tồn tại `groupId` với **cả** `leftAt IS NULL` **và** `group.status !== ROOMMATE_GROUP_STATUS.DISSOLVED`. Đã có `@@index([groupId, leftAt])` và `@@index([profileId, leftAt])`. |

### 2.2. Đối chiếu `src/common/constants/roommate.constants.ts`
Tất cả enum nghiệp vụ đều đã được định nghĩa sẵn trong `src/common/constants/roommate.constants.ts` (không tạo trùng lặp):
- `ROOMMATE_PROFILE_STATUS`: `'SEARCHING' | 'PAUSED'`
- `ROOMMATE_GENDER`: `'MALE' | 'FEMALE'`
- `PREFERRED_GENDER`: `'MALE' | 'FEMALE' | 'ANY'`
- `SLEEP_SCHEDULE`: `'EARLY' | 'FLEXIBLE' | 'LATE'`
- `COOKING_FREQUENCY`: `'RARELY' | 'OCCASIONALLY' | 'FREQUENTLY'`
- `NOISE_LEVEL`: `'QUIET' | 'MODERATE' | 'LIVELY'`
- `ROOMMATE_CONNECTION_STATUS`: `'PENDING' | 'ACCEPTED' | 'REJECTED' | 'CANCELLED'`
- `ROOMMATE_GROUP_STATUS`: `'OPEN' | 'FULL' | 'LOCKED_IN_RENTAL' | 'DISSOLVED'`
- `ROOMMATE_RULES.MAX_BUDGET_DIFF_RATIO = 0.5`

---

## 3. Kiến trúc Phân tầng & Hợp đồng Export

Tuân thủ Lightweight Layered Architecture (`AGENTS.md`, `docs/folder_structure.md`):

```text
Request ──► roommate.routes.ts (requireRole('TENANT'))
              ──► roommate.controller.ts (extract res.locals.currentUser, Zod .strict() validation)
                    ──► roommate.service.ts (business rules, privacy BR-22, Anti-IDOR 404, compatibility orchestration)
                          ├──► roommate-compatibility.ts (PURE functions — zero DB/Express dependencies, exported for BE-P5-02 & BE-P5-07)
                          ├──► roommate.mapper.ts (DTO mapping, email: null, phone masking)
                          └──► roommate.repository.ts (Prisma Singleton — select allowlist, DB pre-filter, connection/group check)
                                ──► PostgreSQL
```

### Danh sách File trong `src/modules/roommates/`
1. `roommate.types.ts`: Kiểu dữ liệu Input/Query/DTO, `CompatibilityProfileInput`, `CompatibilityFactor`, `CompatibilityResult`, hằng số phân trang (`DEFAULT_PAGE = 1`, `DEFAULT_PAGE_SIZE = 10`, `MAX_PAGE_SIZE = 50`).
2. `roommate-compatibility.ts`: Pure functions export cho nội bộ & module khác:
   - `normalizeVietnameseText(text: string): string`
   - `splitDistrictKeywords(raw: string): string[]`
   - `matchDistrictKeywords(keywordA: string, keywordB: string): boolean`
   - `passesTwoWayHardFilter(profileA: CompatibilityProfileInput, profileB: CompatibilityProfileInput): boolean`
   - `calculateRoommateCompatibility(profileA: CompatibilityProfileInput, profileB: CompatibilityProfileInput): CompatibilityResult`
3. `roommate.validation.ts`: Zod `.strict()` schemas (`validateUpsertRoommateProfileBody`, `validateUpdateRoommateVisibilityBody`, `validateListRoommateCandidatesQuery`, `validateProfileIdParam`).
4. `roommate.mapper.ts`: Chuyển đổi từ Prisma record sang `MyRoommateProfileDTO`, `RoommateCandidateSummaryDTO`, `RoommateCandidateDetailDTO`.
5. `roommate.repository.ts`: Truy vấn Prisma Singleton (`src/infrastructure/database/prisma.ts`).
6. `roommate.service.ts`: Business logic cho 6 endpoints.
7. `roommate.controller.ts`: Express controller (không chứa logic nghiệp vụ / truy vấn DB).
8. `roommate.routes.ts`: Định nghĩa 6 routes với `requireRole('TENANT')`, export `roommateRouter`.
9. `index.ts`: Barrel export `roommateRouter`, `calculateRoommateCompatibility`, `passesTwoWayHardFilter`, `normalizeVietnameseText`, `matchDistrictKeywords`, và các types liên quan cho `BE-P5-02`, `BE-P5-07`.

---

## 4. Thuật toán Lọc cứng 2 chiều & Chấm điểm Tương thích (`BR-20`, `BR-21`)

### 4.1. Chuẩn hóa Tiếng Việt & So khớp Khu vực (`districtKeyword`)
- **`normalizeVietnameseText(input: string): string`**:
  1. `input.normalize('NFD')`
  2. Xóa dấu tổ hợp: `.replace(/[\u0300-\u036f]/g, '')`
  3. Chuẩn hóa riêng chữ đ/Đ: `.replace(/[đĐ]/g, 'd')`
  4. `.toLowerCase().replace(/\s+/g, ' ').trim()`
- **`splitDistrictKeywords(raw: string): string[]`**:
  - Tách theo dấu phẩy `,`, chuẩn hóa từng phần tử qua `normalizeVietnameseText`, và **chỉ giữ các token có độ dài `>= 2` ký tự** (`token.length >= 2`) để tránh false-positive từ token 1 ký tự (như `"a"`, `"q"`).
  - Ví dụ: `"Thủ Đức, Quận 9 , q , Dĩ An"` → `["thu duc", "quan 9", "di an"]`.
- **`matchDistrictKeywords(keywordA: string, keywordB: string): boolean`**:
  - Tách `tokensA = splitDistrictKeywords(keywordA)` và `tokensB = splitDistrictKeywords(keywordB)`.
  - Nếu `tokensA.length === 0 || tokensB.length === 0` → trả về `false`.
  - Trả về `true` nếu tồn tại `(a ∈ tokensA, b ∈ tokensB)` sao cho `a.includes(b) || b.includes(a)`.
  - Áp dụng đồng nhất cho cả **query `?district=`** (so khớp với `candidate.districtKeyword`) và **tiêu chí điểm khu vực (`20đ`)** (so khớp giữa `myProfile.districtKeyword` và `candidate.districtKeyword`).

### 4.2. Lọc cứng 2 chiều (`passesTwoWayHardFilter(profileA, profileB)`) — `BR-20`
Ứng viên đạt lọc cứng 2 chiều khi thỏa **đồng thời**:
1. **Giới tính 2 chiều:**
   - `genderMatches(A.preferredGender, B.gender)`: `A.preferredGender === 'ANY' || A.preferredGender === B.gender`
   - `genderMatches(B.preferredGender, A.gender)`: `B.preferredGender === 'ANY' || B.preferredGender === A.gender`
2. **Ngân sách lệch tối đa 50% (`ROOMMATE_RULES.MAX_BUDGET_DIFF_RATIO = 0.5`):**
   - `maxVal = Math.max(A.maxBudget, B.maxBudget)`
   - Nếu `A.maxBudget <= 0 || B.maxBudget <= 0 || maxVal <= 0` → `false`.
   - `diffRatio = Math.abs(A.maxBudget - B.maxBudget) / maxVal`
   - Đạt khi `diffRatio <= 0.5` (tức với `A = 4_000_000`, `B` hợp lệ trong `[2_000_000, 8_000_000]`).

### 4.3. Công thức Chấm điểm `calculateRoommateCompatibility(profileA, profileB)` — `BR-21`
Tổng điểm `matchScore` là **số nguyên `0..100`** bằng tổng `score` của **7 factors** (`maxScore` cộng dồn = `100`):

| # | `key` | `maxScore` | Quy tắc tính điểm |
|---|---|---|---|
| 1 | `districtKeyword` | `20` | `matchDistrictKeywords(A.districtKeyword, B.districtKeyword) ? 20 : 0` |
| 2 | `maxBudget` | `20` | `diffRatio = Math.abs(A - B) / Math.max(A, B)`. Nếu `diffRatio >= 0.5` (ví dụ gọi trực tiếp cho cặp đã `ACCEPTED` lệch > 50%) → `0`. Ngược lại: `Math.max(0, Math.round(20 * (1 - diffRatio / 0.5)))`. |
| 3 | `smoking` | `15` | `A.smoking === B.smoking ? 15 : 0` |
| 4 | `sleepSchedule` | `15` | Giống nhau → `15`; một bên là `'FLEXIBLE'` → `10`; `'EARLY'` vs `'LATE'` → `0`. |
| 5 | `hasPets` | `10` | `A.hasPets === B.hasPets ? 10 : 0` |
| 6 | `cookingFrequency` | `10` | Map thứ tự `RARELY=0, OCCASIONALLY=1, FREQUENTLY=2`. `diff = Math.abs(idxA - idxB)`: `0 → 10`, `1 → 5`, `2 → 0`. |
| 7 | `noiseLevel` | `10` | Map thứ tự `QUIET=0, MODERATE=1, LIVELY=2`. `diff = Math.abs(idxA - idxB)`: `0 → 10`, `1 → 5`, `2 → 0`. |

#### Bảng Test Vector Minh họa (Deterministic Verification)
| Kịch bản | Đầu vào tóm tắt (A vs B) | Điểm từng factor | Tổng `matchScore` |
|---|---|---|---|
| **Vector 1 (Khớp hoàn toàn)** | `"Thủ Đức, Quận 9"` vs `"TP. Thủ Đức"`, `4tr` vs `4tr`, `smoking=false/false`, `EARLY/EARLY`, `hasPets=false/false`, `OCCASIONALLY/OCCASIONALLY`, `QUIET/QUIET` | `20 + 20 + 15 + 15 + 10 + 10 + 10` | **`100`** |
| **Vector 2 (Lệch vừa)** | `"Quận 1"` vs `"Quận 1, Quận 3"`, `4tr` vs `3tr` (`diffRatio=0.25` → `10`), `smoking=false/false`, `EARLY/FLEXIBLE` (`10`), `hasPets=false/true` (`0`), `RARELY/OCCASIONALLY` (`5`), `QUIET/MODERATE` (`5`) | `20 + 10 + 15 + 10 + 0 + 5 + 5` | **`65`** |
| **Vector 3 (Biên lệch 50% & khác lối sống)** | `"Thủ Đức"` vs `"Bình Thạnh"` (`0`), `4tr` vs `2tr` (`diffRatio=0.5` → `0`), `smoking=true/false` (`0`), `EARLY/LATE` (`0`), `hasPets=true/false` (`0`), `RARELY/FREQUENTLY` (`0`), `QUIET/LIVELY` (`0`) | `0 + 0 + 0 + 0 + 0 + 0 + 0` | **`0`** |

---

## 5. Đặc tả Chi tiết 6 Endpoints

> **Quy tắc chung:** Tất cả 6 endpoints yêu cầu `requireRole('TENANT')` (`Authorization: Bearer <JWT>`, `role === 'TENANT'`, `accountStatus === 'ACTIVE'`). Thiếu/sai token → `401 UNAUTHORIZED`; `role !== 'TENANT'` → `403 FORBIDDEN`; `accountStatus !== 'ACTIVE'` → `403 ACCOUNT_LOCKED`.

### 5.1. `PUT /api/v1/roommate-profiles/me`
- **Mô tả:** Upsert đầy đủ hồ sơ ở ghép của `currentUser.id` (`UC-30`).
- **Validation (Zod `.strict()`):**
  - Bắt buộc: `gender` (`MALE | FEMALE`), `preferredGender` (`MALE | FEMALE | ANY`), `districtKeyword` (`string` trimmed, `2..180` ký tự, và `splitDistrictKeywords(districtKeyword).length >= 1` — từ chối chuỗi chỉ gồm dấu phẩy/token `< 2` ký tự như `", , a"` với `400 VALIDATION_ERROR`), `maxBudget` (`number` finite `> 0`, `<= 999_999_999_999`), `sleepSchedule` (`EARLY | FLEXIBLE | LATE`), `smoking` (`boolean`), `hasPets` (`boolean`), `cookingFrequency` (`RARELY | OCCASIONALLY | FREQUENTLY`), `noiseLevel` (`QUIET | MODERATE | LIVELY`).
  - Tùy chọn nullable: `university` (`<= 150`), `major` (`<= 150`), `hometown` (`<= 150`), `bio` (`<= 2000`).
  - Tùy chọn: `status` (`SEARCHING | PAUSED`).
- **Nghiệp vụ:**
  - Tạo mới & không truyền `status` → mặc định `'SEARCHING'`.
  - Cập nhật & không truyền `status` → giữ nguyên `status` hiện tại trong DB.
  - Cho phép sửa toàn bộ trường (kể cả `gender`).
- **Response:** `200 OK` → `MyRoommateProfileDTO`.

### 5.2. `GET /api/v1/roommate-profiles/me`
- **Mô tả:** Lấy hồ sơ ở ghép của chính mình.
- **Nghiệp vụ:** Truy vấn `roommate_profiles` theo `userId = currentUser.id`. Nếu chưa tạo hồ sơ → trả **`404 ROOMMATE_PROFILE_NOT_FOUND`**.
- **Response:** `200 OK` → `MyRoommateProfileDTO`.

### 5.3. `PATCH /api/v1/roommate-profiles/me/visibility`
- **Mô tả:** Bật/tắt trạng thái tìm bạn (`SEARCHING` ↔ `PAUSED`).
- **Body (Zod `.strict()`):** `{ status: 'SEARCHING' | 'PAUSED' }`.
- **Nghiệp vụ:** Nếu người dùng chưa có `RoommateProfile` → `422 ROOMMATE_PROFILE_REQUIRED`. Cập nhật `status` và trả `200 OK` → `MyRoommateProfileDTO`.

### 5.4. `GET /api/v1/roommate-matches/candidates`
- **Mô tả:** Tìm & lọc danh sách ứng viên ở ghép phù hợp (`UC-32`).
- **Điều kiện tiên quyết:** Caller phải đã có `RoommateProfile` (kể cả đang `PAUSED` vẫn xem được); nếu chưa có → `422 ROOMMATE_PROFILE_REQUIRED`.
- **Query Params (Zod `.strict()`):**
  - `page`: integer `>= 1`, mặc định `1`.
  - `pageSize`: integer `1..50`, mặc định `10`.
  - `district`: string trimmed `2..180` ký tự (tùy chọn).
  - `university`: string trimmed `1..150` ký tự (tùy chọn).
  - `minBudget`: number `>= 0` (tùy chọn).
  - `maxBudget`: number `> 0` (tùy chọn; nếu truyền cả `minBudget` và `maxBudget` thì `minBudget <= maxBudget`, sai → `400 VALIDATION_ERROR`).
  - `preferredGender`: `'MALE' | 'FEMALE'` (tùy chọn — lọc theo **`candidate.gender`**, vẫn giữ nguyên lọc cứng 2 chiều của `myProfile`, nên nếu mâu thuẫn với `myProfile.preferredGender` sẽ trả `items: []`).
  - `sleepSchedule`: `'EARLY' | 'FLEXIBLE' | 'LATE'` (tùy chọn).
  - `smoking`: boolean (`'true' | 'false'`) (tùy chọn).
  - `hasPets`: boolean (`'true' | 'false'`) (tùy chọn).
- **Lọc, Chấm điểm & Sắp xếp:**
  - Lọc cứng 2 chiều (`BR-20`): loại chính mình, chỉ lấy `status = 'SEARCHING'`, `user.accountStatus = 'ACTIVE'`, `user.role = 'TENANT'`, khớp giới tính 2 chiều, `diffRatio(maxBudget) <= 0.5`.
  - Áp dụng thêm filter query:
    - `district`: `matchDistrictKeywords(candidate.districtKeyword, query.district)`.
    - `university`: lọc tại Service bằng `candidate.university !== null && normalizeVietnameseText(candidate.university).includes(normalizeVietnameseText(query.university))` (không dấu, không phân biệt hoa thường; **loại bỏ ứng viên có `university === null`**).
    - `minBudget` / `maxBudget`, `preferredGender` (lọc `candidate.gender`), `sleepSchedule`, `smoking`, `hasPets`.
  - Chấm điểm bằng `calculateRoommateCompatibility(myProfile, candidate)`.
  - Sắp xếp: `matchScore DESC, updatedAt DESC, id ASC`, rồi cắt phân trang `(page - 1) * pageSize .. page * pageSize`.
  - **Privacy (`BR-22`):** Ứng viên đã `ACCEPTED` hoặc cùng `RoommateGroup` vẫn xuất hiện trên danh sách nếu đang `SEARCHING` và qua lọc cứng, nhưng danh sách luôn giữ `displayName = user.fullName`, `phone: null`, `email: null`, `isPhoneUnlocked: false` (chỉ mở khóa `phone` tại endpoint chi tiết `GET /api/v1/roommate-matches/{profileId}`).
- **Response:** `200 OK` → `{ items: RoommateCandidateSummaryDTO[], page, pageSize, totalItems, totalPages }`.

### 5.5. `GET /api/v1/roommate-matches/{profileId}`
- **Mô tả:** Xem chi tiết hồ sơ ứng viên (`UC-32`, `BR-22`).
- **Điều kiện tiên quyết:** Caller đã có `RoommateProfile` (kể cả `PAUSED` → OK; chưa có → `422 ROOMMATE_PROFILE_REQUIRED`). `profileId` phải là UUID hợp lệ (`400 VALIDATION_ERROR` nếu sai).
- **Anti-IDOR & Quyền truy cập:**
  - Kiểm tra quan hệ kết nối trước (`RoommateRepository.hasContactUnlockRelation(myProfile.id, targetProfile.id)`):
    - Có bản ghi `RoommateConnection` với `status = ROOMMATE_CONNECTION_STATUS.ACCEPTED` theo **cả 2 chiều**, **HOẶC**
    - Hai bên cùng có bản ghi `RoommateGroupMember` trong một `groupId` mà **cả** `leftAt IS NULL` **và** `group.status !== ROOMMATE_GROUP_STATUS.DISSOLVED`.
  - Trả `404 ROOMMATE_CANDIDATE_NOT_FOUND` nếu:
    1. `profileId === myProfile.id` (chính mình).
    2. `targetProfile` không tồn tại.
    3. `targetProfile.user.accountStatus !== 'ACTIVE'` hoặc `targetProfile.user.role !== 'TENANT'`.
    4. `!isConnectedOrSameGroup` VÀ (`targetProfile.status !== 'SEARCHING'` HOẶC `!passesTwoWayHardFilter(myProfile, targetProfile)`).
  - **Ngoại lệ:** Nếu `isConnectedOrSameGroup === true` và target user vẫn `ACTIVE` (`role === 'TENANT'`), hệ thống **miễn cả `status === 'PAUSED'` lẫn lọc cứng 2 chiều** (kể cả khi một bên đã cập nhật `maxBudget` lệch > 50% hoặc đổi `gender`).
- **Mở khóa liên lạc (`BR-22`):**
  - `isPhoneUnlocked = isConnectedOrSameGroup`
  - `phone = isPhoneUnlocked ? targetProfile.user.phone : null`
  - `email = null` (luôn luôn `null`).
- **Response:** `200 OK` → `RoommateCandidateDetailDTO` (gồm thông tin hồ sơ, `displayName`, `avatarUrl`, `isPhoneUnlocked`, `phone`, `email: null`, `matchScore`, `factors[]`).

### 5.6. `GET /api/v1/roommate-matches/{profileId}/compatibility`
- **Mô tả:** Xem điểm tương thích tổng (`0..100`) và phân rã `factors[]` với ứng viên `{profileId}`.
- **Quyền truy cập & Anti-IDOR:** Áp dụng **chính xác 100%** quy tắc của `GET /api/v1/roommate-matches/{profileId}` (422 nếu caller chưa có hồ sơ, 400 nếu UUID sai, 404 theo đúng ma trận trên, ngoại lệ `ACCEPTED`/cùng nhóm active miễn `PAUSED` & lọc cứng).
- **Response:** `200 OK` → `{ targetProfileId, matchScore, factors }`.

---

## 6. Chiến lược Truy vấn PostgreSQL / Prisma & Đánh giá Hiệu năng

1. **Lọc DB trước (Index-friendly pre-filter) trong `GET /candidates`:**
   - Tận dụng `@@index([status, gender, preferredGender])` trên `roommate_profiles`:
     - `status = 'SEARCHING'`
     - `id != myProfile.id`
     - `user: { accountStatus: 'ACTIVE', role: 'TENANT' }`
     - Giới tính 2 chiều bằng Prisma `AND` / `IN` (nếu `my.preferredGender !== 'ANY'`, lọc `gender = my.preferredGender`; luôn lọc `preferredGender IN [my.gender, 'ANY']`).
     - Ngân sách 2 chiều trực tiếp ở SQL/Prisma: `maxBudget >= myBudget * 0.5 AND maxBudget <= myBudget * 2` (tương đương toán học chính xác của `|A - B| / max(A, B) <= 0.5`), kết hợp `minBudget`/`maxBudget` từ query nếu có.
     - Các filter `smoking`, `hasPets`, `sleepSchedule`, `preferredGender` (`gender = query.preferredGender`) đẩy xuống `WHERE` Prisma; riêng `query.university` lọc thêm `university: { not: null }` ở DB trước khi so khớp không dấu ở Service.
   - **Lọc & Chấm điểm trong Node.js (Application Layer):**
     - Chỉ khi có danh sách ứng viên đã qua lọc cứng từ DB (chỉ select đúng các cột cần thiết, không over-fetch), Service chạy `matchDistrictKeywords` (nếu có `?district=`), `normalizeVietnameseText` cho `?university=` (nếu có), và `calculateRoommateCompatibility`, sort theo `matchScore DESC, updatedAt DESC, id ASC`, rồi cắt `slice((page - 1) * pageSize, page * pageSize)`.
     - Lý do thực dụng (`AGENTS.md §1.1`): Chuẩn hóa tiếng Việt không dấu (`đ -> d`, tách dấu phẩy, loại token `< 2` ký tự, so khớp chuỗi con 2 chiều) không dùng được B-tree index và không phụ thuộc extension `unaccent`; xử lý trên tập ứng viên đã qua pre-filter DB bảo đảm chính xác 100% và dễ unit test.
2. **Đánh giá Index hiện có:**
   - `roommate_profiles`: đã có `@@unique([userId])` và `@@index([status, gender, preferredGender])` — đáp ứng tốt pre-filter.
   - `roommate_group_members`: đã có `@@index([groupId, leftAt])` và `@@index([profileId, leftAt])` — đáp ứng tốt kiểm tra cùng nhóm active (`leftAt IS NULL` + `group.status !== ROOMMATE_GROUP_STATUS.DISSOLVED`).
   - `roommate_connections`: hiện chưa có index trên `(senderProfileId, status)` và `(receiverProfileId, status)`; giữ nguyên `schema.prisma` theo quy tắc Zero DB Schema Drift của `BE-P5-01`.

---

## 7. Security Review Checklist

- [x] **RBAC & Account Status:** Toàn bộ 6 routes gắn `requireRole('TENANT')` (đảm bảo JWT hợp lệ, `role === 'TENANT'`, `accountStatus === 'ACTIVE'`).
- [x] **Anti-IDOR (`404` nhất quán):** Truy cập chính mình, hồ sơ `PAUSED` (chưa kết nối hoặc nhóm đã `DISSOLVED` / đã `leftAt`), user `LOCKED`/`INACTIVE`, hoặc không qua lọc cứng 2 chiều (chưa kết nối) đều trả `404 ROOMMATE_CANDIDATE_NOT_FOUND` — không trả `403` để tránh rò rỉ sự tồn tại của hồ sơ.
- [x] **Privacy-by-Default (`BR-22`):**
  - Prisma `select` allowlist tường minh; **tuyệt đối không** select `passwordHash`, `idCardNumber`, `dateOfBirth`, `address`, `hasBadDebt`.
  - `email` luôn là `null` trong mọi response matching.
  - `phone` chỉ trả trên endpoint chi tiết khi `isPhoneUnlocked = true` (có `RoommateConnection.status = ROOMMATE_CONNECTION_STATUS.ACCEPTED` hoặc cùng `RoommateGroupMember` với `leftAt IS NULL` và `group.status !== ROOMMATE_GROUP_STATUS.DISSOLVED`).
- [x] **Mass Assignment Prevention:** Mọi request body/query/params đều đi qua Zod `.strict()` — tham số thừa bị từ chối với `400 VALIDATION_ERROR`; `userId` luôn lấy từ `res.locals.currentUser.id` (không bao giờ nhận từ body).
- [x] **Bounds & Type Safety:** Giới hạn độ dài `districtKeyword` (`2..180`), `district` (`2..180`), `university` (`1..150`), `major`/`hometown` (`150`), `bio` (`2000`), `pageSize` (`1..50`), `maxBudget > 0` (`<= 999_999_999_999`), kiểm tra `profileId` UUID.

---

## 8. Bảng Quyết định Nghiệp vụ & Kỹ thuật Đã chốt (Gate #1 Approved)

| # | Chủ đề | Quyết định đã chốt (Vòng 1 & Vòng 2) |
|---|---|---|
| 1 | Hồ sơ bản thân đang `PAUSED` | Vẫn gọi được `GET /candidates`, `GET /{profileId}`, `GET /{profileId}/compatibility` miễn đã tạo `RoommateProfile` (chưa tạo → `422 ROOMMATE_PROFILE_REQUIRED`). |
| 2 | Hiển thị `displayName` (`BR-22`) | Trả `user.fullName` đầy đủ ngay từ đầu (chỉ ẩn thông tin liên hệ). |
| 3 | Mở khóa liên lạc (`BR-22`) | Chỉ mở khóa `isPhoneUnlocked = true` + `phone` thật tại `GET /{profileId}` khi có `RoommateConnection.status = 'ACCEPTED'` hoặc cùng `RoommateGroupMember` (`leftAt IS NULL` và `group.status !== ROOMMATE_GROUP_STATUS.DISSOLVED`). `email` luôn `null`. |
| 4 | Quyền truy cập `GET /{profileId}` & `/compatibility` | Trả `404` nếu chính mình, user không `ACTIVE`, `PAUSED`, hoặc lệch lọc cứng 2 chiều — **ngoại lệ:** nếu đã `ACCEPTED` hoặc cùng nhóm active (`leftAt IS NULL` & `group.status !== ROOMMATE_GROUP_STATUS.DISSOLVED`) và target user `ACTIVE`, miễn **cả `PAUSED` lẫn lọc cứng 2 chiều**. |
| 5 | Công thức `calculateRoommateCompatibility` | `0..100` nguyên: `districtKeyword` (20) + `maxBudget` (20, clamp `>= 0`) + `smoking` (15) + `sleepSchedule` (15/10/0) + `hasPets` (10) + `cookingFrequency` (10/5/0) + `noiseLevel` (10/5/0), trả kèm 7 `factors[]`. |
| 6 | `PUT /roommate-profiles/me` | Upsert đầy đủ; tạo mới không truyền `status` mặc định `SEARCHING`; cập nhật không truyền `status` giữ nguyên `status` hiện tại; cho phép sửa toàn bộ trường (kể cả `gender`). |
| 7 | `GET /roommate-profiles/me` khi chưa có hồ sơ | Trả `404 ROOMMATE_PROFILE_NOT_FOUND`. |
| 8 | Query `?preferredGender=` trên `/candidates` | Giữ tên `preferredGender` (`MALE \| FEMALE`) lọc theo `candidate.gender`, vẫn giữ lọc cứng 2 chiều của `myProfile` (mâu thuẫn → `items: []`). |
| 9 | Query `?university=` trên `/candidates` | Bổ sung `university` (`1..150` ký tự sau trim), lọc ở Service bằng `normalizeVietnameseText(candidate.university).includes(normalizeVietnameseText(query.university))`, **loại bỏ** ứng viên có `university === null`. |
| 10 | Ứng viên đã kết nối trên `GET /candidates` | Vẫn hiện trên danh sách nếu đang `SEARCHING` và qua lọc cứng, nhưng list luôn giữ `phone: null`, `isPhoneUnlocked: false` (chỉ mở khóa `phone` tại `GET /{profileId}`). |
| 11 | Token tối thiểu khi so khớp `districtKeyword` | `splitDistrictKeywords` lọc bỏ token `< 2` ký tự (`token.length >= 2`); `districtKeyword` và query `?district=` yêu cầu `2..180` ký tự sau trim (và `districtKeyword` phải có ít nhất 1 token hợp lệ `>= 2` ký tự). |
| 12 | Ngưỡng `maxBudget` | `maxBudget > 0` (số hữu hạn, tối đa `999_999_999_999`). |
| 13 | Phân trang & sắp xếp `/candidates` | Mặc định `page = 1`, `pageSize = 10` (tối đa `50`), sắp xếp `matchScore DESC, updatedAt DESC, id ASC`. |
| 14 | Chuẩn hóa tiếng Việt | `NFD` + xóa dấu tổ hợp + `đ/Đ -> d` + lowercase + gộp khoảng trắng, áp dụng đồng nhất cho `districtKeyword`, `?district=` và `?university=`. |
