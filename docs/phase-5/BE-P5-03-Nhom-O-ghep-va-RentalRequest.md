# [BE-P5-03] Quản lý Nhóm Ở ghép (`UC-29 & UC-31`), Liên kết `RentalRequest` (`BR-11`) & Chat nhóm

**Nhãn đề xuất:** `enhancement`, `backend`, `phase-5`, `P0`  
**Khối lượng ước tính:** 2 ngày công  
**Repository:** Backend (`UITRentMate/backend`)  
**Assignee:** @jack1e2401  
**Người phụ trách:** Nguyễn Gia Bảo (@jack1e2401) — BE-B  
**Độ ưu tiên:** P0  
**Giai đoạn:** Phase 5 — Đợt 3 (D5–D6)  
**Nhánh Git:** `feat/be-p5-03-roommate-groups-rental` (rẽ từ `staging` sau khi `BE-P5-00`, `BE-P5-01`, `BE-P5-04` merge)  
**Module:** `src/modules/roommates/` (`group.*`) và mở rộng nhỏ `src/modules/rental-requests/`  
**Phụ thuộc:** `BE-P5-00`, `BE-P5-01`, `BE-P5-04` (`ConversationService`)  
**Tài liệu tham chiếu:** `BP-11`, `BR-10`, `BR-11`, `BR-22`, `API-14 (MATCH-05..08)`, `ssd-roommate-matching.puml` (UC-29, UC-31), Issue FE `#102`.  
**Trạng thái:** SẴN SÀNG TẠO ISSUE.

---

## 1. Phạm vi và danh sách endpoints

| Ưu tiên | Phương thức | Endpoint | Đối tượng | Chức năng |
|---|---|---|---|---|
| P0 | POST | `/api/v1/roommate-groups` | `TENANT` `ACTIVE` (đã có `RoommateProfile`, chưa thuộc nhóm active nào) | Tạo nhóm ở ghép (`name`, `districtKeyword`, `budgetPerPerson`, `maxMembers` 2–6), sinh mã mời `groupCode`, gán vai trò `LEADER`, tự mở kênh chat nhóm |
| P0 | GET | `/api/v1/roommate-groups/me` | `TENANT` `ACTIVE` | Xem chi tiết nhóm ở ghép đang tham gia (danh sách thành viên, `groupCode`, trưởng nhóm, yêu cầu thuê phòng gắn với nhóm, `conversationId`) |
| P0 | POST | `/api/v1/roommate-groups/{groupId}/invitations` | `LEADER` của nhóm | Mời ứng viên (`invitedProfileId`) vào nhóm |
| P0 | GET | `/api/v1/roommate-group-invitations` | `TENANT` `ACTIVE` | Danh sách lời mời vào nhóm (đã nhận / đã gửi theo nhóm) |
| P0 | PATCH | `/api/v1/roommate-group-invitations/{invitationId}/respond` | Ứng viên được mời (`ACCEPTED \| REJECTED`) hoặc `LEADER` (`CANCELLED`) | Phản hồi lời mời vào nhóm (`ACCEPTED` kiểm tra còn chỗ & chưa ở nhóm khác trong transaction) |
| P0 | POST | `/api/v1/roommate-groups/join-by-code` | `TENANT` `ACTIVE` | Gia nhập nhóm trực tiếp bằng mã mời `groupCode` |
| P0 | PATCH | `/api/v1/roommate-groups/{groupId}/transfer-leader` | `LEADER` hiện tại | Chuyển quyền trưởng nhóm cho một thành viên `MEMBER` đang trong nhóm |
| P0 | POST | `/api/v1/roommate-groups/{groupId}/leave` | Thành viên đang trong nhóm | Rời nhóm (khóa nếu nhóm đã gửi yêu cầu thuê `PENDING`/`APPROVED`; trưởng nhóm bắt buộc chuyển quyền trước hoặc giải tán nếu chỉ còn 1 mình) |
| P0 | PATCH | `/api/v1/roommate-groups/{groupId}/members/{memberId}/remove` | `LEADER` của nhóm | Mời ra / gỡ thành viên khỏi nhóm khi chưa gửi yêu cầu thuê (`leftAt = now()` + gỡ khỏi chat nhóm) |
| P0 | PATCH | `/api/v1/roommate-groups/{groupId}/dissolve` | `LEADER` (khi chưa khóa thuê) | Giải tán nhóm ở ghép (`DISSOLVED`, đóng thành viên, khóa chat nhóm thành chỉ đọc) |
| P0 | *(Mở rộng)* POST | `/api/v1/rental-requests` | `LEADER` nhóm truyền `roommateGroupId?` | Cho phép trưởng nhóm gửi `RentalRequest` đại diện nhóm cho phòng (check `sĩ số <= Room.maxOccupants` theo `BR-11`) |

