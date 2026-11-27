import { Router } from 'express';
import { requireActiveUser } from '../../common/middleware/require-role';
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
