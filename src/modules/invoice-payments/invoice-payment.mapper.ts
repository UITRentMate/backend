import { BILLING_RULES, OPEN_DEBT_INVOICE_STATUSES } from '../../common/constants/billing.constants';
import { calculateDailyLateFee, calculateOverdueDays } from '../../common/utils/billing.util';
import type { DebtInvoiceRow, PaymentProofRow } from './invoice-payment.repository';

export function mapToPaymentProof(proof: PaymentProofRow) {
  return {
    id: proof.id,
    invoiceId: proof.invoiceId,
    submittedById: proof.submittedById,
    amountReported: proof.amountReported.toNumber(),
    confirmedAmount: proof.confirmedAmount ? proof.confirmedAmount.toNumber() : null,
    proofUrl: proof.proofUrl,
    status: proof.status,
    confirmedById: proof.confirmedById,
    submittedAt: proof.submittedAt.toISOString(),
    reviewedAt: proof.reviewedAt?.toISOString() ?? null,
    rejectionReason: proof.rejectionReason,
  };
}

export function mapToDebtSummary(invoice: DebtInvoiceRow, now = new Date()) {
  const isOpenDebt = OPEN_DEBT_INVOICE_STATUSES.some((s) => s === invoice.status);
  const overdueDays = isOpenDebt && invoice.dueAt ? calculateOverdueDays(invoice.dueAt, now) : 0;
  const computedLateFee = isOpenDebt && invoice.dueAt
    ? Math.max(invoice.lateFee.toNumber(), calculateDailyLateFee(invoice.dueAt, now))
    : invoice.lateFee.toNumber();
  const totalWithLateFee = invoice.totalAmount.toNumber() + computedLateFee;
  const remainingAmount = isOpenDebt
    ? Math.max(0, Number((totalWithLateFee - invoice.paidAmount.toNumber()).toFixed(2)))
    : 0;

  return {
    id: invoice.id,
    contractId: invoice.contractId,
    invoiceType: invoice.invoiceType,
    billingMonth: invoice.billingMonth ? invoice.billingMonth.toISOString().slice(0, 10) : null,
    status: invoice.status,
    totalAmount: invoice.totalAmount.toNumber(),
    paidAmount: invoice.paidAmount.toNumber(),
    lateFee: computedLateFee,
    remainingAmount,
    overdueDays,
    isBadDebtEligible: overdueDays >= BILLING_RULES.BAD_DEBT_OVERDUE_DAYS,
    dueAt: invoice.dueAt?.toISOString() ?? null,
    issuedAt: invoice.issuedAt?.toISOString() ?? null,
    paidAt: invoice.paidAt?.toISOString() ?? null,
  };
}
