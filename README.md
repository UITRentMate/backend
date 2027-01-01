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

- **Xác thực & Tài khoản (`auth`, `users`, `landlord-verifications`):** Đăng ký, đăng nhập JWT kèm `role` claim, refresh token xoay vòng trong HttpOnly Cookie (`SameSite=Lax`), quên/đặt lại mật khẩu qua SMTP, hồ sơ cá nhân và quy trình xét duyệt KYC chủ trọ.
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
| **Validation & Security** | Zod · bcrypt · jsonwebtoken | `^4.6.7` · `^6.0.0` · `^9.0.3` |
| **Dịch vụ tích hợp** | Cloudinary · Multer · Nodemailer · ExcelJS · Gemini API | Xem `package.json` |
| **Dev Execution** | tsx | `^4.23.15` |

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
| **Server & CORS** | `PORT`, `CORS_ORIGINS` | Mặc định `5000`; liệt kê origin FE chính xác (phân cách dấu phẩy) |
| **Database** | `DATABASE_URL` | Chuỗi kết nối PostgreSQL tới `rentmate_dev` |
| **Auth** | `JWT_SECRET` | Chuỗi bí mật ngẫu nhiên tối thiểu 32 ký tự |
| **Media** | `CLOUDINARY_CLOUD_NAME`, `CLOUDINARY_API_KEY`, `CLOUDINARY_API_SECRET` | Lưu trữ ảnh phòng, biên nhận, sự cố |
| **Email (SMTP)** | `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASS`, `SMTP_FROM`, `FRONTEND_RESET_PASSWORD_URL` | Gửi email đặt lại mật khẩu |
| **AI Assistant** | `GEMINI_API_KEY`, `GEMINI_MODEL`, `AI_TIMEOUT_MS` | Tích hợp Gemini REST API |
| **Seed** | `SEED_DEFAULT_PASSWORD` | Mật khẩu mặc định cho `npm run db:seed` (`>= 8` ký tự) |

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
| `npm test` | Chạy bộ kiểm thử tự động (`tsx --test tests/**/*.test.ts tests/*.test.ts`) |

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
│   ├── migrations/         # Lịch sử migration đã kiểm toán
│   ├── schema.prisma       # Định nghĩa models, quan hệ và ràng buộc CSDL
│   ├── seed.ts             # Entrypoint nạp dữ liệu mẫu idempotent (tự nạp `.env`, kiểm tra khóa PII)
│   ├── seed.catalog.ts     # Dữ liệu khu trọ & phòng mẫu
│   ├── seed.helpers.ts     # Helpers (bao gồm mã hóa CCCD idempotent) và kiểm tra an toàn cho seed
│   ├── seed.tenant-demo.ts # Kịch bản dữ liệu demo đầy đủ luồng Người thuê
│   ├── seed.landlord-admin-demo.ts # Kịch bản dữ liệu demo đầy đủ luồng Chủ trọ & Admin
│   └── scripts/            # Scripts backfill/migrate dữ liệu (`--dry-run` mặc định)
├── scripts/                # Tiện ích CLI (ví dụ `pii-keygen.ts` cho `npm run pii:keygen`)
├── src/
│   ├── common/             # Hằng số, lỗi, middleware và tiện ích dùng chung
│   ├── config/             # Nạp và kiểm tra biến môi trường (`env.ts`)
│   ├── infrastructure/     # Kết nối PostgreSQL / Prisma Client
│   ├── modules/            # 26 module nghiệp vụ tự đóng gói (auth, rooms, contracts, invoices, ai...)
│   ├── app.ts              # Khởi tạo ứng dụng Express & middlewares
│   └── server.ts           # Entrypoint HTTP server & Socket.IO
├── tests/                  # Unit, HTTP và integration tests
├── docs/                   # Tài liệu kiến trúc & hợp đồng API
├── .env.example            # Mẫu cấu hình môi trường
├── package.json            # Dependencies và npm scripts
└── tsconfig.json           # Cấu hình biên dịch TypeScript
```

Chi tiết phân tầng và quy ước mở rộng module xem tại [docs/folder_structure.md](docs/folder_structure.md).

---

## 7. Kiểm thử (Testing)

Chạy kiểm tra kiểu và bộ kiểm thử tự động trước khi mở Pull Request:

```bash
npm run typecheck
npm test
```

*(Các test tích hợp DB sẽ yêu cầu PostgreSQL cục bộ đang chạy và đã áp dụng đủ migrations.)*

---

## 8. Định hướng phát triển (Roadmap)

- Bổ sung `newContractId` trong `RenewalRequestDTO` để giữ liên kết tới hợp đồng gia hạn mới sau khi tải lại trang.
- Đồng bộ `lateFee` lưu trong DB khi chốt/đóng hợp đồng thanh lý và tách helper tính công nợ dùng chung.
- Bổ sung API quản lý danh sách phòng yêu thích (favorites) để đồng bộ đa thiết bị.

---

## 9. Quy tắc đóng góp

- Quy trình nhánh, Pull Request và review checklist: xem [CONTRIBUTING.md](CONTRIBUTING.md).
- Quy tắc làm việc cho AI Coding Assistants: xem [AGENTS.md](AGENTS.md).

---

## 10. Giấy phép & Bản quyền

Dự án phục vụ mục đích học tập cho môn **SE100 — Phát triển phần mềm hướng đối tượng** (UIT — ĐHQG TP.HCM), **Nhóm 15**. Vui lòng liên hệ nhóm trước khi sử dụng cho mục đích thương mại.
