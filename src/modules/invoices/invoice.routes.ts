import { Router } from 'express';

import { requireRole } from '../../common/middleware/require-role';
import {
  listRoomMeterReadingsController,
  recordMeterReadingController,
} from './invoice.controller';
import { authorizeMeterReadingPreUpload, uploadMeterPhoto } from './invoice.middleware';
import { validateContractIdParam, validateRoomIdParam } from './invoice.validation';

export const invoiceRouter = Router();

invoiceRouter.post(
  '/api/v1/contracts/:contractId/meter-readings',
  requireRole('LANDLORD', 'TENANT'),
  validateContractIdParam,
  authorizeMeterReadingPreUpload,
  uploadMeterPhoto,
  recordMeterReadingController,
);

invoiceRouter.get(
  '/api/v1/rooms/:roomId/meter-readings',
  requireRole('LANDLORD', 'TENANT'),
  validateRoomIdParam,
  listRoomMeterReadingsController,
);
