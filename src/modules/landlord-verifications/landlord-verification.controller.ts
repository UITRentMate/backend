import type { NextFunction, Request, Response } from 'express';
import { ApiError } from '../../common/errors/api-error';
import { LandlordVerificationService } from './landlord-verification.service';
import {
  extractAndValidateVerificationFiles,
  parseKycConsentField,
  validateAdminVerificationListQuery,
  validateApplicationId,
  validateRejectApplicationBody,
} from './landlord-verification.validation';

function requireCurrentUserId(res: Response): string {
  const userId = res.locals.currentUser?.id ?? res.locals.userId;
  if (!userId) {
    throw new ApiError(
      401,
      'UNAUTHORIZED',
      'Tài khoản không tồn tại hoặc phiên đăng nhập không hợp lệ',
    );
  }
  return userId;
}

export class LandlordVerificationController {
  public static async submit(
    req: Request,
    res: Response,
    next: NextFunction,
  ): Promise<void> {
    try {
      const userId = requireCurrentUserId(res);
      parseKycConsentField(req.body);
      const files =
        res.locals.verificationFiles ?? extractAndValidateVerificationFiles(req.files);
      const result = await LandlordVerificationService.submitLandlordVerification(userId, files);
      res.status(201).json(result);
    } catch (error) {
      next(error);
    }
  }

  public static async getMyHistory(
    _req: Request,
    res: Response,
    next: NextFunction,
  ): Promise<void> {
    try {
      const userId = requireCurrentUserId(res);
      const result = await LandlordVerificationService.getMyLandlordVerifications(userId);
      res.status(200).json(result);
    } catch (error) {
      next(error);
    }
  }

  public static async listAdmin(
    req: Request,
    res: Response,
    next: NextFunction,
  ): Promise<void> {
    try {
      const query = validateAdminVerificationListQuery(req.query);
      const result = await LandlordVerificationService.listAdminLandlordVerifications(query);
      res.status(200).json(result);
    } catch (error) {
      next(error);
    }
  }

  public static async getAdminDetail(
    req: Request,
    res: Response,
    next: NextFunction,
  ): Promise<void> {
    try {
      const adminId = requireCurrentUserId(res);
      const applicationId = validateApplicationId(req.params.applicationId);
      const result = await LandlordVerificationService.getAdminLandlordVerificationDetail(
        applicationId,
        adminId,
      );
      res.status(200).json(result);
    } catch (error) {
      next(error);
    }
  }

  public static async approve(
    req: Request,
    res: Response,
    next: NextFunction,
  ): Promise<void> {
    try {
      const adminId = requireCurrentUserId(res);
      const applicationId = validateApplicationId(req.params.applicationId);
      const result = await LandlordVerificationService.approveLandlordVerification(
        applicationId,
        adminId,
      );
      res.status(200).json(result);
    } catch (error) {
      next(error);
    }
  }

  public static async reject(
    req: Request,
    res: Response,
    next: NextFunction,
  ): Promise<void> {
    try {
      const adminId = requireCurrentUserId(res);
      const applicationId = validateApplicationId(req.params.applicationId);
      const { rejectionReason } = validateRejectApplicationBody(req.body);
      const result = await LandlordVerificationService.rejectLandlordVerification(
        applicationId,
        adminId,
        rejectionReason,
      );
      res.status(200).json(result);
    } catch (error) {
      next(error);
    }
  }
}
