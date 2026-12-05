import type { Request, Response } from 'express';

import {
  cancelContractRenewal, createContractRenewal, listContractRenewals, respondContractRenewal,
} from './contract-renewal.service';
import {
  validateContractId, validateCreateRenewal, validateRenewalParams, validateRespondRenewal,
} from './contract-renewal.validation';

export async function listContractRenewalsController(req: Request, res: Response): Promise<void> {
  const contractId = validateContractId(req.params.contractId);
  res.status(200).json(await listContractRenewals(res.locals.currentUser!, contractId));
}

export async function createContractRenewalController(req: Request, res: Response): Promise<void> {
  const input = validateCreateRenewal(req.params.contractId, req.body);
  res.status(201).json(await createContractRenewal(res.locals.currentUser!, input));
}

export async function respondContractRenewalController(req: Request, res: Response): Promise<void> {
  const input = validateRespondRenewal(req.params.contractId, req.params.renewalId, req.body);
  res.status(200).json(await respondContractRenewal(res.locals.currentUser!, input));
}

export async function cancelContractRenewalController(req: Request, res: Response): Promise<void> {
  const { contractId, renewalId } = validateRenewalParams(req.params.contractId, req.params.renewalId);
  res.status(200).json(await cancelContractRenewal(res.locals.currentUser!, contractId, renewalId));
}
