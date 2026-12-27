import { Router } from 'express';

import { requireRole } from '../../common/middleware/require-role';
import {
  confirmPaymentProofController, getDebtDetailController, listDebtsController,
  listFlatPaymentProofsController, listPaymentProofsController, rejectPaymentProofController,
  remindDebtController, submitPaymentProofController,
} from './invoice-payment.controller';
import { uploadPaymentProof, validateInvoiceIdParam } from './invoice-payment.validation';

export const invoicePaymentRouter = Router();

invoicePaymentRouter.post(
  '/api/v1/invoices/:invoiceId/payment-proofs',
  requireRole('TENANT'),
  validateInvoiceIdParam,
  uploadPaymentProof,
  submitPaymentProofController,
);

invoicePaymentRouter.get(
  '/api/v1/payment-proofs',
  requireRole('LANDLORD', 'TENANT'),
  listFlatPaymentProofsController,
);

invoicePaymentRouter.get(
  '/api/v1/invoices/:invoiceId/payment-proofs',
  requireRole('LANDLORD', 'TENANT'),
  listPaymentProofsController,
);

invoicePaymentRouter.patch(
  '/api/v1/payment-proofs/:proofId/confirm',
  requireRole('LANDLORD'),
  confirmPaymentProofController,
);

invoicePaymentRouter.patch(
  '/api/v1/payment-proofs/:proofId/reject',
  requireRole('LANDLORD'),
  rejectPaymentProofController,
);

invoicePaymentRouter.get(
  '/api/v1/debts',
  requireRole('LANDLORD', 'TENANT'),
  listDebtsController,
);

invoicePaymentRouter.get(
  '/api/v1/debts/:invoiceId',
  requireRole('LANDLORD', 'TENANT'),
  getDebtDetailController,
);

invoicePaymentRouter.post(
  '/api/v1/debts/:invoiceId/remind',
  requireRole('LANDLORD'),
  remindDebtController,
);
