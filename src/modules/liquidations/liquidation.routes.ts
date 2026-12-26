import { Router } from 'express';

import { requireRole } from '../../common/middleware/require-role';
import {
  confirmLiquidationController, confirmRefundController, createLiquidationController,
  createTerminationNoticeController, disputeLiquidationController, getLiquidationController,
  listAdminBadDebtsController, listTerminationNoticesController, unilateralLiquidationController,
  updateDisputedLiquidationController, uploadLiquidationEvidenceController, uploadRefundProofController,
} from './liquidation.controller';
import {
  authorizeLiquidationEvidencePreUpload,
  uploadLiquidationImage,
} from './liquidation.validation';

export const liquidationRouter = Router();

liquidationRouter.post(
  '/api/v1/contracts/:contractId/liquidation-evidence',
  requireRole('LANDLORD', 'TENANT'),
  authorizeLiquidationEvidencePreUpload(),
  uploadLiquidationImage('file'),
  uploadLiquidationEvidenceController,
);

liquidationRouter.post(
  '/api/v1/contracts/:contractId/termination-notices',
  requireRole('LANDLORD', 'TENANT'),
  createTerminationNoticeController,
);

liquidationRouter.get(
  '/api/v1/contracts/:contractId/termination-notices',
  requireRole('LANDLORD', 'TENANT'),
  listTerminationNoticesController,
);

liquidationRouter.post(
  '/api/v1/contracts/:contractId/liquidations',
  requireRole('LANDLORD'),
  createLiquidationController,
);

liquidationRouter.get(
  '/api/v1/contracts/:contractId/liquidation',
  requireRole('LANDLORD', 'TENANT'),
  getLiquidationController,
);

liquidationRouter.put(
  '/api/v1/liquidations/:liquidationId',
  requireRole('LANDLORD'),
  updateDisputedLiquidationController,
);

liquidationRouter.patch(
  '/api/v1/liquidations/:liquidationId/confirm',
  requireRole('TENANT'),
  confirmLiquidationController,
);

liquidationRouter.patch(
  '/api/v1/liquidations/:liquidationId/dispute',
  requireRole('TENANT'),
  disputeLiquidationController,
);

liquidationRouter.post(
  '/api/v1/liquidations/:liquidationId/refund-proof',
  requireRole('LANDLORD'),
  uploadLiquidationImage('refundProof'),
  uploadRefundProofController,
);

liquidationRouter.patch(
  '/api/v1/liquidations/:liquidationId/confirm-refund',
  requireRole('TENANT'),
  confirmRefundController,
);

liquidationRouter.post(
  '/api/v1/contracts/:contractId/unilateral-liquidation',
  requireRole('LANDLORD'),
  uploadLiquidationImage('inspectionPhoto'),
  unilateralLiquidationController,
);

liquidationRouter.get(
  '/api/v1/admin/bad-debts',
  requireRole('ADMIN'),
  listAdminBadDebtsController,
);
