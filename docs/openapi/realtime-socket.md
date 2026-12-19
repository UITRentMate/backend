# Đặc tả Realtime Socket.IO — Chat & Thông báo In-App (BE-P5-05)

Tài liệu đặc tả giao thức **Socket.IO v4** cho Kênh Trò chuyện nội bộ (`API-15`, `BE-P5-04`) và Thông báo In-App (`BE-P3-07`, `BE-P5-05`) của hệ thống **RentMate Backend**.

---

## 1. Kết nối & Xác thực (Handshake Auth)

- **Endpoint:** Cùng cổng HTTP của Express server (`http://localhost:{PORT}`, path mặc định `/socket.io`).
- **CORS:** Dùng chung biến môi trường `CORS_ORIGINS` (phân tách bằng dấu phẩy) với `src/app.ts`, bật `credentials: true`.
- **Xác thực JWT bắt buộc (`io.use(...)`):**
  Client truyền JWT Access Token qua **một trong hai cách**:
  1. `auth: { token: "<jwt>" }` (khuyến nghị trên trình duyệt).
  2. Header `Authorization: Bearer <jwt>`.
- **Kiểm tra server-side:**
  1. Verify chữ ký & claims (`HS256`, `issuer: 'rentmate'`, `audience: 'rentmate-api'`) bằng `verifyAccessToken`.
  2. Truy vấn DB kiểm tra người dùng tồn tại và có `accountStatus === 'ACTIVE'`.
- **Lỗi Handshake:** Thiếu token, token sai/hết hạn, người dùng không tồn tại hoặc bị `LOCKED` → server từ chối kết nối với `Error('UNAUTHORIZED')` (`connect_error`).
- **Tự động vào room cá nhân:** Ngay khi kết nối thành công, socket tự động tham gia room `user:{userId}`.

---

## 2. Quy ước Room

| Room Pattern | Mô tả | Cách tham gia |
|---|---|---|
| `user:{userId}` | Room cá nhân nhận mọi thông báo, cập nhật danh sách hội thoại, tin nhắn và sự kiện xóa hội thoại trên mọi tab/thiết bị. | Server tự động join sau khi xác thực JWT thành công. |
| `conversation:{conversationId}` | Room theo cuộc trò chuyện để nhận `message:new`, `messages:read`, `conversation:typing`. | Client emit `conversation:join`; server kiểm tra `ConversationParticipant` trong DB trước khi cho join (`BR-04`, Anti-IDOR). |

---

## 3. Bảng sự kiện (`SOCKET_EVENTS`)

### 3.1. Client → Server

| Sự kiện | Payload | Ack Response | Quy tắc nghiệp vụ |
|---|---|---|---|
| `conversation:join` | `{ conversationId: string }` | `{ ok: true, conversationId }` hoặc `{ ok: false, error, statusCode?, message }` | Kiểm tra `conversationId` là UUID hợp lệ và `(conversationId, userId)` tồn tại trong `ConversationParticipant`. Người lạ nhận `error: 'NOT_FOUND'` (`statusCode: 404`). |
| `conversation:leave` | `{ conversationId: string }` | `{ ok: true, conversationId }` hoặc `{ ok: false, error, message }` | Rời room `conversation:{conversationId}`. |
| `conversation:typing` | `{ conversationId: string, isTyping: boolean }` | `{ ok: true, conversationId }` hoặc `{ ok: false, error, statusCode?, message }` | Chỉ phát tới các thành viên **khác** trong room khi socket đã join room (`NOT_IN_ROOM` nếu chưa join) và hội thoại có `canSend === true` (`CONVERSATION_LOCKED` nếu đã khóa). |
| `message:send` *(tùy chọn)* | `{ conversationId: string, content: string }` | `{ ok: true, conversationId, data }` hoặc `{ ok: false, error, statusCode?, message }` | Ủy quyền qua `ConversationService.sendMessage(...)` (áp dụng đủ kiểm tra `isLocked`, validate độ dài và lưu DB trước khi emit). Ảnh đính kèm luôn gửi qua REST `POST /api/v1/conversations/{conversationId}/messages` (`multipart/form-data`). |

### 3.2. Server → Client

| Sự kiện | Room nhận | Payload mẫu | Thời điểm phát |
|---|---|---|---|
| `conversation:typing` | `conversation:{id}` *(trừ người gửi)* | `{ "conversationId": "uuid", "userId": "uuid", "isTyping": true }` | Khi thành viên hợp lệ gửi `conversation:typing`. |
| `message:new` | `conversation:{id}` & `user:{participantId}` | Xem DTO `Message` ở mục 4.1 | Ngay sau khi `POST /api/v1/conversations/{id}/messages` (hoặc `message:send`) lưu DB thành công. |
| `messages:read` | `conversation:{id}` & `user:{userId}` | Xem DTO ở mục 4.2 | Ngay sau khi `PATCH /api/v1/conversations/{id}/read` cập nhật `lastReadAt`. |
| `conversation:updated` | `user:{participantId}` | Xem DTO ở mục 4.3 | Khi có tin nhắn mới, cập nhật `lastMessagePreview`, `isLocked`, `unreadCount`. |
| `conversation:deleted` | `user:{participantId}` | Xem DTO ở mục 4.4 | Ngay sau khi `DELETE /api/v1/conversations/{id}` xóa hội thoại đã khóa khỏi DB. |
| `notification:new` | `user:{recipientId}` | Xem DTO ở mục 4.5 | Best-effort khi `createNotification` / `createNotificationsBatch` tạo thông báo mới trên `PrismaClient` gốc (ngoài transaction). |

