import { Router } from 'express';

import { requireRole } from '../../common/middleware/require-role';
import {
  acceptContractTermsController, activateContractController, cancelContractHoldController,
  getContractDetailController, listMyContractsController, recordContractHandoverController,
  requestContractRevisionController, sendContractDraftController, sendDepositReminderController,
  updateContractDraftController,
} from './contract.controller';
import { uploadHandoverPhotos, validateContractIdParam } from './contract.validation';

export const contractRouter = Router();

contractRouter.get(
  '/api/v1/contracts',
  requireRole('LANDLORD', 'TENANT'),
  listMyContractsController,
);

contractRouter.get(
  '/api/v1/contracts/:contractId',
  requireRole('LANDLORD', 'TENANT'),
  getContractDetailController,
);

contractRouter.put(
  '/api/v1/contracts/:contractId',
  requireRole('LANDLORD'),
  updateContractDraftController,
);

contractRouter.patch(
  '/api/v1/contracts/:contractId/send',
  requireRole('LANDLORD'),
  sendContractDraftController,
);

contractRouter.patch(
  '/api/v1/contracts/:contractId/accept',
  requireRole('TENANT'),
  acceptContractTermsController,
);

contractRouter.patch(
  '/api/v1/contracts/:contractId/request-revision',
  requireRole('TENANT'),
  requestContractRevisionController,
);

contractRouter.post(
  '/api/v1/contracts/:contractId/handover',
  requireRole('LANDLORD'),
  validateContractIdParam,
  uploadHandoverPhotos,
  recordContractHandoverController,
);

contractRouter.patch(
  '/api/v1/contracts/:contractId/activate',
  requireRole('LANDLORD'),
  activateContractController,
);

contractRouter.patch(
  '/api/v1/contracts/:contractId/cancel-hold',
  requireRole('LANDLORD', 'TENANT'),
  cancelContractHoldController,
);

contractRouter.post(
  '/api/v1/contracts/:contractId/deposit-reminder',
  requireRole('LANDLORD'),
  sendDepositReminderController,
);
