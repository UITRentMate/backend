# [BE-P5-04] Kênh Trò chuyện nội bộ — REST API, Đính kèm Ảnh, Khóa & Xóa Hội thoại (`API-15`)

**Nhãn đề xuất:** `enhancement`, `backend`, `phase-5`, `P0`  
**Khối lượng ước tính:** 2 ngày công  
**Repository:** Backend (`UITRentMate/backend`)  
**Assignee:** @jack1e2401  
**Người phụ trách:** Nguyễn Gia Bảo (@jack1e2401) — BE-B  
**Độ ưu tiên:** P0  
**Giai đoạn:** Phase 5 — Đợt 1 (D1–D2)  
**Nhánh Git:** `feat/be-p5-04-conversations-rest-api` (rẽ từ `staging` sau khi merge `BE-P5-00`)  
**Module:** `src/modules/conversations/`  
**Phụ thuộc:** `BE-P5-00` (`Conversation`, `ConversationParticipant`, `Message`, `chat.constants.ts`), `cloudinary.util.ts`  
**Tài liệu tham chiếu:** `API-15 (CHAT-01..04 & Business Rules)`, `BR-04`, `BR-22`, `UC-11`, FE `#94`, `#97` (`messagesApi.ts`, `message.types.ts`).  
**Trạng thái:** SẴN SÀNG TẠO ISSUE.

---

## 1. Phạm vi và danh sách endpoints

| Ưu tiên | Phương thức | Endpoint | Đối tượng | Chức năng |
|---|---|---|---|---|
| P0 | GET | `/api/v1/conversations` | Người dùng `ACTIVE` | Danh sách hội thoại của tôi (lọc `category = ROOM_TOUR \| ROOM_RENTAL \| ROOMMATE`, tìm kiếm `search`, trả `unreadCount`, `totalUnreadCount`, `categoryCounts`, `lastMessagePreview`, `isLocked`, `canSend`, `canDelete`, phân trang) |
| P0 | POST | `/api/v1/conversations` | Người dùng `ACTIVE` | Tạo hoặc lấy hội thoại có sẵn theo ngữ cảnh hợp lệ (`relatedType`, `relatedId`), bảo đảm 1 ngữ cảnh chỉ có đúng 1 hội thoại (`CHAT-02`) |
| P0 | GET | `/api/v1/conversations/{conversationId}` | Thành viên hội thoại | Chi tiết hội thoại kèm metadata phòng/hợp đồng/trạng thái `isLocked`, `canSend`, `canDelete` và lịch sử tin nhắn (cursor/page) |
| P0 | GET | `/api/v1/conversations/{conversationId}/messages` | Thành viên hội thoại | Phân trang lịch sử tin nhắn (`before?`, `limit`), có trường `direction` (`incoming \| outgoing` theo user gọi) & `attachment?` |
| P0 | POST | `/api/v1/conversations/{conversationId}/messages` | Thành viên hội thoại (khi `canSend === true`) | Gửi tin nhắn văn bản hoặc kèm 1 ảnh (`multipart/form-data`, `file?` JPEG/PNG/WEBP ≤ 5MB upload Cloudinary); chặn `409 CONVERSATION_LOCKED` nếu ngữ cảnh đã đóng |
| P0 | PATCH | `/api/v1/conversations/{conversationId}/read` | Thành viên hội thoại | Cập nhật `lastReadAt = now()`, reset `unreadCount = 0` cho user hiện tại |
| P0 | DELETE | `/api/v1/conversations/{conversationId}` | Thành viên hội thoại (chỉ khi `isLocked === true`) | **Xóa 1 chiều theo user hoặc xóa vĩnh viễn khỏi DB** (đánh dấu `deletedAt = now()` trên `ConversationParticipant`; khi toàn bộ participant đều đã xóa → xóa sạch `Conversation` + `Message` khỏi DB và dọn ảnh Cloudinary best-effort; chặn `409` nếu hội thoại vẫn đang mở) |

---

## 2. Luồng nghiệp vụ chi tiết (`API-15 CHAT-01..04` + Khóa & Xóa hội thoại)

