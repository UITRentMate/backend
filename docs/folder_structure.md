# Cấu Trúc Thư Mục & Phân Tầng Kiến Trúc (Backend)

Tài liệu này giải thích chi tiết kiến trúc **Modular Monolith kết hợp Lightweight Layered Architecture** của **RentMate Backend**, làm cơ sở cho đội ngũ phát triển mở rộng các tính năng nghiệp vụ một cách nhất quán và dễ bảo trì.

---

## 1. Cấu trúc thư mục hiện tại (Thực tế Repository)

Mã nguồn Backend hiện có cấu trúc cây thư mục như sau:

```text
backend/
├── docs/                           # Tài liệu kiến trúc, hợp đồng API và specs
├── prisma/
│   ├── migrations/                 # 20 thư mục migration SQL đã kiểm toán (mới nhất: 20270102100000_add_viewing_pending_unique_and_hot_indexes)
│   │   └── migration_lock.toml     # Khóa phiên bản động cơ Prisma
│   ├── scripts/                    # Scripts vận hành/backfill dữ liệu
│   │   ├── backfill-pii-encryption.ts
│   │   └── migrate-cloudinary-public-to-auth.ts
│   ├── schema.prisma               # Định nghĩa 42 Prisma models, quan hệ và ràng buộc CSDL
│   ├── seed.ts                     # Entrypoint nạp dữ liệu mẫu idempotent
│   ├── seed.catalog.ts             # Dữ liệu khu trọ & phòng mẫu
│   ├── seed.helpers.ts             # Helpers seed (mã hóa CCCD, kiểm tra an toàn; dùng placehold.co)
│   ├── seed.landlord-admin-demo.ts # Kịch bản dữ liệu demo Chủ trọ & Admin
│   └── seed.tenant-demo.ts         # Kịch bản dữ liệu demo Người thuê
├── scripts/
│   ├── run-tests.ts                # Test runner tách chế độ unit và integration
│   ├── pii-keygen.ts               # Sinh cặp khóa PII_ENCRYPTION_KEY và PII_HMAC_KEY
│   └── manual-auth-smoke.ts        # Script kiểm thử nhanh luồng auth thủ công
├── src/
│   ├── common/
│   │   ├── constants/              # Hằng số nghiệp vụ (ai, billing, chat, contract-lifecycle, phase3-status, roommate, admin-complaint)
│   │   ├── errors/                 # Lớp lỗi chuẩn hóa (api-error.ts)
│   │   ├── middleware/             # error-handler, rate-limit, require-role
│   │   ├── utils/                  # audit-log, billing, cloudinary, notification, pii-crypto, realtime-emitter, roommate-group-lock
│   │   ├── ownership.ts            # Kiểm tra quyền sở hữu tài nguyên
│   │   ├── require-auth.ts         # Middleware xác thực JWT & gán claim tokenVersion vào res.locals.tokenVersion (đối chiếu thu hồi với DB chạy ở middleware/require-role.ts, và socket.server.ts cho Socket.IO)
│   │   └── require-role.ts         # Middleware phân quyền theo vai trò
│   ├── config/
│   │   └── env.ts                  # Nạp .env và export cấu hình/helpers môi trường
│   ├── infrastructure/
│   │   ├── ai/                     # gemini.client.ts
│   │   ├── cloudinary/             # cloudinary.client.ts
│   │   ├── database/               # prisma.ts (singleton), check-connection.ts (SELECT 1)
│   │   ├── mail/                   # email.service.ts (Nodemailer SMTP)
│   │   ├── scheduler/              # phase3-timers.ts (các job định kỳ)
│   │   └── socket/                 # socket.server.ts, socket.bootstrap.ts
│   ├── modules/                    # 27 module nghiệp vụ tự đóng gói:
│   │   ├── admin/
│   │   ├── admin-dashboard/
│   │   ├── ai/
│   │   ├── amenities/
│   │   ├── auth/
│   │   ├── complaints/
│   │   ├── contract-renewals/
│   │   ├── contracts/
│   │   ├── conversations/
│   │   ├── deposits/
│   │   ├── invoice-payments/
│   │   ├── invoices/
│   │   ├── landlord-dashboard/
│   │   ├── landlord-verifications/
│   │   ├── liquidations/
│   │   ├── media/
│   │   ├── notifications/
│   │   ├── privacy/                # retention.service.ts (dọn dẹp dữ liệu NĐ 13/2023)
│   │   ├── properties/
│   │   ├── rental-requests/
│   │   ├── repair-tickets/
│   │   ├── residence-reports/
│   │   ├── residents/
│   │   ├── roommates/
│   │   ├── rooms/
│   │   ├── users/                  # Hồ sơ cá nhân, export dữ liệu và xóa/ẩn danh tài khoản
│   │   └── viewing-appointments/
│   ├── app.ts                      # Cấu hình Express 5, helmet, CORS và gắn 25 module routers (media dùng nội bộ, privacy chạy qua scheduler)
│   └── server.ts                   # Điểm nhập HTTP server, Socket.IO và schedulers
├── tests/                          # Bộ kiểm thử tự động (186 file *.test.ts)
│   ├── helpers/
│   │   └── db-test-guard.ts        # Guard yêu cầu RENTMATE_TEST_DATABASE_URL tách biệt
│   └── ...                         # 152 unit/HTTP test files + 34 *-db.integration.test.ts files
├── .env.example                    # Mẫu biến môi trường (không chứa bí mật thật)
├── .gitignore                      # Loại trừ node_modules, dist, .env khỏi Git
├── AGENTS.md                       # Quy tắc kỹ thuật & an toàn cho AI Coding Agents
├── CONTRIBUTING.md                 # Quy trình nhánh, Pull Request và review checklist
├── README.md                       # Tổng quan dự án, cài đặt và scripts
├── package.json                    # Khai báo dependencies và npm scripts
├── package-lock.json               # Khóa phiên bản dependency chính xác
└── tsconfig.json                   # Cấu hình TypeScript (CommonJS)
```

