import { Router } from 'express';
import { requireRole } from '../../common/middleware/require-role';
import { ResidenceReportController } from './residence-report.controller';

export const residenceReportRouter = Router();

residenceReportRouter.get(
  '/api/v1/properties/:propertyId/residence-report',
  requireRole('LANDLORD'),
  ResidenceReportController.getResidenceReport,
);

residenceReportRouter.post(
  '/api/v1/properties/:propertyId/residence-report/export',
  requireRole('LANDLORD'),
  ResidenceReportController.exportResidenceReport,
);

residenceReportRouter.post(
  '/api/v1/properties/:propertyId/residence-report/remind',
  requireRole('LANDLORD'),
  ResidenceReportController.remindMissingResidenceInfo,
);
