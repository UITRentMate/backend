import { Router } from 'express';
import { requireRole } from '../../common/middleware/require-role';
import { getLandlordDashboardController } from './landlord-dashboard.controller';

export const landlordDashboardRouter = Router();

landlordDashboardRouter.get(
  '/api/v1/landlord/dashboard',
  requireRole('LANDLORD'),
  getLandlordDashboardController,
);