---

## 2. Trách nhiệm của từng thư mục

### 2.1. Thư mục `src/config/`
- **Mục đích:** Quản lý toàn bộ cấu hình và nạp biến môi trường cho máy chủ.
- **Hiện tại:** [src/config/env.ts](../src/config/env.ts) sử dụng `process.loadEnvFile()` của Node.js 24 để nạp file `.env` an toàn và export:
  - Hằng số: `PORT` (mặc định `5000`), `DATABASE_URL`.
  - Hàm cấu hình: `getTrustProxySetting()` (`TRUST_PROXY`), `getAllowedCorsOrigins()` (`CORS_ORIGINS`), `getFrontendResetPasswordUrl()` (`FRONTEND_RESET_PASSWORD_URL`), `getAiConfig()` (`GEMINI_API_KEY`, `GEMINI_MODEL`, `AI_TIMEOUT_MS`), và `getRetentionConfig()` (`POLICY_VERSION`, `KYC_REJECTED_RETENTION_DAYS`, `AUTH_ARTIFACT_RETENTION_DAYS`, `AI_MESSAGE_RETENTION_DAYS`, `RETENTION_JOB_INTERVAL_MS`).

### 2.2. Thư mục `src/infrastructure/`
- **Mục đích:** Đóng gói các kết nối kỹ thuật tới hạ tầng bên ngoài và tác vụ nền (CSDL, AI, lưu trữ file, email, scheduler, realtime).
- **6 thư mục con hiện tại:**
  - `ai/gemini.client.ts`: Client gọi Gemini REST API cho trợ lý AI.
  - `cloudinary/cloudinary.client.ts`: Khởi tạo Cloudinary client (cấu hình `secure: true`) phục vụ tải ảnh và signed authenticated URLs.
  - `database/prisma.ts`: Khởi tạo duy nhất một thể hiện `PrismaClient` singleton dùng chung toàn ứng dụng.
  - `database/check-connection.ts`: Script kiểm tra kết nối PostgreSQL bằng `SELECT 1` và tự động che giấu mật khẩu trong log lỗi.
  - `mail/email.service.ts`: Dịch vụ gửi email qua Nodemailer SMTP (luồng quên mật khẩu).
  - `scheduler/phase3-timers.ts`: Đăng ký và quản lý các bộ định thời/tác vụ nền định kỳ.
  - `socket/socket.server.ts`, `socket/socket.bootstrap.ts`: Khởi tạo Socket.IO server, xác thực kết nối realtime và quản lý room/ngắt kết nối theo `userId`.

