import { BILLING_RULES, OPEN_DEBT_INVOICE_STATUSES } from '../../common/constants/billing.constants';
import { computeInvoiceLateState } from '../../common/utils/billing.util';
import type { HoldActor } from '../contracts/contract.repository';
import { resolveAssetUrl } from '../media/media.service';
import type { DebtInvoiceRow, FlatPaymentProofRow, PaymentProofRow } from './invoice-payment.repository';

export function mapToPaymentProof(proof: PaymentProofRow) {
  return {
    id: proof.id,
    invoiceId: proof.invoiceId,
    submittedById: proof.submittedById,
    amountReported: proof.amountReported.toNumber(),
    confirmedAmount: proof.confirmedAmount ? proof.confirmedAmount.toNumber() : null,
    proofUrl: resolveAssetUrl(proof.proofUrl) ?? '',
    status: proof.status,
    confirmedById: proof.confirmedById,
    submittedAt: proof.submittedAt.toISOString(),
    reviewedAt: proof.reviewedAt?.toISOString() ?? null,
    rejectionReason: proof.rejectionReason,
  };
}

export function mapToFlatPaymentProof(proof: FlatPaymentProofRow) {
  return {
    ...mapToPaymentProof(proof),
    roomCode: proof.invoice.contract.room?.roomCode ?? null,
    billingMonth: proof.invoice.billingMonth ? proof.invoice.billingMonth.toISOString().slice(0, 7) : null,
    invoiceType: proof.invoice.invoiceType,
    invoiceStatus: proof.invoice.status,
  };
}

export function mapToDebtSummary(invoice: DebtInvoiceRow, now = new Date(), viewer?: HoldActor) {
  const isOpenDebt = OPEN_DEBT_INVOICE_STATUSES.some((s) => s === invoice.status);
  const { overdueDays, effectiveLateFee, effectiveStatus } = computeInvoiceLateState({
    status: invoice.status,
    dueAt: invoice.dueAt,
    storedLateFee: invoice.lateFee.toNumber(),
    atDate: now,
  });
  const totalWithLateFee = invoice.totalAmount.toNumber() + effectiveLateFee;
  const remainingAmount = isOpenDebt
    ? Math.max(0, Number((totalWithLateFee - invoice.paidAmount.toNumber()).toFixed(2)))
    : 0;
  const canViewTenantPhone = viewer
    ? viewer.role === 'LANDLORD' || viewer.id === invoice.contract.tenantId
    : false;

  return {
    id: invoice.id,
    contractId: invoice.contractId,
    invoiceType: invoice.invoiceType,
    billingMonth: invoice.billingMonth ? invoice.billingMonth.toISOString().slice(0, 7) : null,
    roomCode: invoice.contract.room?.roomCode ?? null,
    tenantName: invoice.contract.tenant?.fullName ?? null,
    tenantPhone: canViewTenantPhone ? (invoice.contract.tenant?.phone ?? null) : null,
    status: effectiveStatus,
    totalAmount: invoice.totalAmount.toNumber(),
    paidAmount: invoice.paidAmount.toNumber(),
    lateFee: effectiveLateFee,
    remainingAmount,
    overdueDays,
    isBadDebtEligible: overdueDays >= BILLING_RULES.BAD_DEBT_OVERDUE_DAYS,
    dueAt: invoice.dueAt?.toISOString() ?? null,
    issuedAt: invoice.issuedAt?.toISOString() ?? null,
    paidAt: invoice.paidAt?.toISOString() ?? null,
  };
}
