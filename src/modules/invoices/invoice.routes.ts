import { Router } from 'express';

import { requireRole } from '../../common/middleware/require-role';
import {
  cancelInvoiceController,
  createInvoiceController,
  getInvoiceDetailController,
  issueInvoiceController,
  listInvoicesController,
  listRoomMeterReadingsController,
  recordMeterReadingController,
  updateDraftInvoiceController,
} from './invoice.controller';
import { authorizeMeterReadingPreUpload, uploadOptionalMeterPhoto } from './invoice.middleware';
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
  uploadOptionalMeterPhoto,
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

invoiceRouter.patch(
  '/api/v1/invoices/:invoiceId/issue',
  requireRole('LANDLORD'),
  validateInvoiceIdParam,
  issueInvoiceController,
);

invoiceRouter.patch(
  '/api/v1/invoices/:invoiceId/cancel',
  requireRole('LANDLORD'),
  validateInvoiceIdParam,
  cancelInvoiceController,
);

invoiceRouter.get(
  '/api/v1/invoices',
  requireRole('LANDLORD', 'TENANT'),
  listInvoicesController,
);

invoiceRouter.get(
  '/api/v1/invoices/:invoiceId',
  requireRole('LANDLORD', 'TENANT'),
  validateInvoiceIdParam,
  getInvoiceDetailController,
);
