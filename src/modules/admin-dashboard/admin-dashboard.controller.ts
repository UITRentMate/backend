import type { NextFunction, Request, Response } from 'express';
import { AdminDashboardService } from './admin-dashboard.service';
import {
  validateAdminDashboardOverviewQuery,
  validateAdminDashboardTrendsQuery,
} from './admin-dashboard.validation';

function setDashboardSecurityHeaders(res: Response): void {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
}

/**
 * Controller xử lý GET /api/v1/admin/dashboard (DASH-01).
 */
export async function getAdminDashboardOverviewController(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const query = validateAdminDashboardOverviewQuery(req.query);
    const result = await AdminDashboardService.getOverview(query);
    setDashboardSecurityHeaders(res);
    res.status(200).json(result);
  } catch (error) {
    next(error);
  }
}

/**
 * Controller xử lý GET /api/v1/admin/dashboard/trends (DASH-02).
 */
export async function getAdminDashboardTrendsController(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const query = validateAdminDashboardTrendsQuery(req.query);
    const result = await AdminDashboardService.getTrends(query);
    setDashboardSecurityHeaders(res);
    res.status(200).json(result);
  } catch (error) {
    next(error);
  }
}
