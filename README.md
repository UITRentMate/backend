# RentMate — Backend

> Dịch vụ API máy chủ & cơ sở dữ liệu cho **RentMate** — nền tảng quản lý và cho thuê phòng trọ thông minh dành cho **Người thuê**, **Chủ trọ** và **Quản trị viên**.

- **Môn học:** SE100 — Phát triển phần mềm hướng đối tượng (Trường Đại học Công nghệ Thông tin — UIT, ĐHQG TP.HCM)
- **Nhóm thực hiện:** Nhóm 15 (3 Frontend, 2 Backend)
- **Repo đồng hành:** [UITRentMate/frontend](https://github.com/UITRentMate/frontend)

---

## Mục lục

1. [Tổng quan](#1-tổng-quan)
2. [Tính năng chính](#2-tính-năng-chính)
3. [Công nghệ sử dụng](#3-công-nghệ-sử-dụng)
4. [Bắt đầu nhanh (Getting Started)](#4-bắt-đầu-nhanh-getting-started)
5. [Cách sử dụng & Scripts](#5-cách-sử-dụng--scripts)
6. [Cấu trúc thư mục](#6-cấu-trúc-thư-mục)
7. [Kiểm thử (Testing)](#7-kiểm-thử-testing)
8. [Định hướng phát triển (Roadmap)](#8-định-hướng-phát-triển-roadmap)
9. [Quy tắc đóng góp](#9-quy-tắc-đóng-góp)
10. [Giấy phép & Bản quyền](#10-giấy-phép--bản-quyền)

---

## 1. Tổng quan

**RentMate Backend** cung cấp hệ thống RESTful API, kênh WebSocket realtime, xử lý giao dịch tài chính có kiểm soát khóa hàng (row-level locking), quản lý cư trú, hóa đơn điện nước, khiếu nại, tìm bạn ở ghép và trợ lý AI tích hợp Gemini function calling cho toàn bộ nền tảng RentMate.

---

## 2. Tính năng chính

- **Xác thực & Tài khoản (`auth`, `users`, `landlord-verifications`):** Đăng ký, đăng nhập JWT kèm `role` claim (`ACCESS_TTL_SECONDS = 15m`), thu hồi phiên theo `tokenVersion`, refresh token xoay vòng trong HttpOnly Cookie (`SameSite=Lax`), quên/đặt lại mật khẩu qua SMTP, HTTP security headers với `helmet`, hồ sơ cá nhân, mã hóa CCCD/CMND (AES-256-GCM + blind index HMAC-SHA256) và quy trình xét duyệt KYC chủ trọ (signed authenticated Cloudinary URLs).
- **Quyền riêng tư & Tuân thủ dữ liệu (`privacy`, `users`):** Quản lý phiên bản chính sách đồng ý theo **NĐ 13/2023**, tác vụ dọn dẹp dữ liệu hết hạn định kỳ (retention cron trong `src/modules/privacy/retention.service.ts`), xuất dữ liệu cá nhân (`GET /api/v1/users/me/export`) và xóa/ẩn danh tài khoản (`DELETE /api/v1/users/me` → `accountStatus: 'DELETED'`).
- **Khu trọ, Phòng & Khám phá (`properties`, `rooms`, `amenities`, `media`):** Quản lý khu trọ có tọa độ `latitude`/`longitude`, lọc phòng theo bounding box (`bbox`), tải ảnh qua Cloudinary, tiện ích và phí dịch vụ.
- **Lịch hẹn, Yêu cầu thuê & Hợp đồng (`viewing-appointments`, `rental-requests`, `contracts`, `deposits`, `residents`):** Đặt lịch xem (nội bộ & khách vãng lai), giữ chỗ chống trùng lặp, biên nhận đặt cọc, bàn giao chỉ số đầu kỳ (E0/W0), quản lý người ở cùng & lời mời.
- **Điện nước, Hóa đơn & Công nợ (`invoices`, `invoice-payments`):** Ghi chỉ số điện nước, phát hành hóa đơn hàng tháng / điều chỉnh / thanh lý, chiếu trạng thái `OVERDUE` & phí phạt trễ hạn động theo ngày UTC+7, đối soát chứng từ thanh toán từng phần và nhắc nợ.
- **Gia hạn, Trả phòng & Thanh lý (`contract-renewals`, `liquidations`, `residence-reports`):** Yêu cầu gia hạn (truy ngược chuỗi `renewedFromId`), thông báo trả phòng, bảng thanh lý / đơn phương thanh lý và xuất báo cáo tạm trú **CT01** (ExcelJS).
- **Sự cố & Khiếu nại (`repair-tickets`, `complaints`):** Phiếu sửa chữa kèm ảnh đính kèm, leo thang khiếu nại, bổ sung bằng chứng và đối chiếu kết quả.
- **Ở ghép & Nhóm ở ghép (`roommates`):** Hồ sơ tiêu chí, chấm điểm tương thích, kết nối, lập nhóm tìm phòng chung.
- **Trò chuyện & Thông báo realtime (`conversations`, `notifications`):** Socket.IO cho tin nhắn, trạng thái đang gõ, đánh dấu đã đọc và thông báo tức thời; hỗ trợ hội thoại hỏi thuê phòng (`ROOM_INQUIRY`).
- **Trợ lý AI (`ai`):** Kết nối Gemini REST API hỗ trợ function calling, SSE streaming và lưu lịch sử hội thoại.
- **Quản trị & Dashboard (`admin`, `admin-dashboard`, `landlord-dashboard`):** Thống kê tổng quan, khóa/mở tài khoản & tin đăng, cảnh báo công nợ xấu và nhật ký kiểm toán bất biến (Audit Logs).

---

## 3. Công nghệ sử dụng

| Thành phần | Công nghệ / Thư viện | Phiên bản (`package.json`) |
| :--- | :--- | :---: |
| **Runtime** | [Node.js](https://nodejs.org/) | `>= 24.x` |
| **Web Framework** | [Express](https://expressjs.com/) | `^5.3.0` |
| **Ngôn ngữ** | [TypeScript](https://www.typescriptlang.org/) (CommonJS) | `~5.8.0` |
| **ORM & Database** | [Prisma ORM](https://www.prisma.io/) · [PostgreSQL](https://www.postgresql.org/) | `6.19.3` · `16–18.x` |
| **Realtime** | [Socket.IO](https://socket.io/) | `^4.8.4` |
| **Validation & Security** | Zod · bcrypt · jsonwebtoken · helmet | `^4.6.7` · `^6.0.0` · `^9.0.3` · `^9.0.0` |
| **Dịch vụ tích hợp** | Cloudinary · Multer · Nodemailer · ExcelJS · Gemini API | Xem `package.json` |
| **Dev Execution** | tsx | `^4.23.15` |

> **Lưu ý kiểu dữ liệu Nodemailer:** `@types/nodemailer` (`^8.0.2`) là bản mới nhất đã xuất bản trên npm/DefinitelyTyped tương thích với `nodemailer` (`^10.6.1`, vốn không kèm sẵn type definitions); cả `npm run typecheck` và `npm run build` đều chạy pass sạch.

---

## 4. Bắt đầu nhanh (Getting Started)

### Điều kiện tiên quyết
- **Node.js** `>= 24.0.0` (khuyến nghị v24.x LTS) và **npm** `>= 10.0.0`.
- **PostgreSQL** `16.x`–`18.x` đang chạy cục bộ.

### Các bước cài đặt

```bash
# 1. Clone mã nguồn
git clone https://github.com/UITRentMate/backend.git
cd backend

# 2. Cài đặt dependencies đúng phiên bản lockfile
npm ci

# 3. Tạo file biến môi trường cục bộ
cp .env.example .env
# Windows PowerShell:
# Copy-Item .env.example .env

# 4. Tạo database trống trên PostgreSQL:
#    CREATE DATABASE rentmate_dev;

# 5. Sinh Prisma Client và áp dụng migrations an toàn
npx prisma generate
npx prisma migrate deploy

# 6. Kiểm tra kết nối CSDL
npm run db:check

# 7. (Tùy chọn) Seed dữ liệu mẫu phát triển
#    Đặt SEED_DEFAULT_PASSWORD (>= 8 ký tự) trong môi trường rồi chạy:
npm run db:seed

# 8. Khởi chạy development server
npm run dev
```

### Biến môi trường (`.env`)

Tham khảo mẫu đầy đủ tại [.env.example](.env.example):

| Nhóm | Biến chính | Ghi chú |
| :--- | :--- | :--- |
| **Server & CORS** | `PORT`, `CORS_ORIGINS`, `TRUST_PROXY` | Mặc định `5000`; liệt kê origin FE chính xác (phân cách dấu phẩy); `TRUST_PROXY` cấu hình Express `trust proxy` (`false`, `true`, số hop hoặc subnet) |
| **Database** | `DATABASE_URL` | Chuỗi kết nối PostgreSQL tới `rentmate_dev` |
| **Auth** | `JWT_SECRET` | Chuỗi bí mật ngẫu nhiên tối thiểu 32 ký tự |
| **Mã hóa PII** | `PII_ENCRYPTION_KEY`, `PII_HMAC_KEY` | Khóa 32 bytes (64 ký tự hex hoặc base64) cho mã hóa AES-256-GCM và blind index HMAC-SHA256 số CCCD/CMND; tạo bằng `npm run pii:keygen` |
| **Media** | `CLOUDINARY_CLOUD_NAME`, `CLOUDINARY_API_KEY`, `CLOUDINARY_API_SECRET`, `CLOUDINARY_SIGNED_URL_TTL_SECONDS` | Lưu trữ ảnh phòng, biên nhận, sự cố; `CLOUDINARY_SIGNED_URL_TTL_SECONDS` (mặc định `600` giây) giới hạn thời hạn signed authenticated URLs |
| **Email (SMTP)** | `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASS`, `SMTP_FROM`, `FRONTEND_RESET_PASSWORD_URL` | Gửi email đặt lại mật khẩu |
| **AI Assistant** | `GEMINI_API_KEY`, `GEMINI_MODEL`, `AI_TIMEOUT_MS` | Tích hợp Gemini REST API |
| **Quyền riêng tư (NĐ 13/2023)** | `POLICY_VERSION`, `KYC_REJECTED_RETENTION_DAYS`, `AUTH_ARTIFACT_RETENTION_DAYS`, `AI_MESSAGE_RETENTION_DAYS`, `RETENTION_JOB_INTERVAL_MS` | Phiên bản chính sách & vòng đời lưu trữ dữ liệu (mặc định: `2026-12-v1`, `7`, `7`, `90` ngày, `86400000` ms) |
| **Seed** | `SEED_DEFAULT_PASSWORD` | Mật khẩu mặc định cho `npm run db:seed` (`>= 8` ký tự) |
| **Integration Test DB** | `RENTMATE_TEST_DATABASE_URL` | Chỉ dùng cho `npm run test:integration`; tên database phải chứa `'test'`, từ chối `rentmate_dev`, và phải khớp chính xác `DATABASE_URL` |

> **Quy tắc an toàn Migration & Bảo mật:**
> - **Tuyệt đối không commit file `.env`** hay bất kỳ khóa bí mật/mật khẩu thật nào lên Git.
> - Chỉ dùng `npx prisma migrate deploy` để áp dụng migration; **không** chạy `npx prisma db push` hoặc `npx prisma migrate reset` trên CSDL dùng chung.

---

## 5. Cách sử dụng & Scripts

| Lệnh | Mục đích |
| :--- | :--- |
| `npm run dev` | Chạy Express server với hot-reload (`tsx watch src/server.ts`) |
| `npm run typecheck` | Kiểm tra kiểu tĩnh TypeScript (`tsc --noEmit`) |
| `npm run build` | Sinh Prisma Client (`prebuild`) và biên dịch sang `dist/` (`tsc`) |
| `npm start` | Chạy bản production từ `dist/server.js` |
| `npm run db:check` | Kiểm tra kết nối PostgreSQL bằng truy vấn `SELECT 1` |
| `npm run db:seed` | Nạp dữ liệu mẫu idempotent (yêu cầu `SEED_DEFAULT_PASSWORD`) |
| `npm run pii:keygen` | Sinh cặp khóa ngẫu nhiên 32 bytes cho `PII_ENCRYPTION_KEY` và `PII_HMAC_KEY` |
| `npm test` | Chạy unit & HTTP tests (alias của `npm run test:unit`, an toàn không chạm DB dev) |
| `npm run test:unit` | Chạy unit & HTTP tests qua `tsx scripts/run-tests.ts unit` (loại trừ `*-db.integration.test.ts`) |
| `npm run test:integration` | Chạy DB integration tests qua `tsx scripts/run-tests.ts integration` (yêu cầu `RENTMATE_TEST_DATABASE_URL`) |

### Kiểm tra sức khỏe máy chủ

```http
GET http://localhost:5000/health
```

Phản hồi `200 OK`:

```json
{
  "status": "ok",
  "service": "rentmate-backend"
}
```

---

## 6. Cấu trúc thư mục

Áp dụng kiến trúc **Modular Monolith kết hợp Lightweight Layered Architecture**:

```text
backend/
├── prisma/
│   ├── migrations/         # 20 migration đã kiểm toán (mới nhất: 20270102100000_add_viewing_pending_unique_and_hot_indexes)
│   ├── schema.prisma       # Định nghĩa 42 models, quan hệ và ràng buộc CSDL
│   ├── seed.ts             # Entrypoint nạp dữ liệu mẫu idempotent (tự nạp `.env`, kiểm tra khóa PII)
│   ├── seed.catalog.ts     # Dữ liệu khu trọ & phòng mẫu
│   ├── seed.helpers.ts     # Helpers (mã hóa CCCD idempotent, kiểm tra an toàn; dùng `placehold.co` cho ảnh placeholder và `randomuser.me` cho ảnh chân dung avatar seed — cần internet để hiển thị)
│   ├── seed.tenant-demo.ts # Kịch bản dữ liệu demo đầy đủ luồng Người thuê
│   ├── seed.landlord-admin-demo.ts # Kịch bản dữ liệu demo đầy đủ luồng Chủ trọ & Admin
│   └── scripts/            # Scripts backfill/migrate dữ liệu (`backfill-pii-encryption.ts`, `migrate-cloudinary-public-to-auth.ts`)
├── scripts/                # Tiện ích CLI (`run-tests.ts`, `pii-keygen.ts`, `manual-auth-smoke.ts`)
├── src/
│   ├── common/             # Hằng số, lỗi, middleware và tiện ích dùng chung
│   ├── config/             # Nạp và kiểm tra biến môi trường (`env.ts`)
│   ├── infrastructure/     # 6 thư mục hạ tầng: `ai`, `cloudinary`, `database`, `mail`, `scheduler`, `socket`
│   ├── modules/            # 27 module nghiệp vụ tự đóng gói (gồm `privacy`, `auth`, `rooms`, `contracts`, `invoices`, `ai`...)
│   ├── app.ts              # Khởi tạo ứng dụng Express & middlewares (`helmet`, CORS...)
│   └── server.ts           # Entrypoint HTTP server & Socket.IO
├── tests/                  # Unit/HTTP tests (`*.test.ts`) và DB integration tests (`*-db.integration.test.ts`)
├── docs/                   # Tài liệu kiến trúc & hợp đồng API
├── .env.example            # Mẫu cấu hình môi trường
├── package.json            # Dependencies và npm scripts
└── tsconfig.json           # Cấu hình biên dịch TypeScript
```

Chi tiết phân tầng và quy ước mở rộng module xem tại [docs/folder_structure.md](docs/folder_structure.md).

---

## 7. Kiểm thử (Testing)

### Unit & HTTP tests (không chạm DB thật)

Chạy kiểm tra kiểu và bộ kiểm thử unit/HTTP trước khi mở Pull Request:

```bash
npm run typecheck
npm test        # tương đương: npm run test:unit
```

`npm test` chỉ chạy các file không kết thúc bằng `-db.integration.test.ts` (qua `scripts/run-tests.ts unit`), không yêu cầu PostgreSQL đang chạy và an toàn tuyệt đối với database dev.

### DB Integration tests (yêu cầu DB test tách biệt)

```bash
npm run test:integration
```

Chạy các file `*-db.integration.test.ts` qua `scripts/run-tests.ts integration`. Guard tại [tests/helpers/db-test-guard.ts](tests/helpers/db-test-guard.ts) bắt buộc cấu hình `RENTMATE_TEST_DATABASE_URL` riêng có tên database chứa `'test'`, từ chối `rentmate_dev` (`*_dev`, `*_prod`, `*_staging`), và phải khớp chính xác `DATABASE_URL` đã áp dụng đủ migrations.

---

## 8. Định hướng phát triển (Roadmap)

- Bổ sung API quản lý danh sách phòng yêu thích (favorites) để đồng bộ đa thiết bị.

---

## 9. Quy tắc đóng góp

- Quy trình nhánh, Pull Request và review checklist: xem [CONTRIBUTING.md](CONTRIBUTING.md).
- Quy tắc làm việc cho AI Coding Assistants: xem [AGENTS.md](AGENTS.md).

---

## 10. Giấy phép & Bản quyền

Dự án phục vụ mục đích học tập cho môn **SE100 — Phát triển phần mềm hướng đối tượng** (UIT — ĐHQG TP.HCM), **Nhóm 15**. Vui lòng liên hệ nhóm trước khi sử dụng cho mục đích thương mại.
