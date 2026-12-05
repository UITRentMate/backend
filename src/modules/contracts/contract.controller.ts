import type { Request, Response } from 'express';

import {
  acceptContractTerms, activateContract, cancelContractHold, getContractDetail,
  listMyContracts, recordContractHandover, requestContractRevision, sendContractDraft,
  updateContractDraft,
} from './contract.service';
import {
  validateCancelContractHold, validateContractId, validateHandoverBody,
  validateListContractsQuery, validateRequestRevision, validateUpdateContractDraft,
} from './contract.validation';

export async function listMyContractsController(req: Request, res: Response): Promise<void> {
  const filter = validateListContractsQuery(req.query);
  res.status(200).json(await listMyContracts(res.locals.currentUser!, filter));
}

export async function getContractDetailController(req: Request, res: Response): Promise<void> {
  const contractId = validateContractId(req.params.contractId);
  res.status(200).json(await getContractDetail(res.locals.currentUser!, contractId));
}

export async function updateContractDraftController(req: Request, res: Response): Promise<void> {
  const { contractId, ...input } = validateUpdateContractDraft(req.params.contractId, req.body);
  res.status(200).json(await updateContractDraft(res.locals.currentUser!.id, contractId, input));
}

export async function sendContractDraftController(req: Request, res: Response): Promise<void> {
  const contractId = validateContractId(req.params.contractId);
  res.status(200).json(await sendContractDraft(res.locals.currentUser!.id, contractId));
}

export async function acceptContractTermsController(req: Request, res: Response): Promise<void> {
  const contractId = validateContractId(req.params.contractId);
  res.status(200).json(await acceptContractTerms(res.locals.currentUser!.id, contractId));
}

export async function requestContractRevisionController(req: Request, res: Response): Promise<void> {
  const { contractId, note } = validateRequestRevision(req.params.contractId, req.body);
  res.status(200).json(await requestContractRevision(res.locals.currentUser!.id, contractId, note));
}

export async function recordContractHandoverController(req: Request, res: Response): Promise<void> {
  const input = validateHandoverBody(req.params.contractId, req.body, req.files);
  res.status(201).json(await recordContractHandover(res.locals.currentUser!.id, input));
}

export async function activateContractController(req: Request, res: Response): Promise<void> {
  const contractId = validateContractId(req.params.contractId);
  res.status(200).json(await activateContract(res.locals.currentUser!.id, contractId));
}

export async function cancelContractHoldController(req: Request, res: Response): Promise<void> {
  const { contractId, reason } = validateCancelContractHold(req.params.contractId, req.body);
  res.status(200).json(await cancelContractHold(res.locals.currentUser!, contractId, reason));
}
