# [BE-P5-02] Kết nối Ở ghép 1-1 (`RoommateConnection`) & Mở khóa Liên lạc (`BR-22`)

**Nhãn đề xuất:** `enhancement`, `backend`, `phase-5`, `P0`  
**Khối lượng ước tính:** 1,5 ngày công  
**Repository:** Backend (`UITRentMate/backend`)  
**Assignee:** @nguyenhuybinh370  
**Người phụ trách:** Nguyễn Huy Bình (@nguyenhuybinh370) — BE-A  
**Độ ưu tiên:** P0  
**Giai đoạn:** Phase 5 — Đợt 2 (D3–D4)  
**Nhánh Git:** `feat/be-p5-02-roommate-connections` (rẽ từ `staging` sau khi merge `BE-P5-00` và `BE-P5-01`)  
**Module:** `src/modules/roommates/` (`connection.*`)  
**Phụ thuộc:** `BE-P5-00` (`uq_roommate_connections_active_pair`), `BE-P5-01` (`calculateRoommateCompatibility`), `notification.util.ts`  
**Tài liệu tham chiếu:** `BP-11`, `BR-20`, `BR-22`, `API-14`.  
**Trạng thái:** SẴN SÀNG TẠO ISSUE.

---

## 1. Phạm vi và danh sách endpoints

| Ưu tiên | Phương thức | Endpoint | Đối tượng | Chức năng |
|---|---|---|---|---|
| P0 | POST | `/api/v1/roommate-connections` | `TENANT` `ACTIVE` (đã có `RoommateProfile`) | Gửi lời mời kết nối ở ghép 1-1 tới `receiverProfileId` kèm lời nhắn tùy chọn (`message?`) |
| P0 | GET | `/api/v1/roommate-connections` | `TENANT` `ACTIVE` | Danh sách lời mời kết nối đã gửi / đã nhận / đã kết nối (`direction = SENT \| RECEIVED \| ALL`, `status`, phân trang) |
| P0 | PATCH | `/api/v1/roommate-connections/{connectionId}/accept` | Người nhận lời mời (`receiver`) | Chấp nhận kết nối (`PENDING → ACCEPTED`), **mở khóa SĐT 2 bên (`BR-22`)** |
| P0 | PATCH | `/api/v1/roommate-connections/{connectionId}/reject` | Người nhận lời mời (`receiver`) | Từ chối lời mời (`PENDING → REJECTED`) |
| P0 | PATCH | `/api/v1/roommate-connections/{connectionId}/cancel` | Người gửi (`sender`) hoặc 2 bên khi ngắt kết nối | Hủy lời mời `PENDING → CANCELLED` hoặc ngắt kết nối `ACCEPTED → CANCELLED` (khóa chat riêng liên quan) |

---

## 2. Luồng nghiệp vụ chi tiết (`BP-11` + `BR-22`)

1. **Kiến trúc bắt buộc:** Triển khai đúng **`Routes → Controller → Service → Repository → Prisma Singleton`** trong `src/modules/roommates/`.
2. **Luồng gửi lời mời kết nối (`POST /api/v1/roommate-connections`):**
   - Người gửi phải có `RoommateProfile` đang `SEARCHING` (`422` nếu chưa có hồ sơ hoặc đang `PAUSED`).
   - Ứng viên `receiverProfileId` phải tồn tại, thuộc user `TENANT` `ACTIVE`, đang `status === 'SEARCHING'`, và `receiverProfileId !== senderProfile.id` (không tự gửi cho chính mình). Nếu không tồn tại/bị khóa → `404`.
   - Kiểm tra **lọc cứng 2 chiều (`BR-20`)** trước khi cho phép gửi (chặn trường hợp cố gọi API thẳng tới ứng viên không tương thích giới tính 2 chiều).
   - Kiểm tra cặp `(sender, receiver)` (cả 2 chiều!) chưa có kết nối nào ở trạng thái `PENDING` hoặc `ACCEPTED` (được PostgreSQL bảo vệ đồng thời bằng Partial Unique Index `uq_roommate_connections_active_pair`, trùng → `409 CONNECTION_ALREADY_EXISTS`).
   - Tính snapshot `matchScore = calculateRoommateCompatibility(sender, receiver).totalScore`, tạo bản ghi `status = 'PENDING'`, gửi `Notification` (`ROOMMATE_CONNECTION_RECEIVED`) cho người nhận (ẩn SĐT người gửi ở thời điểm này).
