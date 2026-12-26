import type { Request, Response } from 'express';

import {
  confirmPaymentProof, getDebtDetail, listDebts, listFlatPaymentProofs, listPaymentProofs,
  rejectPaymentProof, remindDebt, submitPaymentProof,
} from './invoice-payment.service';
import {
  validateAmountReported, validateConfirmProof, validateInvoicePaymentId,
  validateListDebtsQuery, validateListFlatProofsQuery, validateRejectProof,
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

export async function listFlatPaymentProofsController(req: Request, res: Response): Promise<void> {
  const filter = validateListFlatProofsQuery(req.query);
  res.status(200).json(await listFlatPaymentProofs(res.locals.currentUser!, filter));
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

export async function remindDebtController(req: Request, res: Response): Promise<void> {
  const invoiceId = validateInvoicePaymentId(req.params.invoiceId, 'invoiceId');
  const result = await remindDebt(res.locals.currentUser!.id, invoiceId);
  if (result.kind === 'rate_limited') {
    res.setHeader('Retry-After', String(result.retryAfterSeconds));
    res.status(429).json({
      code: 'RATE_LIMITED',
      message: `Bạn vừa gửi nhắc thanh toán gần đây. Vui lòng thử lại sau ${Math.ceil(result.retryAfterSeconds / 60)} phút.`,
      retryAfterSeconds: result.retryAfterSeconds,
      nextAllowedAt: result.nextAllowedAt,
    });
    return;
  }
  res.status(200).json({
    sent: true,
    invoiceId: result.invoiceId,
    recipientId: result.recipientId,
    nextAllowedAt: result.nextAllowedAt,
  });
}
