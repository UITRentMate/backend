# RentMate — KẾ HOẠCH & ĐẶC TẢ NGHIỆP VỤ BACKEND PHASE 5 (v1.0 — Đợt Hoàn Thiện Cuối)

**Phạm vi:** Hoàn thiện **100% toàn bộ dự án RentMate Backend**:
1. **Cụm Ở ghép (`UC-29`, `UC-30`, `UC-31`, `UC-32` | `BP-11`, `BR-20..22`, `API-14`)** — Hồ sơ, Chấm điểm tương thích, Kết nối 1-1 & Nhóm ở ghép nối `RentalRequest`.
2. **Cụm Kênh Trò chuyện nội bộ Realtime (`API-15 CHAT-01..04`, `UC-11`, `BR-22`)** — REST API + **Socket.IO** trên `src/server.ts`, đính kèm ảnh Cloudinary, khóa gửi tin & cho xóa hội thoại cũ khi ngữ cảnh đã đóng.
3. **Cụm Trợ lý AI — Google Gemini API Studio (`UC-33`, `UC-34`, `UC-35` | `BP-04`, `BP-11`, `BP-12`, `BR-03`, `BR-20`)** — Tìm phòng NLP, Giải thích ghép đôi AI & Chatbot Read-only `Filter-Before-Context`.

**Nhân sự & Tiến độ:** **3 thành viên Backend**; mục tiêu **1 tuần (D0–D6)**; gồm **1 Issue cổng hạ tầng/migration (`BE-P5-00`) + 8 Issues tính năng** (mỗi thành viên **3 Issues / 3 PRs**).

- **BE-C — Phan Gia Đạt (`@phangiadat`, Tech Lead):** Migration & Hạ tầng dùng chung (`BE-P5-00`), Hồ sơ ở ghép & Chấm điểm tương thích (`BE-P5-01`), Chatbot Trợ lý AI Read-only (`BE-P5-08`).
- **BE-A — Nguyễn Huy Bình (`@nguyenhuybinh370`):** Tìm phòng AI NLP (`BE-P5-06`), Kết nối ở ghép 1-1 & Mở khóa SĐT (`BE-P5-02`), AI Giải thích kết quả ghép đôi (`BE-P5-07`).
- **BE-B — Nguyễn Gia Bảo (`@jack1e2401`):** Kênh Trò chuyện REST API (`BE-P5-04`), Socket.IO Realtime Gateway cho Chat & Notification (`BE-P5-05`), Nhóm ở ghép & Liên kết `RentalRequest` (`BE-P5-03`).

**Trạng thái:** ĐÃ CHỐT NGHIỆP VỤ QUA INTERVIEW `/grill-me` — SẴN SÀNG TẠO GITHUB ISSUES.

---

## 1. Các quyết định nghiệp vụ thực tế đã chốt

1. **Kiến trúc chuẩn đồng bộ toàn Repo:**
   - Toàn bộ module Phase 5 giữ nguyên cấu trúc **`Route → Controller → Service → Repository → Prisma Singleton → PostgreSQL`** (riêng phần Socket.IO gateway đặt tại `src/infrastructure/socket/` và AI HTTP client đặt tại `src/infrastructure/ai/gemini.client.ts`).
   - File constants dùng chung tách theo domain (**Kiểu B**): `roommate.constants.ts`, `chat.constants.ts`, `ai.constants.ts`, đồng thời thêm danh mục `ROOMMATE` vào `NOTIFICATION_CATEGORY` và nối notification event ở ghép mới (`<= 40` ký tự) vào `phase3-status.ts` (tin nhắn chat dùng `unreadCount` + Socket realtime, không spam bảng `notifications`).

2. **Tách bạch Kết nối 1-1 vs Nhóm ở ghép (`UC-29..32`, `BR-20..22`):**
   - Chỉ tài khoản **`TENANT` `ACTIVE`** được lập hồ sơ ở ghép (chặn `LANDLORD`, `ADMIN`).
   - **Lọc cứng 2 chiều (`BR-20`):** Kiểm tra tương thích giới tính hai chiều (cả A chấp nhận B lẫn B chấp nhận A). Nếu client lọc theo `maxBudget`, giữ `candidate.maxBudget <= filter.maxBudget`; khi ghép mặc định từ hồ sơ cá nhân, loại nếu ngân sách 2 bên lệch nhau quá **50%**; hiển thị hoàn toàn **ẩn danh** (che SĐT, email, tên đầy đủ) trước khi kết nối.
   - **Kết nối 1-1 (`RoommateConnection`):** Đồng ý kết nối (`ACCEPTED`) → mở khóa SĐT (`BR-22`) và mở khóa quyền chat riêng `ROOMMATE`, **không** tự động kéo vào nhóm.
   - **Nhóm ở ghép (`RoommateGroup`, `2–6` thành viên):** Sinh `groupCode` duy nhất, trưởng nhóm mời ứng viên hoặc ứng viên nhập `groupCode` gia nhập; mỗi người chỉ ở **tối đa 1 nhóm hoạt động** (khóa bằng Partial Unique Index `uq_roommate_group_members_active_profile`). Bắt buộc chuyển quyền trưởng nhóm trước khi trưởng nhóm rời nhóm.
   - **Nối sang Thuê phòng (`RentalRequest.roommateGroupId?`):** Trưởng nhóm gửi yêu cầu thuê phòng cho nhóm (kiểm tra `sĩ số <= Room.maxOccupants` theo `BR-11`), tự khóa thành viên rời nhóm khi có yêu cầu thuê `PENDING`/`APPROVED`, và tự động tạo kênh chat nhóm (`ROOMMATE_GROUP`).