---

## 4. Cấu trúc Payload chi tiết

### 4.1. `message:new` (`MessageCreatedEvent`)

```json
{
  "conversationId": "550e8400-e29b-41d4-a716-446655440001",
  "participantIds": [
    "550e8400-e29b-41d4-a716-446655440020",
    "550e8400-e29b-41d4-a716-446655440021"
  ],
  "message": {
    "id": "550e8400-e29b-41d4-a716-446655440010",
    "conversationId": "550e8400-e29b-41d4-a716-446655440001",
    "senderId": "550e8400-e29b-41d4-a716-446655440020",
    "direction": "outgoing",
    "sender": {
      "id": "550e8400-e29b-41d4-a716-446655440020",
      "fullName": "Nguyễn Văn A",
      "avatarUrl": null
    },
    "content": "Chiều nay 15h mình qua xem phòng nhé.",
    "attachment": null,
    "createdAt": "2026-12-19T04:25:00.000Z"
  },
  "lastMessagePreview": "Chiều nay 15h mình qua xem phòng nhé.",
  "lastMessageAt": "2026-12-19T04:25:00.000Z"
}
```

### 4.2. `messages:read` (`MessagesReadEvent`)

```json
{
  "conversationId": "550e8400-e29b-41d4-a716-446655440001",
  "userId": "550e8400-e29b-41d4-a716-446655440020",
  "participantIds": [
    "550e8400-e29b-41d4-a716-446655440020",
    "550e8400-e29b-41d4-a716-446655440021"
  ],
  "lastReadAt": "2026-12-19T04:26:00.000Z",
  "unreadCount": 0
}
```

### 4.3. `conversation:updated` (`ConversationUpdatedEvent`)

```json
{
  "conversationId": "550e8400-e29b-41d4-a716-446655440001",
  "participantIds": [
    "550e8400-e29b-41d4-a716-446655440020",
    "550e8400-e29b-41d4-a716-446655440021"
  ],
  "lastMessagePreview": "Chiều nay 15h mình qua xem phòng nhé.",
  "lastMessageAt": "2026-12-19T04:25:00.000Z",
  "isLocked": false,
  "canSend": true,
  "canDelete": false,
  "updatedAt": "2026-12-19T04:25:00.000Z"
}
```

### 4.4. `conversation:deleted` (`ConversationDeletedEvent`)

```json
{
  "conversationId": "550e8400-e29b-41d4-a716-446655440001",
  "participantIds": [
    "550e8400-e29b-41d4-a716-446655440020",
    "550e8400-e29b-41d4-a716-446655440021"
  ],
  "deletedAt": "2026-12-19T04:30:00.000Z"
}
```

### 4.5. `notification:new`

Khi gọi qua `createNotification(prisma, input)` (có bản ghi đầy đủ từ DB):

```json
{
  "id": "550e8400-e29b-41d4-a716-446655440099",
  "recipientId": "550e8400-e29b-41d4-a716-446655440020",
  "title": "Bạn nhận được lời mời tham gia nhóm ở ghép",
  "eventType": "ROOMMATE_GROUP_INVITED",
  "category": "ROOMMATE",
  "payload": {
    "relatedEntityType": "ROOMMATE_GROUP",
    "relatedEntityId": "550e8400-e29b-41d4-a716-446655440050"
  },
  "isRead": false,
  "createdAt": "2026-12-19T04:27:00.000Z"
}
```

*(Khi gọi qua `createNotificationsBatch(prisma, inputs)`, payload chứa `recipientId`, `title`, `eventType`, `category`, `payload`, `isRead: false` để FE cập nhật badge ngay lập tức và đồng bộ lại qua REST nếu cần.)*

---

## 5. Mã lỗi Ack

| `error` | `statusCode` | Ý nghĩa |
|---|---|---|
| `INVALID_CONVERSATION_ID` | — | `conversationId` không đúng định dạng UUID. |
| `VALIDATION_ERROR` | `400` | Thiếu hoặc sai kiểu dữ liệu event. |
| `NOT_IN_ROOM` | `403` | Chưa `conversation:join` trước khi gửi `conversation:typing`. |
| `NOT_FOUND` | `404` | Không phải thành viên của hội thoại (Anti-IDOR). |
| `CONVERSATION_LOCKED` | `409` | Hội thoại đã bị khóa do ngữ cảnh liên quan kết thúc. |
| `NOT_IMPLEMENTED` | `501` | Handler tùy chọn `message:send` chưa được gắn. |
| `INTERNAL_SERVER_ERROR` | `500` | Lỗi không xác định khi xử lý `message:send`. |

---

## 6. Nguyên tắc an toàn & Khả năng kiểm thử

- **No-op an toàn khi `io === null`:** `emitToUser` và `emitToConversation` trả về `false` và không bao giờ ném lỗi khi Socket.IO Server chưa được khởi tạo (đảm bảo toàn bộ HTTP/unit test chạy không cần Socket server vẫn xanh 100%).
- **An toàn Transaction:** `notification.util.ts` kiểm tra client là `PrismaClient` gốc trước khi phát `notification:new`; khi gọi bằng `Prisma.TransactionClient` bên trong `$transaction`, không emit sớm trước khi transaction commit.
- **Bảo mật dữ liệu:** Tuyệt đối không gửi `passwordHash`, `password_hash`, JWT secret hay token nội bộ qua sự kiện socket hoặc log.
