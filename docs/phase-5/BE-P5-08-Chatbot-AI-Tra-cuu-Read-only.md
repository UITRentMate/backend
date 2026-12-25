# [BE-P5-08] Chatbot Trợ lý AI Tra cứu Dữ liệu Nội bộ Read-only (`UC-33`, `AI-02`)

**Nhãn đề xuất:** `enhancement`, `backend`, `phase-5`, `P0`  
**Khối lượng ước tính:** 2 ngày công  
**Repository:** Backend (`UITRentMate/backend`)  
**Assignee:** @phangiadat  
**Người phụ trách:** Phan Gia Đạt (@phangiadat) — BE-C  
**Độ ưu tiên:** P0  
**Giai đoạn:** Phase 5 — Đợt 2–3 (D3–D6)  
**Nhánh Git:** `feat/be-p5-08-ai-assistant-chatbot` (rẽ từ `staging` sau khi merge `BE-P5-00`)  
**Module:** `src/modules/ai/` (`assistant.*`)  
**Phụ thuộc:** `BE-P5-00` (`GeminiClient`, `ai.constants.ts`), `requireActiveUser`  
**Tài liệu tham chiếu:** `BP-12`, `BR-03`, `BR-04`, `BR-20`, `Mục 8 (8.1 Ma trận Phân quyền & 8.2 Filter-Before-Context)`, `API-06 (AI-02)`, `ssd-ai-assistant-and-matching-explanations.puml` (UC-33).  
**Trạng thái:** SẴN SÀNG TẠO ISSUE.

---

## 1. Phạm vi và danh sách endpoints

| Ưu tiên | Phương thức | Endpoint | Đối tượng | Chức năng |
|---|---|---|---|---|
| P0 | POST | `/api/v1/ai/assistant/query` | Mọi người dùng đã đăng nhập & `ACTIVE` (`TENANT` / `LANDLORD` / `ADMIN`) | Hỏi đáp tự nhiên về dữ liệu nghiệp vụ trong phạm vi quyền của mình (trạng thái chỉ đọc, kèm danh sách `references[]` dẫn chiếu bản ghi gốc & chế độ fallback khi AI gián đoạn) |

---

## 2. Luồng nghiệp vụ chi tiết (`BP-12` + `Mục 8` + `UC-33`)

1. **Kiến trúc bắt buộc:** Triển khai đúng **`Routes → Controller → Service → Repository → Prisma Singleton`**.
2. **Bảo mật đầu vào & Stateless (`AI-02`):**
   - Bắt buộc JWT hợp lệ & `accountStatus === 'ACTIVE'` (`401`/`403` nếu không hợp lệ hoặc bị khóa).
   - Nhận `{ question, history? }`: validate `question` (3–500 ký tự), `history` tùy chọn tối đa 6 lượt gần nhất (`role: 'user' | 'assistant'`, `content <= 500` ký tự) — **không lưu lịch sử AI vào DB**.
3. **Bước 1 — `Filter-Before-Context` nghiêm ngặt theo Ma trận Phân quyền Mục 8.1:**
   - Tuyệt đối **không** gửi toàn bộ CSDL hay nhận ID dữ liệu từ AI tự query; Backend chủ động truy vấn bằng Prisma theo đúng `req.user.id` và `req.user.role` (giới hạn tối đa ~15 bản ghi liên quan/mới nhất để vừa context window & tiết kiệm quota Gemini, **che 100% `passwordHash`, CCCD, SĐT, email**):
     - **Nếu `role === 'TENANT'`:**
       - Chỉ lấy: Hợp đồng mình là Chủ HĐ hoặc Người ở cùng (`leftAt IS NULL`), Hóa đơn + Công nợ/Phạt thuộc các hợp đồng đó, Phiếu sửa chữa của phòng/khu mình đang thuê, Lịch hẹn xem phòng & Yêu cầu thuê của mình, Khiếu nại do mình tạo hoặc liên quan hợp đồng của mình, và danh sách phòng công khai tiêu biểu (nếu câu hỏi tìm thông tin phòng).
       - **Tuyệt đối KHÔNG nạp** `AuditLog`, hợp đồng/hóa đơn của người khác, hay dữ liệu CCCD.
     - **Nếu `role === 'LANDLORD'`:**
       - Chỉ lấy: Khu trọ & Phòng thuộc sở hữu của mình (`landlordId === userId`), Hợp đồng, Hóa đơn, Chứng từ thanh toán chờ duyệt, Gia hạn/Trả phòng/Thanh lý và Phiếu sửa chữa thuộc các khu trọ mình sở hữu.
       - **Tuyệt đối KHÔNG nạp** `AuditLog`, dữ liệu khu trọ của chủ khác, hồ sơ ở ghép của người khác, hay CCCD người thuê.
     - **Nếu `role === 'ADMIN'`:**
       - Chỉ lấy: Thống kê tổng quan vận hành nền tảng (không bao gồm doanh thu tiền phòng riêng của Chủ trọ), danh sách hồ sơ xác minh Chủ trọ đang `PENDING`, danh sách `Complaint` đang mở (`SUBMITTED | INVESTIGATING | NEED_MORE_INFO`), và **`AuditLog` CHỈ thuộc các vụ `Complaint` đang mở** (đúng dòng 327 tài liệu phân tích: *"Chỉ xem trong khiếu nại đang mở"*).
       - **Tuyệt đối KHÔNG nạp** hợp đồng/hóa đơn cá nhân hay doanh thu phòng riêng của Chủ trọ.