---

## 2. Luồng nghiệp vụ chi tiết (`UC-29 & UC-31` + Nối `RentalRequest` & Chat)

1. **Kiến trúc bắt buộc:** Triển khai đúng **`Routes → Controller → Service → Repository → Prisma Singleton`**.
2. **Luồng tạo nhóm ở ghép (`POST /api/v1/roommate-groups` — `UC-29`):**
   - Người tạo phải là `TENANT` `ACTIVE` đã có `RoommateProfile`.
   - Validate `maxMembers` nằm trong **`2..6`**, `budgetPerPerson > 0`.
   - Kiểm tra người tạo **chưa tham gia nhóm nào đang hoạt động (`leftAt IS NULL`)** — bảo vệ đồng thời bằng Partial Unique Index `uq_roommate_group_members_active_profile` (nếu đã ở nhóm khác → `409 ALREADY_IN_ACTIVE_GROUP`).
   - Sinh `groupCode` duy nhất (8 ký tự alphanumeric in hoa, retry nếu đụng unique).
   - Trong **1 `$transaction`**: tạo `RoommateGroup` (`status = 'OPEN'`), tạo `RoommateGroupMember` đầu tiên (`role = 'LEADER'`), và tạo ngay `Conversation` (`category = 'ROOMMATE'`, `relatedType = 'ROOMMATE_GROUP'`, `relatedId = group.id`) kèm participant đầu tiên là leader (để FE `RoommateGroupDiscussion` dùng được luôn!).
3. **Luồng mời & gia nhập nhóm (`invitations`, `join-by-code` — `UC-31`):**
   - **Mời ứng viên (`POST /invitations`):** Chỉ `LEADER` đang hoạt động của nhóm được mời khi nhóm ở trạng thái `'OPEN'` (số thành viên `leftAt IS NULL < maxMembers`). Người được mời phải có `RoommateProfile` `SEARCHING` của user `TENANT` `ACTIVE` và chưa ở nhóm nào. Không cho mời trùng `PENDING` (`uq_roommate_group_invitations_pending`). Gửi `Notification` (`ROOMMATE_GROUP_INVITED`).
   - **Chấp nhận / Gia nhập bằng mã (`respond ACCEPT` hoặc `join-by-code`):** Thực thi trong **`$transaction` có khóa hàng trên `roommate_groups`**:
     1. Kiểm tra nhóm không `DISSOLVED` / `LOCKED_IN_RENTAL` và số thành viên hiện tại (`leftAt IS NULL`) `< maxMembers`.
     2. Thêm thành viên mới (`role = 'MEMBER'`) — nếu user đã ở nhóm khác hoặc cùng nhóm, PostgreSQL `uq_roommate_group_members_active_profile` chặn ngay (`409 ALREADY_IN_ACTIVE_GROUP`).
     3. Nếu số thành viên đạt `maxMembers`, cập nhật `group.status = 'FULL'`.
     4. Tự động thêm `userId` của thành viên mới vào `ConversationParticipant` của kênh chat nhóm (`ROOMMATE_GROUP`).
     5. Gửi `Notification` (`ROOMMATE_GROUP_JOINED`) cho trưởng nhóm.
4. **Luồng chuyển quyền trưởng nhóm & Rời nhóm (đúng UML `ssd-roommate-matching.puml`):**
   - **Chuyển trưởng nhóm (`/transfer-leader`):** Chỉ `LEADER` hiện tại mới chuyển được cho 1 thành viên đang hoạt động khác trong cùng nhóm. Trong `$transaction`: hạ `LEADER` cũ xuống `MEMBER`, nâng người được chọn lên `LEADER`, cập nhật `RoommateGroup.leaderProfileId`, ghi `Notification` (`ROOMMATE_GROUP_LEADER_CHANGED`).
   - **Rời nhóm (`/leave`) & Gỡ thành viên (`/remove`):**
     - **Khóa rời nhóm khi đã gửi yêu cầu thuê (`UC-31` UML dòng 118):** Kiểm tra nhóm có `RentalRequest` nào đang ở trạng thái `'PENDING'` hoặc `'APPROVED'` không (hoặc `group.status === 'LOCKED_IN_RENTAL'`) — nếu có → trả **`409 GROUP_LOCKED_BY_RENTAL_REQUEST`**.
     - Nếu người rời là `LEADER`:
       - Nếu nhóm còn thành viên khác (`activeCount > 1`): **chặn cứng `422 LEADER_TRANSFER_REQUIRED`** (*"Trưởng nhóm bắt buộc phải chuyển quyền đại diện cho thành viên khác trước khi rời nhóm"*).
       - Nếu chỉ còn 1 mình leader: có thể tự giải tán (`dissolve`) hoặc rời kèm chuyển nhóm sang `DISSOLVED`.
     - Khi thành viên rời/bị gỡ thành công: đặt `leftAt = now()`, cập nhật `group.status` từ `'FULL' → 'OPEN'`, xóa user khỏi `ConversationParticipant` của chat nhóm (chỉ thành viên hiện tại mới đọc/nhắn trong chat nhóm!), gửi `Notification`.
