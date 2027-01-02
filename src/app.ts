import { randomUUID } from 'node:crypto';
import express, { type Request, type Response } from 'express';
import helmet from 'helmet';

import { errorHandler } from './common/middleware/error-handler';
import { getAllowedCorsOrigins, getTrustProxySetting } from './config/env';

import { adminRouter } from './modules/admin/admin.routes';
import { adminDashboardRouter } from './modules/admin-dashboard/admin-dashboard.routes';
import { landlordDashboardRouter } from './modules/landlord-dashboard/landlord-dashboard.routes';
import { aiRouter } from './modules/ai/ai.routes';
import { amenityRouter } from './modules/amenities/amenity.routes';
import { authRoutes } from './modules/auth/auth.routes';
import { complaintRouter } from './modules/complaints/complaint.routes';
import { contractRouter } from './modules/contracts/contract.routes';
import { contractRenewalRouter } from './modules/contract-renewals/contract-renewal.routes';
import { conversationRouter } from './modules/conversations';
import { depositRouter } from './modules/deposits/deposit.routes';
import { invoiceRouter } from './modules/invoices/invoice.routes';
import { invoicePaymentRouter } from './modules/invoice-payments/invoice-payment.routes';
import { landlordVerificationRouter } from './modules/landlord-verifications/landlord-verification.routes';
import { liquidationRouter } from './modules/liquidations/liquidation.routes';
import { notificationRouter } from './modules/notifications/notification.routes';
import { propertyRouter } from './modules/properties/property.routes';
import { rentalRequestRouter } from './modules/rental-requests/rental-request.routes';
import { repairTicketRouter } from './modules/repair-tickets/repair-ticket.routes';
import { residenceReportRouter } from './modules/residence-reports/residence-report.routes';
import { residentRouter } from './modules/residents/resident.routes';
import { roomRouter } from './modules/rooms/room.routes';
import { roommateRouter } from './modules/roommates';
import { usersRoutes } from './modules/users/users.routes';
import { viewingAppointmentRouter } from './modules/viewing-appointments/viewing-appointment.routes';

export const app = express();

app.disable('x-powered-by');
app.set('trust proxy', getTrustProxySetting());
app.use(
  helmet({
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'none'"],
        frameAncestors: ["'none'"],
      },
    },
    crossOriginResourcePolicy: { policy: 'cross-origin' },
    hsts: process.env.NODE_ENV === 'production' ? undefined : false,
    referrerPolicy: { policy: 'no-referrer' },
    frameguard: { action: 'deny' },
  }),
);

app.use((req, res, next) => {
  const origin = req.header('Origin');
  if (origin) {
    res.vary('Origin');
    const allowedOrigins = getAllowedCorsOrigins();

    if (allowedOrigins.has(origin)) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Access-Control-Allow-Credentials', 'true');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-Requested-With');
      res.setHeader('Access-Control-Expose-Headers', 'Retry-After');

      if (req.header('Access-Control-Request-Private-Network') === 'true') {
        res.setHeader('Access-Control-Allow-Private-Network', 'true');
      }
    }
  }

  if (req.method === 'OPTIONS') {
    res.status(204).end();
    return;
  }
  next();
});

app.use(express.json());
app.use('/api/v1', (_req, res, next) => {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Pragma', 'no-cache');
  next();
});
app.use('/api/v1/auth', authRoutes);
app.use('/api/v1/users', usersRoutes);

app.get('/health', (_req: Request, res: Response) => {
  res.status(200).json({
    status: 'ok',
    service: 'rentmate-backend',
  });
});

// Phân hệ Room Discovery (SEARCH-01 & SEARCH-02)
app.use(amenityRouter);
app.use(roomRouter);

// Phân hệ Quản lý & Chi tiết Khu trọ (BE-P2-01)
app.use(propertyRouter);

// Phân hệ Quản lý Lịch hẹn Xem phòng (BE-P2-05)
app.use(viewingAppointmentRouter);
// Phân hệ Yêu cầu thuê phòng (BE-P2-06 / Issue #19)
app.use(rentalRequestRouter);
app.use(contractRouter);
app.use(contractRenewalRouter);
app.use(depositRouter);
app.use(invoiceRouter);
app.use(invoicePaymentRouter);
app.use(liquidationRouter);
app.use(residenceReportRouter);
app.use(residentRouter);

// Phân hệ Thông báo In-App (BE-P3-07 / Issue #36)
app.use(notificationRouter);

// Phân hệ Sự cố / Sửa chữa & Nghiệm thu (BE-P3-09 / Issue #38)
app.use(repairTicketRouter);
app.use(complaintRouter);
app.use(adminDashboardRouter);
app.use(landlordDashboardRouter);
app.use(adminRouter);

// Phân hệ Xác minh Chủ trọ (BE-P3-03 / Issue #32)
app.use(landlordVerificationRouter);
app.use(roommateRouter);
app.use(conversationRouter);
app.use('/api/v1/ai', aiRouter);

// JSON 404 catch-all for unmatched routes
app.use((_req, res) => {
  res.status(404).json({
    success: false,
    code: 'NOT_FOUND',
    message: 'Không tìm thấy đường dẫn API',
    traceId: randomUUID(),
  });
});

// Global Error Handler Middleware
app.use(errorHandler);
