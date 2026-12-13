# [BE-P5-01] Hồ sơ Ở ghép (`UC-30`), Lọc cứng 2 chiều & Chấm điểm tương thích (`UC-32`, `BR-20..22`)

**Nhãn đề xuất:** `enhancement`, `backend`, `phase-5`, `P0`  
**Khối lượng ước tính:** 1,5 ngày công  
**Repository:** Backend (`UITRentMate/backend`)  
**Assignee:** @phangiadat  
**Người phụ trách:** Phan Gia Đạt (@phangiadat) — BE-C  
**Độ ưu tiên:** P0  
**Giai đoạn:** Phase 5 — Đợt 1 (D1–D2)  
**Nhánh Git:** `feat/be-p5-01-roommate-profile-matching` (rẽ từ `staging` sau khi merge `BE-P5-00`)  
**Module:** `src/modules/roommates/`  
**Phụ thuộc:** `BE-P5-00`, `requireRole('TENANT')`  
**Tài liệu tham chiếu:** `BP-11`, `BR-20`, `BR-21`, `BR-22`, `API-14 (MATCH-01..04, MATCH-09)`, `ssd-roommate-matching.puml` (UC-30, UC-32).  
**Trạng thái:** SẴN SÀNG TẠO ISSUE.

---

## 1. Phạm vi và danh sách endpoints

| Ưu tiên | Phương thức | Endpoint | Đối tượng | Chức năng |
|---|---|---|---|---|
| P0 | PUT | `/api/v1/roommate-profiles/me` | `TENANT` `ACTIVE` | Tạo hoặc cập nhật Hồ sơ ở ghép (`UC-30`: học tập, quê quán, giới tính, ngân sách, khu vực, thói quen sinh hoạt, bio, trạng thái) |
| P0 | GET | `/api/v1/roommate-profiles/me` | `TENANT` `ACTIVE` | Xem hồ sơ ở ghép của chính mình |
| P0 | PATCH | `/api/v1/roommate-profiles/me/visibility` | `TENANT` `ACTIVE` | Bật/tắt trạng thái tìm bạn (`SEARCHING` ↔ `PAUSED`) |
| P0 | GET | `/api/v1/roommate-matches/candidates` | `TENANT` `ACTIVE` | Tìm & lọc danh sách ứng viên ở ghép phù hợp, sắp xếp theo `matchScore DESC` và hiển thị **ẩn danh** |
| P0 | GET | `/api/v1/roommate-matches/{profileId}` | `TENANT` `ACTIVE` | Xem chi tiết hồ sơ ứng viên **ẩn danh** (chỉ mở SĐT khi đã có `RoommateConnection = ACCEPTED`) |
| P0 | GET | `/api/v1/roommate-matches/{profileId}/compatibility` | `TENANT` `ACTIVE` | Xem điểm tương thích tổng (`0–100%`) kèm phân rã điểm thành phần theo từng tiêu chí |

---

## 2. Luồng nghiệp vụ chi tiết từng Use Case

### Luồng UC-30 — Quản lý Hồ sơ ở ghép (`PUT /me`, `GET /me`, `PATCH /visibility`)
1. Chỉ tài khoản có `role === 'TENANT'` và `accountStatus === 'ACTIVE'` được thao tác (`LANDLORD` hoặc `ADMIN` nhận `403 FORBIDDEN`).
2. Khi người thuê gửi `PUT /api/v1/roommate-profiles/me`: nhập `gender` (`MALE | FEMALE`), `preferredGender` (`MALE | FEMALE | ANY`), `districtKeyword`, `maxBudget > 0`, `sleepSchedule` (`EARLY | FLEXIBLE | LATE`), `smoking` (boolean), `hasPets` (boolean), `cookingFrequency`, `noiseLevel`, cùng các thông tin bổ sung (`university?`, `major?`, `hometown?`, `bio?`).
3. Nếu tạo mới lần đầu mà không truyền `status`, mặc định khởi tạo `status = 'SEARCHING'` (công khai trong mạng lưới ghép đôi).
4. Khi gọi `PATCH /visibility` chuyển `SEARCHING ↔ PAUSED`: nếu bật `SEARCHING`, kiểm tra hồ sơ đã tồn tại và đủ thông tin bắt buộc + `maxBudget > 0`; khi chuyển `PAUSED`, hồ sơ lập tức bị loại khỏi kết quả tìm kiếm `GET /candidates`.