4. **Bước 2 — Gọi Gemini AI (`Read-only`, `Source Citation`, `No Hallucination` — Mục 8.2):**
   - System prompt ép buộc:
     1. Chỉ trả lời dựa trên JSON dữ liệu thật đính kèm trong context; nếu không có dữ liệu liên quan, bắt buộc trả đúng thông điệp *"Hệ thống không tìm thấy dữ liệu liên quan trong tài khoản của bạn"* (**No Hallucination**).
     2. Chỉ đọc (`Read-only`, `BR-03`): không thực hiện hay giả vờ đã thực hiện bất kỳ thay đổi trạng thái/thanh toán/giá nào.
     3. Bắt buộc trả JSON có cấu trúc: `{ answer: string, foundRelevantData: boolean, references: Array<{ type: string, id: string, label: string }> }`.
   - **Xác minh chéo Source Citation (Anti-Hallucination Guard tại Backend):** Lọc lại `references[]` do Gemini trả về, **chỉ giữ lại các `{ type, id }` thực sự có mặt trong context đã truy vấn cho user đó** (chặn triệt để trường hợp AI tự bịa ra mã UUID giả!).
5. **Bước 3 — Graceful Degradation (`BR-20`, `UC-33` nhánh lỗi AI):**
   - Khi Gemini trả lỗi mạng / `429` / timeout → trả response rõ ràng với `aiStatus: 'DEGRADED'`, `fallbackUsed: true`, thông báo dịch vụ AI đang tạm gián đoạn và gợi ý đường dẫn tra cứu thủ công (`/contracts`, `/invoices`, `/repair-tickets`) theo đúng role của người hỏi.

---

## 3. Công việc cần làm (Checklist)

- [ ] Hoàn thiện `docs/openapi/ai-assistant.yaml` cho `AI-02` (`/api/v1/ai/assistant/query`).
- [ ] Triển khai `assistant.*` trong `src/modules/ai/` theo chuẩn **`Routes → Controller → Service → Repository → Prisma Singleton`**.
- [ ] Viết Unit tests (kiểm tra lọc chéo `references[]` chống AI bịa UUID giả; che sạch CCCD/SĐT/email trước khi build prompt), HTTP tests (`401/403` cho user bị khóa, mock `AiClient`) và **PostgreSQL Integration tests kiểm tra cách ly dữ liệu 3 Role**:
  - `TENANT` A hỏi không bao giờ nạp được hóa đơn/hợp đồng của `TENANT` B hay `AuditLog` vào prompt context.
  - `LANDLORD` A hỏi không nạp được phòng/hóa đơn của `LANDLORD` B hay `AuditLog`.
  - `ADMIN` chỉ nạp được `AuditLog` thuộc `Complaint` đang mở (loại trừ `AuditLog` của khiếu nại đã `RESOLVED`/`REJECTED` hoặc không gắn khiếu nại mở).
- [ ] Chạy `npm run typecheck`, `npm run build`, `npm test`, `npm run db:check`, `git diff --check`.

---

## 4. Tiêu chí nghiệm thu

- [ ] Tuân thủ tuyệt đối `Filter-Before-Context` theo đúng Ma trận Phân quyền Mục 8 cho cả `TENANT`, `LANDLORD` và `ADMIN`.
- [ ] Mọi `references[]` trả về đều được đối chiếu tồn tại trong tập dữ liệu hợp pháp của user gọi API (không bịa mã).
- [ ] Không gửi bất kỳ dữ liệu nhạy cảm (`passwordHash`, CCCD, SĐT, email) sang Gemini.
- [ ] Khi Gemini lỗi/quá tải vẫn trả phản hồi gián đoạn an toàn kèm hướng dẫn tra cứu thủ công (`BR-20`).

---

## 5. Ngoài phạm vi

Lưu lịch sử chat AI lâu dài vào DB, hoặc AI tự thực hiện hành động ghi/sửa/xóa nghiệp vụ (`BR-03`).
