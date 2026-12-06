import { Router } from 'express';
import { requireRole } from '../../common/middleware/require-role';
import {
  getAdminDashboardOverviewController,
  getAdminDashboardTrendsController,
} from './admin-dashboard.controller';

export const adminDashboardRouter = Router();

adminDashboardRouter.get(
  '/api/v1/admin/dashboard',
  requireRole('ADMIN'),
  getAdminDashboardOverviewController,
);

adminDashboardRouter.get(
  '/api/v1/admin/dashboard/trends',
  requireRole('ADMIN'),
  getAdminDashboardTrendsController,
);
