import type { Request, Response } from 'express';

import {
  confirmLiquidation, confirmLiquidationRefund, createContractLiquidation,
  createContractTerminationNotice, disputeLiquidation, getContractLiquidation,
  listAdminBadDebts, listTerminationNotices, unilateralContractLiquidation,
  updateDisputedLiquidation, uploadLiquidationEvidence, uploadLiquidationRefundProof,
} from './liquidation.service';
import {
  validateCreateTerminationNotice, validateDisputeLiquidation, validateLiquidationId,
  validateLiquidationInput, validateUnilateralLiquidation,
  validateAdminBadDebtsQuery,
} from './liquidation.validation';

export async function listTerminationNoticesController(req: Request, res: Response): Promise<void> {
  const contractId = validateLiquidationId(req.params.contractId, 'contractId');
  res.status(200).json(await listTerminationNotices(res.locals.currentUser!, contractId));
}

export async function createTerminationNoticeController(req: Request, res: Response): Promise<void> {
  const input = validateCreateTerminationNotice(req.params.contractId, req.body);
  res.status(201).json(await createContractTerminationNotice(res.locals.currentUser!, input));
}

export async function createLiquidationController(req: Request, res: Response): Promise<void> {
  const input = validateLiquidationInput(req.params.contractId, 'contractId', req.body);
  res.status(201).json(await createContractLiquidation(res.locals.currentUser!.id, input));
}

export async function getLiquidationController(req: Request, res: Response): Promise<void> {
  const contractId = validateLiquidationId(req.params.contractId, 'contractId');
  res.status(200).json(await getContractLiquidation(res.locals.currentUser!, contractId));
}

export async function updateDisputedLiquidationController(req: Request, res: Response): Promise<void> {
  const input = validateLiquidationInput(req.params.liquidationId, 'liquidationId', req.body);
  res.status(200).json(await updateDisputedLiquidation(res.locals.currentUser!.id, input));
}

export async function confirmLiquidationController(req: Request, res: Response): Promise<void> {
  const liquidationId = validateLiquidationId(req.params.liquidationId, 'liquidationId');
  res.status(200).json(await confirmLiquidation(res.locals.currentUser!.id, liquidationId));
}

export async function disputeLiquidationController(req: Request, res: Response): Promise<void> {
  const input = validateDisputeLiquidation(req.params.liquidationId, req.body);
  res.status(200).json(await disputeLiquidation(res.locals.currentUser!.id, input));
}

export async function uploadLiquidationEvidenceController(req: Request, res: Response): Promise<void> {
  const contractId = validateLiquidationId(req.params.contractId, 'contractId');
  res.status(201).json(await uploadLiquidationEvidence(contractId, req.file!.buffer));
}

export async function uploadRefundProofController(req: Request, res: Response): Promise<void> {
  const liquidationId = validateLiquidationId(req.params.liquidationId, 'liquidationId');
  res.status(200).json(await uploadLiquidationRefundProof(res.locals.currentUser!.id, liquidationId, req.file!.buffer));
}

export async function confirmRefundController(req: Request, res: Response): Promise<void> {
  const liquidationId = validateLiquidationId(req.params.liquidationId, 'liquidationId');
  res.status(200).json(await confirmLiquidationRefund(res.locals.currentUser!.id, liquidationId));
}

export async function unilateralLiquidationController(req: Request, res: Response): Promise<void> {
  const input = validateUnilateralLiquidation(req.params.contractId, req.body);
  res.status(200).json(await unilateralContractLiquidation(res.locals.currentUser!.id, {
    ...input,
    inspectionPhoto: req.file!.buffer,
  }));
}

export async function listAdminBadDebtsController(req: Request, res: Response): Promise<void> {
  const { page, pageSize } = validateAdminBadDebtsQuery(req.query);
  res.status(200).json(await listAdminBadDebts(page, pageSize));
}