3. **Luồng phản hồi & Mở khóa SĐT (`PATCH /accept`, `PATCH /reject`):**
   - Chỉ `receiver` (`receiverProfile.userId === currentUserId`) được gọi `/accept` hoặc `/reject`; người ngoài hoặc người gửi tự accept → `404` / `403`.
   - Yêu cầu `connection.status === 'PENDING'` (`409` nếu đã xử lý).
   - Nếu `accept`: đặt `status = 'ACCEPTED'`, `acceptedAt = now()`, `respondedAt = now()`, tính lại `matchScore` mới nhất (hoặc giữ), gửi `Notification` (`ROOMMATE_CONNECTION_ACCEPTED`) cho bên gửi.
   - **Sau khi `ACCEPTED`:** Trong danh sách `GET /roommate-connections`, detail `GET /roommate-matches/{profileId}` (`BE-P5-01`), cả 2 bên nhìn thấy **`phone` thật** của nhau (`BR-22`) và đủ điều kiện mở Chat 1-1 qua `BE-P5-04`.
   - **Tách bạch với Nhóm (`BE-P5-03`):** Chấp nhận kết nối 1-1 chỉ mở thông tin liên hệ và trò chuyện riêng, **không** tự động thêm vào `RoommateGroup`.
4. **Luồng hủy / ngắt kết nối (`PATCH /cancel`):**
   - Khi `PENDING`: chỉ `sender` được hủy (`PENDING → CANCELLED`).
   - Khi `ACCEPTED`: một trong hai bên được phép ngắt kết nối (`ACCEPTED → CANCELLED`) — từ lúc này quyền mở khóa SĐT bị thu hồi trở lại và hội thoại `ROOMMATE_CONNECTION` tương ứng (nếu có ở `BE-P5-04`) sẽ tự động chuyển trạng thái khóa/chỉ đọc.

---

## 3. Công việc cần làm (Checklist)

- [ ] Bổ sung phần Connection endpoints vào `docs/openapi/roommate-matching.yaml`.
- [ ] Triển khai `connection.*` trong `src/modules/roommates/` theo chuẩn **`Routes → Controller → Service → Repository → Prisma Singleton`**.
- [ ] Viết Unit tests, HTTP tests và PostgreSQL Integration tests (kiểm tra `uq_roommate_connections_active_pair` chặn gửi chéo A→B và B→A cùng lúc; kiểm tra SĐT bị che khi `PENDING`/`REJECTED` và hiển thị ngay khi `ACCEPTED`; kiểm tra Anti-IDOR `404`).
- [ ] Chạy `npm run typecheck`, `npm run build`, `npm test`, `npm run db:check`, `git diff --check`.

---

## 4. Tiêu chí nghiệm thu

- [ ] Không thể gửi 2 kết nối `PENDING`/`ACCEPTED` cùng lúc giữa 2 hồ sơ dù đổi chiều A→B hay B→A (`409`).
- [ ] Trước `ACCEPTED`: mọi response đều ẩn SĐT; ngay khi `ACCEPTED`: cả 2 bên đều đọc được SĐT thật (`BR-22`).
- [ ] Không tự ý kéo người dùng vào `RoommateGroup` khi chỉ mới kết nối 1-1.

---

## 5. Ngoài phạm vi

Quản lý Nhóm ở ghép (`BE-P5-03`), kênh Chat (`BE-P5-04`), AI Giải thích ghép đôi (`BE-P5-07`).
