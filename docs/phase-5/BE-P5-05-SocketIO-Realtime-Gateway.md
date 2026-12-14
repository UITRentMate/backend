# [BE-P5-05] Socket.IO Realtime Gateway cho Chat & Thông báo In-App

**Nhãn đề xuất:** `enhancement`, `backend`, `phase-5`, `P0`  
**Khối lượng ước tính:** 1,5 ngày công  
**Repository:** Backend (`UITRentMate/backend`)  
**Assignee:** @jack1e2401  
**Người phụ trách:** Nguyễn Gia Bảo (@jack1e2401) — BE-B  
**Độ ưu tiên:** P0  
**Giai đoạn:** Phase 5 — Đợt 2 (D3–D4)  
**Nhánh Git:** `feat/be-p5-05-realtime-socketio-gateway` (rẽ từ `staging` sau khi merge `BE-P5-00` và `BE-P5-04`)  
**Module:** `src/infrastructure/socket/`, cập nhật `src/server.ts`, `src/modules/conversations/`, `src/common/utils/notification.util.ts`  
**Phụ thuộc:** `BE-P5-00` (`socket.io` package, `chat.constants.ts`), `BE-P5-04` (`ConversationService`)  
**Tài liệu tham chiếu:** `API-15`, FE `#94`, `#97`, `#98` (Thông báo).  
**Trạng thái:** SẴN SÀNG TẠO ISSUE.

---

## 1. Phạm vi kỹ thuật & Sự kiện Socket.IO

| Kênh / Sự kiện | Hướng | Đối tượng nhận | Chức năng |
|---|---|---|---|
| Kết nối & Xác thực JWT Handshake | Client → Server | User `ACTIVE` | Xác thực `handshake.auth.token` hoặc header `Authorization: Bearer ...` bằng `verifyAccessToken`; kiểm tra user `ACTIVE` từ DB rồi cho socket tự động join room cá nhân `user:{userId}` |
| `conversation:join` / `conversation:leave` | Client → Server | Thành viên hội thoại | Kiểm tra trong DB user có phải thành viên của `conversationId` không; hợp lệ mới cho `socket.join('conversation:' + conversationId)` (từ chối nếu người lạ!) |
| `conversation:typing` | Client ↔ Room | Thành viên khác trong room | Gửi trạng thái đang nhập (`{ conversationId, isTyping }`) chỉ trong phạm vi room đã join & khi `canSend === true` |
| `message:new` | Server → Client | Room `conversation:{id}` & các `user:{participantId}` | Phát tức thì ngay sau khi `POST /api/v1/conversations/{id}/messages` lưu DB thành công |
| `messages:read` | Server → Client | Room `conversation:{id}` & `user:{userId}` | Phát ngay khi `PATCH /read` chạy xong để cập nhật badge "Đã xem" / `unreadCount` đồng bộ giữa các tab |
| `conversation:updated` & `conversation:deleted` | Server → Client | `user:{participantId}` | Cập nhật danh sách hội thoại (`lastMessagePreview`, `isLocked`, `unreadCount`) hoặc gỡ hội thoại vừa bị `DELETE` khỏi UI |
| `notification:new` | Server → Client | `user:{recipientId}` | Đẩy realtime ngay khi `createNotification` / `createNotificationsBatch` tạo thông báo In-App mới |

---

## 2. Luồng nghiệp vụ & Kiến trúc an toàn

1. **Gắn vào `http.Server` tại `src/server.ts` mà không làm hỏng bộ test HTTP:**
   - Tạo `src/infrastructure/socket/socket.server.ts` quản lý singleton `io: Server | null`:
     - `initSocketServer(httpServer)`: khởi tạo Socket.IO Server dùng chung `CORS_ORIGINS` giống `src/app.ts` (`credentials: true`), chạy an toàn khi khởi động thật ở `src/server.ts` và có hàm `closeSocketServer()` khi graceful shutdown.
     - `emitToUser(userId, event, payload)` và `emitToConversation(conversationId, event, payload)`: **No-op an toàn nếu `io === null`** (nên toàn bộ HTTP test gọi `app` không bật socket server vẫn chạy xanh mượt mà không báo lỗi!).