### Luồng UC-32 — Lọc cứng 2 chiều & Chấm điểm tương thích (`GET /candidates`, `GET /{profileId}/compatibility`)
1. Người thuê gọi `GET /candidates` (bắt buộc bản thân đã có `RoommateProfile` để đối chiếu điểm tương thích; nếu chưa có hồ sơ → trả `422 ROOMMATE_PROFILE_REQUIRED`).
2. **Bước 1 — Bộ lọc cứng loại trừ tuyệt đối (`BR-20`):**
   - Loại bỏ chính mình (`userId !== currentUserId`), loại tài khoản không `ACTIVE`, loại hồ sơ đang `PAUSED`.
   - **Lọc giới tính 2 chiều (chống quấy rối):** Ứng viên B chỉ đạt khi `(A.preferredGender === 'ANY' || B.gender === A.preferredGender)` **VÀ** `(B.preferredGender === 'ANY' || A.gender === B.preferredGender)`.
   - **Lọc ngân sách (`maxBudget`):** Nếu caller truyền `maxBudget` filter trên query → lọc `B.maxBudget <= query.maxBudget`; đồng thời luôn loại cứng cặp có mức chi lệch quá **50%** so với nhau (`Math.abs(A.maxBudget - B.maxBudget) / Math.max(A.maxBudget, B.maxBudget) > 0.5`).
   - Áp dụng thêm bộ lọc tìm kiếm tùy chọn (`district`, `preferredGender`, `university`, `smoking`, `hasPets`).
3. **Bước 2 — Công thức tính điểm tương thích cố định (`0–100`, `BR-21`):**
   - `Khu vực (districtKeyword)`: **20 điểm** (trùng keyword địa bàn hoặc chứa nhau → 20; khác → 0).
   - `Ngân sách (maxBudget)`: **20 điểm** (tỉ lệ thuận theo độ chênh lệch trong biên `0..50%`, bằng nhau = 20đ).
   - `Hút thuốc (smoking)`: **15 điểm** (cùng giá trị = 15đ; lệch = 0đ).
   - `Giờ ngủ (sleepSchedule)`: **15 điểm** (giống nhau = 15đ; 1 bên `FLEXIBLE` = 10đ; `EARLY` vs `LATE` = 0đ).
   - `Thú cưng (hasPets)`: **10 điểm** (giống nhau = 10đ).
   - `Tần suất nấu ăn (cookingFrequency)`: **10 điểm** (giống = 10đ; lệch 1 mức = 5đ; lệch 2 mức = 0đ).
   - `Mức ồn ào (noiseLevel)`: **10 điểm** (giống = 10đ; lệch 1 mức = 5đ; lệch 2 mức = 0đ).
   - Xuất sẵn hàm tính điểm thuần `calculateRoommateCompatibility(profileA, profileB)` (trả `{ totalScore, factors[] }`) để `BE-P5-02` (lưu `matchScore` khi gửi kết nối) và `BE-P5-07` (AI giải thích `UC-35`) gọi lại trực tiếp, **đảm bảo 1 nguồn sự thật duy nhất**.
4. **Bước 3 — Bảo vệ riêng tư ẩn danh (`BR-22`):**
   - `GET /candidates` và `GET /{profileId}` mặc định chỉ trả `displayName` ẩn danh/tên viết tắt hoặc tên hiển thị, trường/ngành/quê quán, các tiêu chí lối sống, `compatibilityScore`, và **`phone = null`, `email = null`, `isPhoneUnlocked = false`**.
   - Chỉ khi kiểm tra trong DB tồn tại `RoommateConnection` giữa 2 bên ở trạng thái `ACCEPTED` (hoặc đang cùng thuộc 1 `RoommateGroup` `leftAt IS NULL`) mới trả `isPhoneUnlocked = true` kèm `phone` thật.

---

## 3. Công việc cần làm (Checklist)

- [ ] Tạo đặc tả OpenAPI 3.1 `docs/openapi/roommate-matching.yaml` (phần Profile & Compatibility).
- [ ] Triển khai `src/modules/roommates/` theo chuẩn **`Routes → Controller → Service → Repository → Prisma Singleton`** (`profile` + `matching`).
- [ ] Đăng ký `roommateRouter` trong `src/app.ts`.
- [ ] Viết Unit tests cho `calculateRoommateCompatibility` (trùng 100%, lệch 50% ngân sách, lọc cứng giới tính 2 chiều), HTTP tests (`403` với Landlord/Admin) và PostgreSQL Integration tests (kiểm tra ẩn SĐT khi chưa `ACCEPTED` và mở SĐT khi `ACCEPTED`, bỏ qua hồ sơ `PAUSED` hoặc user `LOCKED`).
- [ ] Chạy `npm run typecheck`, `npm run build`, `npm test`, `npm run db:check`, `git diff --check`.

---

## 4. Tiêu chí nghiệm thu

- [ ] Chỉ `TENANT` `ACTIVE` tạo/cập nhật/tìm kiếm ở ghép được.
- [ ] Bộ lọc giới tính 2 chiều và trần lệch ngân sách `<= 50%` hoạt động chính xác (`BR-20`).
- [ ] SĐT & email cá nhân bị che 100% ở danh sách và chi tiết ứng viên trước khi kết nối `ACCEPTED` (`BR-22`).
- [ ] Hàm `calculateRoommateCompatibility` trả đủ điểm tổng & điểm từng yếu tố (`factors[]`) cho `BE-P5-02` & `BE-P5-07` dùng lại.

---

## 5. Ngoài phạm vi

Gửi/chấp nhận lời mời kết nối 1-1 (`BE-P5-02`), quản lý nhóm ở ghép (`BE-P5-03`), giải thích điểm bằng AI (`BE-P5-07`).