### 2.3. Thư mục `src/common/`
- **Mục đích:** Chứa các thành phần dùng chung xuyên suốt mọi module trong Backend.
- **Cấu trúc thực tế:**
  ```text
  src/common/
  ├── constants/           # Hằng số nghiệp vụ, trạng thái và cấu hình dùng chung
  ├── errors/              # Lớp lỗi chuẩn hóa (api-error.ts)
  ├── middleware/          # error-handler.ts, rate-limit.middleware.ts, require-role.ts
  ├── utils/               # audit-log, billing, cloudinary, notification, pii-crypto, realtime-emitter, roommate-group-lock
  ├── ownership.ts         # Kiểm tra quyền sở hữu tài nguyên
  ├── require-auth.ts      # Middleware xác thực JWT & gán claim tokenVersion vào res.locals.tokenVersion (đối chiếu thu hồi với DB chạy ở middleware/require-role.ts, và socket.server.ts cho Socket.IO)
  └── require-role.ts      # Middleware phân quyền vai trò
  ```

### 2.4. Thư mục `src/modules/` (Trọng tâm nghiệp vụ)
- **Mục đích:** Chứa **27 module nghiệp vụ** tự đóng gói theo mô hình Modular Monolith:
  `admin`, `admin-dashboard`, `ai`, `amenities`, `auth`, `complaints`, `contract-renewals`, `contracts`, `conversations`, `deposits`, `invoice-payments`, `invoices`, `landlord-dashboard`, `landlord-verifications`, `liquidations`, `media`, `notifications`, `privacy`, `properties`, `rental-requests`, `repair-tickets`, `residence-reports`, `residents`, `roommates`, `rooms`, `users`, `viewing-appointments`.
  - Lưu ý: module `privacy` hiện chứa `retention.service.ts` xử lý dọn dẹp dữ liệu hết hạn theo NĐ 13/2023 (hồ sơ KYC bị từ chối, refresh sessions, password reset tokens, tin nhắn AI); các endpoint xuất dữ liệu (`GET /api/v1/users/me/export`) và xóa/ẩn danh tài khoản (`DELETE /api/v1/users/me`) nằm tại module `users`.
- **Cấu trúc tiêu biểu của một module chuẩn:**
  ```text
  src/modules/rooms/
  ├── rooms.routes.ts          # Định nghĩa endpoint Express
  ├── rooms.controller.ts      # Tiếp nhận HTTP request, validate tham số, gọi service và trả response
  ├── rooms.service.ts         # Xử lý Business Logic, kiểm tra luật nghiệp vụ, gọi Prisma
  ├── rooms.repository.ts      # (Tùy chọn) Chỉ tạo khi cần truy vấn SQL thô hoặc filter phức tạp
  └── dto/ hoặc types/         # Khai báo kiểu request body, query params và response schema
  ```

### 2.5. Thư mục `prisma/`
- **Mục đích:** Quản lý toàn bộ cấu trúc dữ liệu, lịch sử migration, dữ liệu seed và scripts backfill.
- **Nội dung:**
  - `schema.prisma`: Khai báo **42 Prisma models**, các quan hệ khóa ngoại, indexes và ràng buộc CSDL.
  - `migrations/`: **20 thư mục migration SQL** đã kiểm toán (mới nhất: `20270102100000_add_viewing_pending_unique_and_hot_indexes`).
  - **5 file `seed*.ts`:** `seed.ts`, `seed.catalog.ts`, `seed.helpers.ts`, `seed.landlord-admin-demo.ts`, `seed.tenant-demo.ts`. *(Lưu ý: `prisma/seed.helpers.ts` dòng 264 tạo URL ảnh mẫu qua `placehold.co`, nên cần kết nối internet để hiển thị ảnh placeholder.)*
  - `scripts/`: `backfill-pii-encryption.ts` (mã hóa CCCD dữ liệu cũ) và `migrate-cloudinary-public-to-auth.ts` (chuyển ảnh nhạy cảm sang delivery type `authenticated`).

### 2.6. Thư mục `tests/`
- **Mục đích:** Chứa toàn bộ **186 file kiểm thử tự động** (`*.test.ts`), được điều phối bởi [scripts/run-tests.ts](../scripts/run-tests.ts) theo 2 chế độ:
  - **Unit / HTTP tests (`npm test` hoặc `npm run test:unit`):** 152 file không kết thúc bằng `-db.integration.test.ts`; chạy hoàn toàn không chạm database thật.
  - **DB Integration tests (`npm run test:integration`):** 34 file `*-db.integration.test.ts`; được bảo vệ bởi [tests/helpers/db-test-guard.ts](../tests/helpers/db-test-guard.ts), bắt buộc có `RENTMATE_TEST_DATABASE_URL` riêng (tên database chứa `'test'`, từ chối `rentmate_dev`, `*_dev`, `*_prod`, `*_staging`, và phải khớp chính xác `DATABASE_URL`).

