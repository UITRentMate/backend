# [BE-P5-06] Tìm phòng bằng ngôn ngữ tự nhiên AI NLP (`UC-34`, `AI-01`)

**Nhãn đề xuất:** `enhancement`, `backend`, `phase-5`, `P0`  
**Khối lượng ước tính:** 1,5 ngày công  
**Repository:** Backend (`UITRentMate/backend`)  
**Assignee:** @nguyenhuybinh370  
**Người phụ trách:** Nguyễn Huy Bình (@nguyenhuybinh370) — BE-A  
**Độ ưu tiên:** P0  
**Giai đoạn:** Phase 5 — Đợt 1 (D1–D2)  
**Nhánh Git:** `feat/be-p5-06-ai-room-search` (rẽ từ `staging` sau khi merge `BE-P5-00`)  
**Module:** `src/modules/ai/` (`room-search.*`)  
**Phụ thuộc:** `BE-P5-00` (`GeminiClient`, `ai.constants.ts`), `src/modules/rooms/room.repository.ts` (`PUBLIC_ROOM_VISIBILITY_WHERE`)  
**Tài liệu tham chiếu:** `BP-04`, `BR-03`, `BR-05`, `BR-20`, `API-06 (AI-01)`, `ssd-ai-assistant-and-matching-explanations.puml` (UC-34).  
**Trạng thái:** SẴN SÀNG TẠO ISSUE.

---

## 1. Phạm vi và danh sách endpoints

| Ưu tiên | Phương thức | Endpoint | Đối tượng | Chức năng |
|---|---|---|---|---|
| P0 | POST | `/api/v1/ai/room-search` | Khách / Người dùng đã đăng nhập (`optionalAuth` hoặc public) | Phân tích câu mô tả tự nhiên bằng Gemini AI → trích xuất bộ tiêu chí JSON → truy vấn DB thật qua `PUBLIC_ROOM_VISIBILITY_WHERE`; gợi ý phòng tương đồng hoặc tự fallback sang bộ lọc từ khóa khi AI lỗi (`BR-20`) |

---

## 2. Luồng nghiệp vụ chi tiết (`BP-04` + `UC-34` + `BR-20`)

1. **Kiến trúc bắt buộc:** Triển khai đúng **`Routes → Controller → Service → Repository → Prisma Singleton`** (dùng `GeminiClient` từ `BE-P5-00` và truy vấn phòng qua `RoomRepository`).
2. **Luồng chính (`POST /api/v1/ai/room-search`):**
   - Validate `query` (3–300 ký tự), tùy chọn `page`, `pageSize` (mặc định 10, tối đa 30).
   - **Bước 1 — Bóc tách thực thể bằng Gemini (`AiClient.generateJson`):**
     - Lấy danh sách tên tiện ích hợp lệ hiện có trong DB (`Amenity` bảng `amenities`) đưa vào prompt để Gemini map sát chuẩn tên tiện ích của hệ thống.
     - Yêu cầu Gemini trả đúng cấu trúc JSON:
       `{ minPrice?: number, maxPrice?: number, minArea?: number, capacity?: number, locationKeyword?: string, amenities?: string[], petFriendlyHint?: boolean }`.
     - Sanitize nghiêm ngặt output JSON từ AI (loại bỏ giá âm/sai kiểu, cắt chuỗi hợp lệ, kiểm tra với Zod schema trước khi truy vấn DB — `BR-03`: AI chỉ đưa tiêu chí, **không sinh SQL**).
   - **Bước 2 — Truy vấn dữ liệu thật trên `PUBLIC_ROOM_VISIBILITY_WHERE` (`BR-05`):**
     - Lọc phòng thỏa đủ **6 điều kiện công khai** (`VACANT`, `VISIBLE`, `!isArchived`, `!adminLocked`, `Property ACTIVE`, `Landlord ACTIVE`).
     - Nếu có **phòng khớp toàn bộ tiêu chí trích xuất** → trả `matchType: 'EXACT'`, `rooms[]` kèm `matchExplanation` ngắn gọn (ví dụ *"Trong tầm giá dưới 3,5 triệu tại Thủ Đức, có máy lạnh"*).
   - **Bước 3 — Gợi ý phòng tương đồng gần đúng (`UC-34` nhánh phụ):**
     - Nếu khớp toàn bộ trả về 0 phòng → tự động nới lỏng tiêu chí phụ (nới `maxPrice` +20%, hoặc giữ khu vực + giá bỏ bớt tiện ích không bắt buộc), truy vấn lại tối đa 6 phòng tương đồng gần nhất → trả `matchType: 'SIMILAR'`, kèm `suggestedAdjustments` gợi ý người dùng nới tiêu chí nào.
3. **Luồng bảo vệ Graceful Degradation (`BR-20`):**
   - Nếu Gemini API trả lỗi (`AiServiceUnavailableError`: thiếu key, `429`, `5xx`, timeout > 8s, hoặc JSON lỗi):
     - **Không ném 500 làm gián đoạn tìm phòng!**
     - Chạy **bộ phân tích dự phòng deterministic (Regex/Keyword)** đơn giản bằng JS (bắt số tiền kiểu `"dưới 3tr5"`, `"3.5 triệu"`, từ khóa tiện ích có trong DB, từ khóa khu vực) để vẫn truy vấn phòng thật cho người dùng, trả về `fallbackUsed: true`, `aiStatus: 'DEGRADED'`, và thông điệp hướng dẫn dùng bộ lọc truyền thống (`UC-34`).

---

## 3. Công việc cần làm (Checklist)

- [ ] Tạo đặc tả OpenAPI 3.1 `docs/openapi/ai-assistant.yaml` (phần `AI-01`).
- [ ] Triển khai `room-search.*` trong `src/modules/ai/` theo chuẩn **`Routes → Controller → Service → Repository → Prisma Singleton`**.
- [ ] Gắn vào `aiRouter` trong `src/app.ts` (dùng chung router `/api/v1/ai` cho `BE-P5-06`, `07`, `08`).
- [ ] Viết Unit tests (sanitize JSON từ Gemini, regex fallback trích `"dưới 3tr5"`, `"2-4 triệu"`, `"máy lạnh"`), HTTP tests (mock `AiClient`) và PostgreSQL Integration tests (xác minh phòng khóa `adminLocked` / `RENTED` / `HIDDEN` **không bao giờ** lọt ra từ AI search; kiểm tra nhánh `EXACT` vs `SIMILAR` vs `fallbackUsed: true` khi Gemini timeout).
- [ ] Chạy `npm run typecheck`, `npm run build`, `npm test`, `npm run db:check`, `git diff --check`.

---

## 4. Tiêu chí nghiệm thu

- [ ] Câu mô tả tiếng Việt tự nhiên được chuyển thành `parsedCriteria` chính xác và chỉ trả các phòng thỏa mãn 6 điều kiện `PUBLIC_ROOM_VISIBILITY_WHERE`.
- [ ] Khi không có phòng khớp 100%, hệ thống gợi ý được phòng `SIMILAR` kèm giải thích nới tiêu chí.
- [ ] Khi tắt/lỗi Gemini API, endpoint không trả `500` mà fallback về tìm kiếm từ khóa + đánh dấu `fallbackUsed: true` (`BR-20`).

---

## 5. Ngoài phạm vi

Chatbot hỏi đáp hợp đồng/hóa đơn (`BE-P5-08`), AI giải thích ghép đôi ở ghép (`BE-P5-07`).