3. **Kênh Trò chuyện nội bộ + Socket.IO + Khóa/Xóa hội thoại (`API-15 CHAT-01..04`):**
   - **Chống spam (Context-gated):** Chỉ tạo/lấy được hội thoại khi 2 bên có ngữ cảnh hợp lệ: `ViewingAppointment CONFIRMED/COMPLETED` (`UC-11`), `RentalRequest` / `Contract` / `RepairTicket` liên quan, `RoommateConnection ACCEPTED` (`BR-22`), hoặc cùng thuộc `RoommateGroup` đang hoạt động.
   - **Realtime (`socket.io`):** Cài `socket.io`, xác thực JWT ở handshake, tự join room theo user & theo từng `conversationId` thuộc quyền sở hữu; phát realtime sự kiện tin nhắn mới, đã đọc và thông báo In-App (`Notification`).
   - **Khóa & Xóa hội thoại cũ:** Khi ngữ cảnh đã đóng (`ViewingAppointment REJECTED/CANCELLED`, `Contract TERMINATED`, `RoommateConnection REJECTED/CANCELLED`, hoặc `RoommateGroup DISSOLVED`) → hội thoại tự chuyển chế độ **chỉ đọc (`isLocked = true`)** chặn gửi tin mới (`409 CONVERSATION_LOCKED`), đồng thời cho phép người tham gia bấm **xóa đoạn hội thoại cũ (`DELETE /api/v1/conversations/{id}`)** — đánh dấu xóa 1 chiều theo user (`deletedAt`) để không mất lịch sử đối chiếu của bên kia, và tự động xóa cứng khỏi PostgreSQL (kèm dọn ảnh Cloudinary best-effort) khi tất cả thành viên đều đã bấm xóa. Không cho xóa khi hội thoại vẫn đang mở.

4. **Trợ lý AI Google Gemini Studio — Monolith An toàn (`UC-33..35`, `BR-03`, `BR-20`):**
   - **Không** tách repo FastAPI riêng; đặt gọn thành `src/infrastructure/ai/gemini.client.ts` (gọi Google AI Studio REST API qua native `fetch` với `GEMINI_API_KEY`, `GEMINI_MODEL`) + `src/modules/ai/`.
   - **Bảo mật & Chống quá tải:** Tuyệt đối **không** gửi CCCD, mật khẩu, SĐT, email vào prompt Gemini. `UC-33` Chatbot chạy stateless (`question` ≤ 500 ký tự, `history[]` ≤ 6 tin), thực thi **`Filter-Before-Context`** đúng ma trận Mục 8 (Admin chỉ xem `AuditLog` trong khiếu nại đang mở), trả kèm `references[]` (Source Citation).
   - **Graceful Degradation (`BR-20`):** Khi Gemini lỗi/timeout/`429`, `UC-34` fallback tìm từ khóa thường, `UC-35` trả bảng điểm thô, `UC-33` báo dịch vụ AI gián đoạn kèm hướng dẫn tra cứu thủ công.

---

## 2. Phân công 9 Issues cho 3 thành viên Backend (1 tuần)