2. **Bảo mật Handshake & Chống nghe lén Room (`BR-04`):**
   - Middleware `io.use(...)`: bắt buộc đọc JWT Access Token, verify chữ ký & kiểm tra user tồn tại với `accountStatus === 'ACTIVE'` trong DB; sai/hết hạn/tài khoản `LOCKED` → `next(new Error('UNAUTHORIZED'))`.
   - Khi client emit `conversation:join`: bắt buộc query `ConversationParticipant` xác minh `(conversationId, socket.data.userId)` tồn tại. Tuyệt đối **không** cho join mù theo ID để chống nghe lén tin nhắn phòng khác.
   - Nếu gửi tin nhắn trực tiếp qua socket (`message:send` tùy chọn ngoài REST): vẫn bắt buộc đi qua đúng **`ConversationService.sendMessage(...)`** để áp dụng đủ kiểm tra `isLocked` (`CONVERSATION_LOCKED`), validate nội dung và lưu DB trước khi emit (ảnh đính kèm vẫn đi qua `POST /messages` multipart để kiểm tra Magic Bytes + Cloudinary).
3. **Đồng bộ Realtime với `Notification` In-App (`notification.util.ts`):**
   - Trong `createNotification` / `createNotificationsBatch` (hoặc wrapper sau khi ghi DB), phát nhẹ sự kiện `notification:new` tới room `user:{recipientId}` để chuông thông báo trên Header FE nhảy số tức thì không cần F5!
   - Lưu ý quan trọng: nếu đang trong Prisma `$transaction`, đảm bảo chỉ emit **sau khi transaction hoàn tất** (hoặc best-effort không bao giờ làm rollback/lỗi transaction DB nếu socket có trục trặc!).

---

## 3. Công việc cần làm (Checklist)

- [ ] Viết tài liệu đặc tả sự kiện Socket.IO (AsyncAPI/Markdown) tại `docs/openapi/realtime-socket.md` khớp DTO của `BE-P5-04` và `Notification`.
- [ ] Triển khai `src/infrastructure/socket/socket.server.ts` và đấu nối tại `src/server.ts`.
- [ ] Nối `emitToUser` / `emitToConversation` từ `ConversationService` (`BE-P5-04`) và `notification.util.ts` (đảm bảo an toàn khi `io === null` và sau transaction).
- [ ] Viết tests kiểm chứng dùng `socket.io-client` trong dev/test (hoặc `http.Server` thật):
  - Từ chối handshake khi thiếu token / token sai / user bị `LOCKED`.
  - Thành viên join được `conversation:{id}` và nhận `message:new` realtime khi có tin nhắn mới qua REST `POST /messages`; người ngoài bị từ chối join room.
  - Nhận `conversation:deleted` khi hội thoại khóa bị xóa qua `DELETE /conversations/{id}`.
  - Khi `io === null` (test unit/HTTP thông thường), toàn bộ API vẫn chạy bình thường 0 lỗi.
- [ ] Chạy `npm run typecheck`, `npm run build`, `npm test`, `npm run db:check`, `git diff --check`.

---

## 4. Tiêu chí nghiệm thu

- [ ] Kết nối Socket.IO bắt buộc JWT hợp lệ và user `ACTIVE`.
- [ ] Người ngoài không thể join room hội thoại của người khác.
- [ ] Gửi tin qua REST `POST /messages`, đánh dấu đọc `PATCH /read`, xóa hội thoại `DELETE`, hoặc tạo `Notification` mới đều đẩy sự kiện realtime chính xác về đúng client đang online.
- [ ] Bộ test cũ & HTTP tests chạy không cần Socket server vẫn xanh 100%.

---

## 5. Ngoài phạm vi

Chat với Trợ lý AI Chatbot (`UC-33` dùng REST request/response ở `BE-P5-08`, không cần socket room).