1. **Kiến trúc bắt buộc:** Triển khai đúng **`Routes → Controller → Service → Repository → Prisma Singleton`**.
2. **Quy tắc mở & xác thực ngữ cảnh chống Spam (`POST /api/v1/conversations` — `UC-11`, `BR-22`):**
   - Người dùng **không được truyền `participantIds` tùy ý** để chat với người lạ; Backend tự suy ra đúng danh sách người tham gia từ `(relatedType, relatedId)`:
     - `'VIEWING_APPOINTMENT'`: chỉ mở được khi lịch hẹn ở trạng thái `'CONFIRMED'` hoặc `'COMPLETED'` (`UC-11` — chưa xác nhận hoặc đã bị hủy/từ chối trả `422`). `category = 'ROOM_TOUR'`. Bên tham gia: `appointment.tenantId` & `room.property.landlordId`.
     - `'RENTAL_REQUEST'`: khi yêu cầu thuê ở `'PENDING'` hoặc `'APPROVED'`. `category = 'ROOM_RENTAL'`. Bên tham gia: `request.tenantId` & `room.property.landlordId`.
     - `'CONTRACT'`: khi hợp đồng ở `'DRAFT' | 'PENDING_TENANT_CONFIRMATION' | 'AWAITING_DEPOSIT' | 'DEPOSIT_CONFIRMED' | 'ACTIVE' | 'LIQUIDATING'`. `category = 'ROOM_RENTAL'`. Bên tham gia: `contract.tenantId` & `room.property.landlordId`.
     - `'REPAIR_TICKET'`: khi sự cố chưa `CLOSED` (hoặc mới tạo). `category = 'ROOM_RENTAL'`. Bên tham gia: `ticket.createdById` (cùng Chủ HĐ phòng nếu khác) & `property.landlordId`.
     - `'ROOMMATE_CONNECTION'`: khi kết nối 1-1 đã ở trạng thái **`'ACCEPTED'`** (`BR-22`). `category = 'ROOMMATE'`. Bên tham gia: 2 `userId` của 2 hồ sơ.
     - `'ROOMMATE_GROUP'`: khi nhóm chưa `'DISSOLVED'`. `category = 'ROOMMATE'`. Bên tham gia: toàn bộ thành viên `leftAt IS NULL` của nhóm.
   - Nếu caller không nằm trong danh sách người tham gia hợp lệ của ngữ cảnh đó → trả `404 NOT_FOUND` (Anti-IDOR).
   - Nếu hội thoại cho `(relatedType, relatedId)` đã tồn tại → trả về hội thoại cũ (`200 OK`, không tạo trùng nhờ `uq_conversations_related_context`). Nếu chưa có → tạo mới (`201 Created`).
3. **Tính trạng thái Khóa chỉ đọc (`isLocked`, `canSend`, `canDelete`):**
   - Tự động đối chiếu trạng thái hiện tại của thực thể nguồn (`relatedType, relatedId`):
     - `VIEWING_APPOINTMENT` đã `'REJECTED'` hoặc `'CANCELLED'` → **`isLocked = true`**
     - `RENTAL_REQUEST` đã `'REJECTED'` hoặc `'CANCELLED'` → **`isLocked = true`**
     - `CONTRACT` đã `'TERMINATED'`, `'CANCELLED'`, hoặc `'EXPIRED'` (không có thanh lý mở) → **`isLocked = true`**
     - `REPAIR_TICKET` đã `'CLOSED'` → **`isLocked = true`**
     - `ROOMMATE_CONNECTION` đã `'REJECTED'` hoặc `'CANCELLED'` → **`isLocked = true`**
     - `ROOMMATE_GROUP` đã `'DISSOLVED'` (hoặc bản ghi gốc không còn tồn tại) → **`isLocked = true`**
   - Khi **`isLocked === true`**:
     - `canSend = false`: mọi request `POST /messages` đều bị từ chối với **`409 CONVERSATION_LOCKED`** (*"Cuộc trò chuyện đã bị khóa vì ngữ cảnh liên quan đã kết thúc"*).
     - `canDelete = true`: cho phép người tham gia bấm nút Xóa gọi `DELETE /api/v1/conversations/{conversationId}`:
       1. Đánh dấu `participant.deletedAt = now()` cho người gọi (`GET /conversations` lọc `deletedAt IS NULL`, chỉ tính `unreadCount` trên các hội thoại chưa xóa) để không làm mất lịch sử chỉ đọc của bên kia khi họ vẫn cần đối chiếu.
       2. Nếu **tất cả** thành viên của hội thoại đều đã có `deletedAt IS NOT NULL` (hoặc không còn participant nào active) → xóa cứng bản ghi `Conversation` (cascade `ConversationParticipant` & `Message`) khỏi PostgreSQL và dọn ảnh đính kèm trên Cloudinary best-effort!
   - Khi **`isLocked === false`** (ngữ cảnh đang hoạt động):
     - `canSend = true`, `canDelete = false` — gọi `DELETE` khi chưa khóa trả `409 CONVERSATION_STILL_ACTIVE`.