| Mã Issue | Phụ trách | Nhánh Git đề xuất | Kết quả chính | Ưu tiên | Ước tính |
|---|---|---|---|---|---:|
| **BE-P5-00** | **Phan Gia Đạt (`@phangiadat`)** | `feat/be-p5-00-shared-migration-infra` | 1 đợt Migration Phase 5 + Partial Indexes + Constants Kiểu B + `GeminiClient` + cài `socket.io` | P0 (Gate D0) | 0,5–1 ngày |
| **BE-P5-01** | **Phan Gia Đạt (`@phangiadat`)** | `feat/be-p5-01-roommate-profile-matching` | `RoommateProfile` (`UC-30`), Lọc cứng 2 chiều & Chấm điểm (`UC-32`, `BR-20..21`), ẩn danh | P0 | 1,5 ngày |
| **BE-P5-02** | **Nguyễn Huy Bình (`@nguyenhuybinh370`)** | `feat/be-p5-02-roommate-connections` | Kết nối ở ghép 1-1 (`RoommateConnection`): gửi/nhận/từ chối/hủy lời mời & mở khóa SĐT (`BR-22`) | P0 | 1,5 ngày |
| **BE-P5-03** | **Nguyễn Gia Bảo (`@jack1e2401`)** | `feat/be-p5-03-roommate-groups-rental` | Nhóm ở ghép (`UC-29 & UC-31`), mã mời `groupCode`, chuyển trưởng nhóm, nối `RentalRequest` & mở chat nhóm | P0 | 2 ngày |
| **BE-P5-04** | **Nguyễn Gia Bảo (`@jack1e2401`)** | `feat/be-p5-04-conversations-rest-api` | Chat REST (`API-15 CHAT-01..04`): ngữ cảnh hợp lệ, upload ảnh, `unreadCount`, khóa gửi & xóa conversation cũ | P0 | 2 ngày |
| **BE-P5-05** | **Nguyễn Gia Bảo (`@jack1e2401`)** | `feat/be-p5-05-realtime-socketio-gateway` | **Socket.IO Realtime Gateway** trên `src/server.ts`: JWT handshake, room Chat & đẩy Notification realtime | P0 | 1,5 ngày |
| **BE-P5-06** | **Nguyễn Huy Bình (`@nguyenhuybinh370`)** | `feat/be-p5-06-ai-room-search` | Tìm phòng AI NLP (`UC-34`, `AI-01`): Gemini tách JSON → `RoomRepository` + phòng tương đồng + fallback | P0 | 1,5 ngày |
| **BE-P5-07** | **Nguyễn Huy Bình (`@nguyenhuybinh370`)** | `feat/be-p5-07-ai-match-explanation` | Giải thích kết quả ghép đôi AI (`UC-35`, `MATCH-10`): Gemini diễn giải điểm thành phần + fallback bảng điểm | P1 | 1,5 ngày |
| **BE-P5-08** | **Phan Gia Đạt (`@phangiadat`)** | `feat/be-p5-08-ai-assistant-chatbot` | Chatbot AI tra cứu Read-only (`UC-33`, `AI-02`): `Filter-Before-Context` Mục 8 + Source Citation + No Hallucination | P0 | 2 ngày |

---

## 3. Lịch thực hiện 1 tuần & Bản đồ phụ thuộc (`Blocked by` trên GitHub Projects)

| Ngày | Đạt (`@phangiadat`) | Bình (`@nguyenhuybinh370`) | Bảo (`@jack1e2401`) |
|---|---|---|---|
| **D0** | Code & mở PR **`BE-P5-00`** | Review **`BE-P5-00`** | Review **`BE-P5-00`** |
| **D1–D2** | **`BE-P5-01`** (Hồ sơ & Chấm điểm) | **`BE-P5-06`** (Tìm phòng AI NLP) | **`BE-P5-04`** (Chat REST API & Khóa/Xóa) |
| **D3–D4** | Bắt đầu **`BE-P5-08`** (Chatbot AI) | **`BE-P5-02`** (Kết nối 1-1 `BR-22`) | **`BE-P5-05`** (Socket.IO Gateway) |
| **D5–D6** | Hoàn tất **`BE-P5-08`** & E2E | **`BE-P5-07`** (AI Giải thích ghép đôi) | **`BE-P5-03`** (Nhóm ở ghép + nối Rental & Chat) |

**Dependency (`Blocked by`):**
- `BE-P5-00`: *Không có* (Gate D0).
- `BE-P5-01`, `BE-P5-04`, `BE-P5-06`, `BE-P5-08`: chỉ `Blocked by BE-P5-00` (`BE-P5-04` khởi tạo trước phần Viewing/Rental/Contract, khi `BE-P5-02/03` xong thì bật tự nhiên phần ngữ cảnh Roommate).
- `BE-P5-02`: `Blocked by BE-P5-00, BE-P5-01`.
- `BE-P5-05`: `Blocked by BE-P5-00, BE-P5-04`.
- `BE-P5-07`: `Blocked by BE-P5-00, BE-P5-01`.
- `BE-P5-03`: `Blocked by BE-P5-00, BE-P5-01, BE-P5-04` *(tối ưu lịch làm ở D5–D6 để tự tạo chat nhóm qua `ConversationService` luôn!)*.

---

## 4. Phân tách Code Ownership (Chống Conflict)

- **Đạt (`BE-C`):** `BE-P5-00` (`prisma/`, `constants/`, `infrastructure/ai/gemini.client.ts`, cài `socket.io`), `src/modules/roommates/` (phần Profile + Matching Engine), Chatbot `/assistant` trong `src/modules/ai/`.
- **Bình (`BE-A`):** Kết nối 1-1 trong `src/modules/roommates/` (files `connection.*`), phần `/room-search` và `/roommate-match-explanation` trong `src/modules/ai/`.
- **Bảo (`BE-B`):** Nhóm ở ghép trong `src/modules/roommates/` (files `group.*`) + mở rộng `rental-requests/` hỗ trợ `roommateGroupId`, `src/modules/conversations/`, `src/infrastructure/socket/` + gắn Socket.IO vào `src/server.ts`.
- **Riêng `src/app.ts`:** Mỗi PR chỉ đăng ký đúng 1 dòng mount router ở cuối block tương ứng.
