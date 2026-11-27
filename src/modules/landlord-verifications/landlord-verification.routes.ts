import { Router } from 'express';
import { requireActiveUser, requireRole } from '../../common/middleware/require-role';
import { LandlordVerificationController } from './landlord-verification.controller';
import { uploadLandlordVerificationDocuments } from './landlord-verification.middleware';

export const landlordVerificationRouter = Router();

// LAND-01: Nộp hồ sơ xác minh Chủ trọ (3 ảnh tài liệu pháp lý)
landlordVerificationRouter.post(
  '/api/v1/landlord-verifications',
  requireActiveUser(),
  uploadLandlordVerificationDocuments,
  LandlordVerificationController.submit,
);

// LAND-02: Xem lịch sử nộp hồ sơ xác minh Chủ trọ của bản thân
landlordVerificationRouter.get(
  '/api/v1/landlord-verifications/me',
  requireActiveUser(),
  LandlordVerificationController.getMyHistory,
);

// LAND-04: Admin xem danh sách hồ sơ xác minh Chủ trọ
landlordVerificationRouter.get(
  '/api/v1/admin/landlord-verifications',
  requireRole('ADMIN'),
  LandlordVerificationController.listAdmin,
);

// LAND-05: Admin xem chi tiết hồ sơ xác minh Chủ trọ
landlordVerificationRouter.get(
  '/api/v1/admin/landlord-verifications/:applicationId',
  requireRole('ADMIN'),
  LandlordVerificationController.getAdminDetail,
);