4. **Gửi tin nhắn, Đính kèm ảnh & `unreadCount`:**
   - `POST /messages` chấp nhận `application/json` (chỉ text) hoặc `multipart/form-data` (`content`/`text` + 1 ảnh `file?` JPEG/PNG/WEBP ≤ 5MB upload folder `rentmate/conversations/{conversationId}/...`). Yêu cầu phải có ít nhất `text` (không rỗng, ≤ 2000 ký tự) hoặc `file`.
   - Trong cùng `$transaction`: chèn `Message`, cập nhật `Conversation.lastMessagePreview` (cắt gọn ≤ 120 ký tự hoặc `"[Hình ảnh]"` nếu chỉ gửi ảnh) & `lastMessageAt = now()`, cập nhật `lastReadAt = now()` cho chính người gửi để người gửi không tự tính tin chưa đọc.
   - `unreadCount` của user `U` trong hội thoại `C`: đếm số `Message` có `senderId !== U` và `(participant.lastReadAt IS NULL OR createdAt > participant.lastReadAt)`.
   - Tách sẵn hook/event emitter nội bộ (callback nhẹ) để `BE-P5-05` (Socket.IO) phát realtime ngay khi tạo tin mới, đánh dấu đọc hoặc xóa hội thoại.

---

## 3. Công việc cần làm (Checklist)

- [ ] Tạo đặc tả OpenAPI 3.1 `docs/openapi/conversations.yaml` cho toàn bộ 7 endpoints.
- [ ] Triển khai `src/modules/conversations/` theo **`Routes → Controller → Service → Repository → Prisma Singleton`**.
- [ ] Tái sử dụng Multer `memoryStorage` + Magic Bytes + `cloudinary.util.ts` (kèm rollback nếu lỗi DB và dọn ảnh best-effort khi `DELETE /conversations/{id}`).
- [ ] Đăng ký `conversationRouter` trong `src/app.ts`.
- [ ] Viết Unit tests, HTTP tests và **PostgreSQL Integration tests**:
  - Chặn mở chat với `ViewingAppointment` còn `PENDING` / `REJECTED` (`422`); mở thành công khi `CONFIRMED` và gọi lại lần 2 không trùng (`uq_conversations_related_context`).
  - Anti-IDOR `404` khi người thứ 3 xem/gửi/xóa hội thoại.
  - Ngữ cảnh chuyển sang `CANCELLED` / `TERMINATED`: `isLocked = true`, `POST /messages` bị chặn `409 CONVERSATION_LOCKED`, `DELETE /conversations/{id}` xóa sạch khỏi DB; hội thoại còn sống bấm `DELETE` bị chặn `409`.
  - Đếm `unreadCount`, `PATCH /read`, và gửi tin kèm ảnh Cloudinary.
- [ ] Chạy `npm run typecheck`, `npm run build`, `npm test`, `npm run db:check`, `git diff --check`.

---

## 4. Tiêu chí nghiệm thu

- [ ] Không ai có thể tạo hội thoại spam với người lạ; mọi hội thoại gắn đúng 1 ngữ cảnh hợp lệ (`API-15`).
- [ ] Khi ngữ cảnh kết thúc (`CANCELLED`, `REJECTED`, `TERMINATED`, `DISSOLVED`): tự khóa không cho gửi tin mới và cho phép xóa đoạn chat cũ khỏi PostgreSQL.
- [ ] Đếm chính xác `unreadCount`, `totalUnreadCount` và `categoryCounts` khớp nhu cầu Frontend (`#94`, `#97`).

---

## 5. Ngoài phạm vi

Kết nối WebSocket / Socket.IO đẩy realtime xuống browser (thuộc `BE-P5-05`).
