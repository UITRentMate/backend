import type { Request, Response } from 'express';

import {
  confirmPaymentProof, getDebtDetail, listDebts, listPaymentProofs,
  rejectPaymentProof, submitPaymentProof,
} from './invoice-payment.service';
import {
  validateAmountReported, validateConfirmProof, validateInvoicePaymentId,
  validateListDebtsQuery, validateRejectProof,
} from './invoice-payment.validation';

export async function submitPaymentProofController(req: Request, res: Response): Promise<void> {
  const invoiceId = validateInvoicePaymentId(req.params.invoiceId, 'invoiceId');
  const amountReported = validateAmountReported(req.body);
  res.status(201).json(await submitPaymentProof(res.locals.currentUser!.id, invoiceId, amountReported, req.file!.buffer));
}

export async function listPaymentProofsController(req: Request, res: Response): Promise<void> {
  const invoiceId = validateInvoicePaymentId(req.params.invoiceId, 'invoiceId');
  res.status(200).json(await listPaymentProofs(res.locals.currentUser!, invoiceId));
}

export async function confirmPaymentProofController(req: Request, res: Response): Promise<void> {
  const { proofId, confirmedAmount } = validateConfirmProof(req.params.proofId, req.body);
  res.status(200).json(await confirmPaymentProof(res.locals.currentUser!.id, proofId, confirmedAmount));
}

export async function rejectPaymentProofController(req: Request, res: Response): Promise<void> {
  const { proofId, rejectionReason } = validateRejectProof(req.params.proofId, req.body);
  res.status(200).json(await rejectPaymentProof(res.locals.currentUser!.id, proofId, rejectionReason));
}

export async function listDebtsController(req: Request, res: Response): Promise<void> {
  const filter = validateListDebtsQuery(req.query);
  res.status(200).json(await listDebts(res.locals.currentUser!, filter));
}

export async function getDebtDetailController(req: Request, res: Response): Promise<void> {
  const invoiceId = validateInvoicePaymentId(req.params.invoiceId, 'invoiceId');
  res.status(200).json(await getDebtDetail(res.locals.currentUser!, invoiceId));
}
