import { Router } from 'express';

import { requireRole } from '../../common/middleware/require-role';
import {
  createInvoiceController,
  listRoomMeterReadingsController,
  recordMeterReadingController,
  updateDraftInvoiceController,
} from './invoice.controller';
import { authorizeMeterReadingPreUpload, uploadMeterPhoto } from './invoice.middleware';
import {
  validateContractIdParam,
  validateInvoiceIdParam,
  validateRoomIdParam,
} from './invoice.validation';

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

invoiceRouter.post(
  '/api/v1/contracts/:contractId/invoices',
  requireRole('LANDLORD'),
  validateContractIdParam,
  createInvoiceController,
);

invoiceRouter.put(
  '/api/v1/invoices/:invoiceId',
  requireRole('LANDLORD'),
  validateInvoiceIdParam,
  updateDraftInvoiceController,
);