---

## 3. Quy chuẩn phân tầng Lightweight Layered Architecture

Hệ thống áp dụng mô hình phân tầng nhẹ nhằm giữ code tinh gọn và tránh over-engineering:

```
[Client Request]
       │
       ▼
[Router] (modules/*.routes.ts)
  - Định nghĩa đường dẫn và HTTP method.
  - Gắn các middleware kiểm tra quyền (Auth Guard, Role Check).
       │
       ▼
[Controller] (modules/*.controller.ts)
  - Đọc request (body, query, params).
  - Kiểm tra tính hợp lệ cơ bản của dữ liệu (validation).
  - Gọi Service tương ứng để thực hiện nghiệp vụ.
  - Trả về mã HTTP status (200, 201, 400, 404...) và dữ liệu JSON.
  - Tuyệt đối KHÔNG viết Business Logic hoặc truy vấn database tại Controller.
       │
       ▼
[Service] (modules/*.service.ts)
  - Chứa TOÀN BỘ Business Logic và quy tắc nghiệp vụ của Use Case.
  - Kiểm tra điều kiện (ví dụ: phòng đã được thuê chưa, cọc có đủ không).
  - Quản lý Database Transaction khi một hành động cần ghi nhiều bảng.
  - Gọi trực tiếp Prisma Client (hoặc Repository nếu có).
       │
       ▼
[Prisma Client / Database] (src/infrastructure/database/prisma.ts)
  - Thực thi truy vấn với PostgreSQL và trả dữ liệu về Service.
```

> [!NOTE]
> **Về Repository Layer:**
> Trong mô hình này, **Repository Layer KHÔNG phải là lớp bắt buộc cho mọi module**. Với các thao tác truy vấn CRUD thông thường, Service được phép gọi trực tiếp `prisma.<model>.<action>()` để code ngắn gọn, rõ ràng. Repository chỉ nên tạo khi có các truy vấn SQL thô (`$queryRaw`) hoặc biểu thức lọc quá phức tạp cần được tái sử dụng ở nhiều nơi.

---

## 4. Hướng dẫn bổ sung một Module mới

Khi bắt đầu xây dựng một Use Case hoặc chức năng mới (ví dụ module quản lý phòng trọ: `rooms`):

1. Tạo thư mục `src/modules/rooms/`.
2. Tạo file định kiểu đầu vào `src/modules/rooms/dto/create-room.dto.ts`.
3. Tạo file `src/modules/rooms/rooms.service.ts` triển khai các phương thức nghiệp vụ (`createRoom`, `getRoomsByLandlord`...).
4. Tạo file `src/modules/rooms/rooms.controller.ts` xử lý tiếp nhận request và gọi Service.
5. Tạo file `src/modules/rooms/rooms.routes.ts` khai báo các router endpoint.
6. Đăng ký router mới vào ứng dụng Express tại file [src/app.ts](../src/app.ts) (ví dụ: `app.use('/api/rooms', roomRoutes);`).

---

## 5. Quy tắc Import & Tránh phụ thuộc vòng (Circular Dependencies)

Để giữ Backend chạy ổn định trên nền tảng CommonJS và tránh lỗi tham chiếu vòng (`undefined` lúc runtime):

1. **Chiều phụ thuộc phân tầng (Strict Top-Down Dependency):**
   ```
   src/server.ts ──► src/app.ts ──► src/modules/ ──► src/common/ & src/infrastructure/
   ```
   - `server.ts` import `app.ts`.
   - `app.ts` import các `routes` từ `modules/`.
   - `routes` import `controller`.
   - `controller` import `service`.
   - `service` import `prisma` từ `infrastructure/database/prisma.ts`.
   - Tầng dưới tuyệt đối **không import ngược** lên tầng trên.
2. **Quy tắc giữa các Modules:**
   - Hạn chế tối đa việc Module A import Service của Module B.
   - Nếu hai module cần chia sẻ logic chung (ví dụ tạo thông báo, ghi audit log), hãy đặt logic đó vào `common/` hoặc gọi thông qua một Shared Service được thiết kế riêng.