5. **Luồng liên kết Nhóm ở ghép → `RentalRequest` (`BR-10`, `BR-11`):**
   - Mở rộng nhỏ `POST /api/v1/rental-requests`: cho phép truyền thêm `roommateGroupId?`.
   - Nếu có `roommateGroupId`:
     1. Chỉ **`LEADER` hiện tại** của nhóm đó mới được gửi yêu cầu thuê đại diện nhóm (`403` nếu thành viên thường tự gửi thay nhóm).
     2. Kiểm tra **sĩ số hiện tại của nhóm (`leftAt IS NULL`) `<= room.maxOccupants`** (`BR-11`) — vượt sức chứa phòng trả `422 EXCEEDS_ROOM_MAX_OCCUPANTS`.
     3. Đánh dấu `group.status = 'LOCKED_IN_RENTAL'` (nếu toàn bộ `RentalRequest` của nhóm sau này bị `REJECTED`/`CANCELLED`, mở lại `group.status` về `'OPEN'`/`'FULL'`).
     4. Khi hợp đồng tương ứng kích hoạt (`BR-10`), trưởng nhóm là Chủ hợp đồng và dễ dàng mời các thành viên nhóm vào `ContractResident` qua `BE-P3-08` sẵn có.

---

## 3. Công việc cần làm (Checklist)

- [ ] Bổ sung phần Group endpoints vào `docs/openapi/roommate-matching.yaml` và cập nhật `docs/openapi/rental-requests.yaml` (`roommateGroupId?`).
- [ ] Triển khai `group.*` trong `src/modules/roommates/` theo **`Routes → Controller → Service → Repository → Prisma Singleton`**.
- [ ] Mở rộng nhỏ `src/modules/rental-requests/` kiểm tra trưởng nhóm + sĩ số `BR-11` khi có `roommateGroupId`.
- [ ] Viết Unit tests, HTTP tests và **PostgreSQL Integration tests E2E & Race Condition**:
  - 2 thành viên cùng join nhóm cuối slot cuối → đúng 1 thành công, 1 `409 GROUP_FULL`.
  - 1 user đang ở nhóm A cố accept nhóm B → `409 ALREADY_IN_ACTIVE_GROUP` (`uq_roommate_group_members_active_profile`).
  - Leader rời nhóm khi còn member khác → bị chặn `422 LEADER_TRANSFER_REQUIRED`; chuyển leader xong rời thành công.
  - Nhóm gắn `RentalRequest` vượt `maxOccupants` trả `422`; sau khi gửi `RentalRequest`, member rời nhóm bị chặn `409`.
- [ ] Chạy `npm run typecheck`, `npm run build`, `npm test`, `npm run db:check`, `git diff --check`.

---

## 4. Tiêu chí nghiệm thu

- [ ] Mỗi người dùng không bao giờ tham gia quá 1 nhóm hoạt động cùng lúc (cả logic lẫn DB partial unique index).
- [ ] Trưởng nhóm không thể bỏ nhóm khi chưa chuyển quyền nếu còn thành viên khác; không ai rời được nhóm khi đang gắn yêu cầu thuê phòng.
- [ ] Tạo nhóm tự mở chat nhóm và tự đồng bộ thành viên ra/vào chat nhóm; giải tán nhóm thì chat nhóm bị khóa chỉ đọc.
- [ ] Gửi `RentalRequest` cho nhóm kiểm tra đúng quyền trưởng nhóm & sức chứa `BR-11`.

---

## 5. Ngoài phạm vi

Tự động tạo hợp đồng hàng loạt cho mọi thành viên bỏ qua bước xác nhận từng người (`ContractResident` vẫn giữ quy trình chuẩn `BE-P3-08`).
