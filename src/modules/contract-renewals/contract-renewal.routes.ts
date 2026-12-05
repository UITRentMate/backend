import { Router } from 'express';

import { requireRole } from '../../common/middleware/require-role';
import {
  cancelContractRenewalController, createContractRenewalController,
  listContractRenewalsController, respondContractRenewalController,
} from './contract-renewal.controller';

export const contractRenewalRouter = Router();

contractRenewalRouter.get(
  '/api/v1/contracts/:contractId/renewals',
  requireRole('LANDLORD', 'TENANT'),
  listContractRenewalsController,
);

contractRenewalRouter.post(
  '/api/v1/contracts/:contractId/renewals',
  requireRole('LANDLORD', 'TENANT'),
  createContractRenewalController,
);

contractRenewalRouter.patch(
  '/api/v1/contracts/:contractId/renewals/:renewalId/respond',
  requireRole('LANDLORD', 'TENANT'),
  respondContractRenewalController,
);

contractRenewalRouter.patch(
  '/api/v1/contracts/:contractId/renewals/:renewalId/cancel',
  requireRole('LANDLORD', 'TENANT'),
  cancelContractRenewalController,
);
