import type { NextFunction, Request, Response } from 'express';
import { ApiError } from '../../common/errors/api-error';
import type { CurrentUser } from '../../common/middleware/require-role';
import { ResidenceReportService } from './residence-report.service';
import {
  validateExportResidenceReportBody,
  validatePropertyId,
  validateRemindResidenceReportBody,
  validateResidenceReportQuery,
} from './residence-report.validation';

function requireCurrentUser(res: Response): CurrentUser {
  const currentUser = res.locals.currentUser;
  if (!currentUser) {
    throw new ApiError(401, 'UNAUTHORIZED', 'Cần access token');
  }
  return currentUser;
}

function hasUnparsedRequestBody(req: Request): boolean {
  if (req.body !== undefined) {
    return false;
  }
  if (req.headers['transfer-encoding'] !== undefined) {
    return true;
  }
  const rawContentLength = req.headers['content-length'];
  if (rawContentLength === undefined) {
    return false;
  }
  const normalized = rawContentLength.trim();
  if (!/^\d+$/.test(normalized)) {
    return true;
  }
  return Number(normalized) > 0;
}

function assertOptionalJsonBodyParsed(req: Request): void {
  if (!hasUnparsedRequestBody(req)) {
    return;
  }
  if (!req.is('application/json')) {
    throw new ApiError(
      415,
      'UNSUPPORTED_MEDIA_TYPE',
      'Content-Type phải là application/json khi gửi request body',
    );
  }
  throw new ApiError(400, 'VALIDATION_ERROR', 'Dữ liệu đầu vào không hợp lệ', {
    _: ['Body JSON không hợp lệ hoặc chưa được parse'],
  });
}

export class ResidenceReportController {
  public static async getResidenceReport(
    req: Request,
    res: Response,
    next: NextFunction,
  ): Promise<void> {
    try {
      const currentUser = requireCurrentUser(res);
      const propertyId = validatePropertyId(req.params.propertyId);
      const query = validateResidenceReportQuery(req.query);
      const result = await ResidenceReportService.getResidenceReport(
        propertyId,
        query,
        currentUser,
      );
      res.setHeader('Cache-Control', 'no-store');
      res.status(200).json(result);
    } catch (error) {
      next(error);
    }
  }

  public static async exportResidenceReport(
    req: Request,
    res: Response,
    next: NextFunction,
  ): Promise<void> {
    try {
      const currentUser = requireCurrentUser(res);
      const propertyId = validatePropertyId(req.params.propertyId);
      assertOptionalJsonBodyParsed(req);
      const input = validateExportResidenceReportBody(req.body);
      const result = await ResidenceReportService.exportResidenceReport(
        propertyId,
        input,
        currentUser,
      );

      res.setHeader('Content-Type', result.contentType);
      res.setHeader('Content-Disposition', `attachment; filename="${result.filename}"`);
      res.setHeader('Content-Length', String(result.buffer.length));
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('X-Export-Row-Count', String(result.rowCount));
      res.setHeader('X-Export-Missing-Count', String(result.missingCount));
      res.setHeader(
        'Access-Control-Expose-Headers',
        'Content-Disposition, X-Export-Row-Count, X-Export-Missing-Count, Retry-After',
      );
      res.status(200).send(result.buffer);
    } catch (error) {
      next(error);
    }
  }

  public static async remindMissingResidenceInfo(
    req: Request,
    res: Response,
    next: NextFunction,
  ): Promise<void> {
    try {
      const currentUser = requireCurrentUser(res);
      const propertyId = validatePropertyId(req.params.propertyId);
      assertOptionalJsonBodyParsed(req);
      const input = validateRemindResidenceReportBody(req.body);
      const result = await ResidenceReportService.remindMissingResidenceInfo(
        propertyId,
        input,
        currentUser,
      );
      res.status(200).json(result);
    } catch (error) {
      next(error);
    }
  }
}
