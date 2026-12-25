# [BE-P5-07] AI Giải thích Kết quả Ghép đôi Ở ghép (`UC-35`, `MATCH-10`)

**Nhãn đề xuất:** `enhancement`, `backend`, `phase-5`, `P1`  
**Khối lượng ước tính:** 1,5 ngày công  
**Repository:** Backend (`UITRentMate/backend`)  
**Assignee:** @nguyenhuybinh370  
**Người phụ trách:** Nguyễn Huy Bình (@nguyenhuybinh370) — BE-A  
**Độ ưu tiên:** P1  
**Giai đoạn:** Phase 5 — Đợt 3 (D5–D6)  
**Nhánh Git:** `feat/be-p5-07-ai-match-explanation` (rẽ từ `staging` sau khi merge `BE-P5-00`, `BE-P5-01`)  
**Module:** `src/modules/ai/` (`match-explanation.*`)  
**Phụ thuộc:** `BE-P5-00` (`GeminiClient`), `BE-P5-01` (`calculateRoommateCompatibility` & quyền xem hồ sơ)  
**Tài liệu tham chiếu:** `BP-11`, `BR-03`, `BR-20`, `BR-21`, `BR-22`, `API-14 (MATCH-10)`, `ssd-ai-assistant-and-matching-explanations.puml` (UC-35).  
**Trạng thái:** SẴN SÀNG TẠO ISSUE.

---

## 1. Phạm vi và danh sách endpoints

| Ưu tiên | Phương thức | Endpoint | Đối tượng | Chức năng |
|---|---|---|---|---|
| P1 | POST | `/api/v1/ai/roommate-match-explanation` | `TENANT` `ACTIVE` (đã có `RoommateProfile`) | Diễn giải chi tiết điểm hòa hợp và điểm cần lưu ý giữa hồ sơ của mình và `candidateProfileId` bằng Gemini AI; tự fallback bảng điểm đối chiếu thô nếu AI lỗi/timeout |

---

## 2. Luồng nghiệp vụ chi tiết (`BP-11` + `UC-35` + `BR-03` + `BR-21`)

1. **Kiến trúc bắt buộc:** Triển khai đúng **`Routes → Controller → Service → Repository → Prisma Singleton`**.
2. **Kiểm tra điều kiện & Tính điểm từ hệ thống (`BR-21` — AI không tự chấm điểm):**
   - Người gọi phải là `TENANT` `ACTIVE` đã có `RoommateProfile` (`422 ROOMMATE_PROFILE_REQUIRED` nếu chưa lập hồ sơ).
   - Truy vấn hồ sơ ứng viên `candidateProfileId`: phải tồn tại, thuộc user `TENANT` `ACTIVE`, không phải chính mình, và không `PAUSED` (hoặc đã từng kết nối/cùng nhóm); ngoài phạm vi hoặc không tồn tại → trả `404 NOT_FOUND` (Anti-IDOR).
   - Kiểm tra tương thích giới tính 2 chiều (`BR-20`) — nếu cặp hồ sơ bị loại bởi bộ lọc cứng giới tính → từ chối `404` / `422` để không lộ thông tin ứng viên không hợp lệ.
   - Gọi hàm thuần **`calculateRoommateCompatibility(myProfile, candidateProfile)`** từ `BE-P5-01` để lấy `totalScore` (`0–100`) và `factors[]` (điểm từng tiêu chí: khu vực, ngân sách, hút thuốc, giờ ngủ, thú cưng, nấu ăn, độ ồn).
3. **Sinh đoạn diễn giải bằng Gemini AI (`AiClient.generateJson`):**
   - **Bảo mật danh tính (`BR-22`):** Chỉ gửi các tiêu chí lối sống, khu vực, ngân sách, trường/ngành, và bảng điểm thành phần lên Gemini; **tuyệt đối không gửi `userId`, `phone`, `email`, `fullName` thật**.
   - Yêu cầu Gemini trả về JSON gọn:
     `{ summary: string, highlights: string[], considerations: string[] }` (1 đoạn tóm tắt tự nhiên tiếng Việt + các điểm hòa hợp + điểm cần lưu ý trao đổi trước khi ở chung).
   - Số `score` trả về cho Client **luôn lấy từ `totalScore` của Backend (`BR-03`, `BR-21`)**, tuyệt đối không dùng số do AI tự ước lượng.
4. **Luồng bảo vệ Graceful Degradation (`UC-35` nhánh timeout/lỗi):**
   - Nếu Gemini gặp lỗi mạng, `429` hoặc timeout:
     - **Vẫn trả `200 OK`** với `score = totalScore`, `factors[]` bảng đối chiếu từng tiêu chí đầy đủ, kèm tóm tắt tạo tự động từ các tiêu chí khớp/chưa khớp (template deterministic) và cờ `fallbackUsed: true`, `aiStatus: 'DEGRADED'`.

---

## 3. Công việc cần làm (Checklist)

- [ ] Bổ sung endpoint `MATCH-10` vào `docs/openapi/ai-assistant.yaml`.
- [ ] Triển khai `match-explanation.*` trong `src/modules/ai/` theo chuẩn **`Routes → Controller → Service → Repository → Prisma Singleton`**.
- [ ] Viết Unit tests, HTTP tests (mock `AiClient`) và PostgreSQL Integration tests:
  - Chặn `404` khi gọi cho ứng viên khác giới tính lọc cứng hoặc hồ sơ `PAUSED`.
  - Xác minh `score` trả về luôn khớp 100% `calculateRoommateCompatibility`, prompt gửi đi không chứa SĐT/email, và fallback vẫn trả bảng đối chiếu khi Gemini throw error.
- [ ] Chạy `npm run typecheck`, `npm run build`, `npm test`, `npm run db:check`, `git diff --check`.

---

## 4. Tiêu chí nghiệm thu

- [ ] `score` luôn do hệ thống tính theo công thức cố định; AI chỉ đóng vai trò diễn giải thành chữ (`BR-03`, `BR-21`).
- [ ] Không bao giờ gửi SĐT/email người dùng sang Gemini (`BR-22`).
- [ ] Khi Gemini lỗi/timeout, API vẫn trả về được điểm và bảng đối chiếu chi tiết (`fallbackUsed: true`).

---

## 5. Ngoài phạm vi

Chấm điểm & liệt kê danh sách ứng viên (`BE-P5-01`), Chatbot tra cứu hợp đồng/hóa đơn (`BE-P5-08`).
