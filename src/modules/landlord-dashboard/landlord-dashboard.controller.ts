import type { NextFunction, Request, Response } from 'express';
import { ApiError } from '../../common/errors/api-error';
import { LandlordDashboardService } from './landlord-dashboard.service';
import { validateLandlordDashboardQuery } from './landlord-dashboard.validation';

function setDashboardSecurityHeaders(res: Response): void {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
}

/**
 * Controller xử lý GET /api/v1/landlord/dashboard.
 */
export async function getLandlordDashboardController(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const currentUser = res.locals.currentUser;
    if (!currentUser) {
      throw new ApiError(401, 'UNAUTHORIZED', 'Cần access token');
    }

    const query = validateLandlordDashboardQuery(req.query);
    const result = await LandlordDashboardService.getDashboard(currentUser.id, query);
    setDashboardSecurityHeaders(res);
    res.status(200).json(result);
  } catch (error) {
    next(error);
  }
}
