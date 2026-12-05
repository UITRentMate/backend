import { randomUUID } from 'node:crypto';
import { Prisma } from '@prisma/client';

import { AUDIT_ACTION, AUDIT_ENTITY_TYPE } from '../../common/constants/admin-complaint.constants';
import {
  BILLING_NOTIFICATION_EVENT_TYPE, BILLING_RULES, INVOICE_STATUS, INVOICE_TYPE,
  OPEN_DEBT_INVOICE_STATUSES, PAYMENT_PROOF_STATUS,
} from '../../common/constants/billing.constants';
import { CONTRACT_STATUS } from '../../common/constants/phase3-status';
import { ApiError } from '../../common/errors/api-error';
import { recordAuditLog } from '../../common/utils/audit-log.util';
import { calculateDailyLateFee, calculateOverdueDays } from '../../common/utils/billing.util';
import { createNotificationsBatch } from '../../common/utils/notification.util';
import { withHoldTransaction, type HoldActor } from '../contracts/contract.repository';
import { mediaService } from '../media/media.service';
import type { UploadResult } from '../media/media.types';
import { mapToDebtSummary, mapToPaymentProof } from './invoice-payment.mapper';
import {
  countRemainingOverdueInvoices, createPendingPaymentProof, findDebtDetailForActor,
  findDebtsForActor, findInvoiceForOverdueSyncTx, findInvoiceForProofSubmit,
  findInvoiceScopeWithCoResident, findOverdueCandidateInvoices, findProofForLandlordReview,
  findProofHistory, lockInvoiceRow, updateInvoiceAfterPayment, updateProofReviewed,
  updateUserBadDebtFlag,
} from './invoice-payment.repository';

function invoiceNotFound() {
  return new ApiError(404, 'NOT_FOUND', 'Không tìm thấy hóa đơn');
}

function proofNotFound() {
  return new ApiError(404, 'NOT_FOUND', 'Không tìm thấy chứng từ thanh toán');
}

function assertCanSubmitProof(
  invoice: NonNullable<Awaited<ReturnType<typeof findInvoiceForProofSubmit>>> | null,
) {
  if (!invoice) throw invoiceNotFound();
  if (!OPEN_DEBT_INVOICE_STATUSES.some((s) => s === invoice.status)) {
    throw new ApiError(409, 'INVALID_INVOICE_STATUS', 'Hóa đơn không ở trạng thái cho phép nộp chứng từ thanh toán');
  }
  if (invoice.paymentProofs.length > 0) {
    throw new ApiError(409, 'PENDING_PAYMENT_PROOF_EXISTS', 'Hóa đơn đang có chứng từ thanh toán chờ đối soát');
  }
  return invoice;
}

export async function submitPaymentProof(
  tenantId: string,
  invoiceId: string,
  amountReported: Prisma.Decimal,
  proofBuffer: Buffer,
) {
  assertCanSubmitProof(await findInvoiceForProofSubmit(invoiceId, tenantId));

  let uploaded: UploadResult;
  try {
    uploaded = await mediaService.uploadStream(proofBuffer, {
      publicId: randomUUID(),
      folder: `rentmate/payment-proofs/${invoiceId}`,
    });
  } catch (error) {
    const httpStatus = typeof error === 'object' && error !== null && 'http_code' in error
      && typeof error.http_code === 'number' ? error.http_code : undefined;
    console.error('[InvoicePayments] Tải ảnh chứng từ lên Cloudinary thất bại', { invoiceId, httpStatus });
    throw new ApiError(502, 'CLOUDINARY_UPLOAD_FAILED', 'Không thể lưu ảnh chứng từ thanh toán');
  }

  try {
    const proof = await withHoldTransaction(async (tx) => {
      await lockInvoiceRow(tx, invoiceId);
      const invoice = assertCanSubmitProof(await findInvoiceForProofSubmit(invoiceId, tenantId, tx));
      const created = await createPendingPaymentProof(tx, {
        invoiceId,
        submittedById: tenantId,
        amountReported,
        proofUrl: uploaded.secureUrl,
      });
      await createNotificationsBatch(tx, [{
        recipientId: invoice.contract.room.property.landlordId,
        title: 'Có chứng từ thanh toán hóa đơn mới',
        eventType: BILLING_NOTIFICATION_EVENT_TYPE.PAYMENT_PROOF_SUBMITTED,
        payload: {
          content: `Người thuê đã gửi chứng từ thanh toán số tiền ${amountReported.toFixed(2)}đ.`,
          actionUrl: `/landlord/invoices/${invoiceId}`,
          relatedEntityType: 'INVOICE_PAYMENT_PROOF',
          relatedEntityId: created.id,
        },
      }]);
      return created;
    });
    return mapToPaymentProof(proof);
  } catch (error) {
    if (!(await mediaService.deleteResource(uploaded.publicId))) {
      console.warn('[InvoicePayments] Không thể xóa ảnh chứng từ sau khi giao dịch thất bại', { publicId: uploaded.publicId });
    }
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
      throw new ApiError(409, 'PENDING_PAYMENT_PROOF_EXISTS', 'Hóa đơn đang có chứng từ thanh toán chờ đối soát');
    }
    throw error;
  }
}

export async function listPaymentProofs(actor: HoldActor, invoiceId: string) {
  const scoped = await findInvoiceScopeWithCoResident(invoiceId, actor);
  if (!scoped) throw invoiceNotFound();
  const items = await findProofHistory(invoiceId);
  return { items: items.map(mapToPaymentProof) };
}

export async function confirmPaymentProof(
  landlordId: string,
  proofId: string,
  confirmedAmount: Prisma.Decimal | null,
) {
  return withHoldTransaction(async (tx) => {
    const preProof = await findProofForLandlordReview(proofId, landlordId, tx);
    if (!preProof) throw proofNotFound();

    await lockInvoiceRow(tx, preProof.invoiceId);
    const proof = await findProofForLandlordReview(proofId, landlordId, tx);
    if (!proof) throw proofNotFound();
    if (proof.status !== PAYMENT_PROOF_STATUS.PENDING) {
      throw new ApiError(409, 'INVALID_PAYMENT_PROOF_STATUS', 'Chứng từ thanh toán này đã được xử lý');
    }

    const { invoice } = proof;
    if (!OPEN_DEBT_INVOICE_STATUSES.some((s) => s === invoice.status)) {
      throw new ApiError(409, 'INVALID_INVOICE_STATUS', 'Hóa đơn không ở trạng thái chờ thanh toán');
    }

    const now = new Date();
    // Chốt tiền phạt quá hạn tại thời điểm proof.submittedAt để không tính thêm ngày phạt lúc chờ duyệt.
    const frozenLateFeeNum = invoice.dueAt
      ? Math.max(invoice.lateFee.toNumber(), calculateDailyLateFee(invoice.dueAt, proof.submittedAt))
      : invoice.lateFee.toNumber();
    const updatedLateFee = new Prisma.Decimal(frozenLateFeeNum.toFixed(2));
    const acceptedAmount = confirmedAmount ?? proof.amountReported;
    const newPaidAmount = invoice.paidAmount.add(acceptedAmount);
    const targetTotal = invoice.totalAmount.add(updatedLateFee);

    let nextInvoiceStatus: string;
    let paidAt: Date | null = invoice.paidAt;
    if (newPaidAmount.gte(targetTotal)) {
      nextInvoiceStatus = INVOICE_STATUS.PAID;
      paidAt = now;
    } else if (invoice.dueAt && invoice.dueAt < now) {
      nextInvoiceStatus = INVOICE_STATUS.OVERDUE;
    } else {
      nextInvoiceStatus = INVOICE_STATUS.PARTIALLY_PAID;
    }

    const updatedProof = await updateProofReviewed(tx, proof.id, {
      status: PAYMENT_PROOF_STATUS.CONFIRMED,
      confirmedAmount: acceptedAmount,
      confirmedById: landlordId,
      reviewedAt: now,
    });

    const updatedInvoice = await updateInvoiceAfterPayment(tx, invoice.id, {
      lateFee: updatedLateFee,
      paidAmount: newPaidAmount,
      status: nextInvoiceStatus,
      paidAt,
    });

    if (nextInvoiceStatus === INVOICE_STATUS.PAID) {
      if (invoice.invoiceType === INVOICE_TYPE.LIQUIDATION) {
        await tx.contract.update({
          where: { id: invoice.contractId },
          data: { status: CONTRACT_STATUS.TERMINATED, pendingMoveout: false },
        });
      }
      const remainingOverdue = await countRemainingOverdueInvoices(tx, invoice.contract.tenantId);
      if (remainingOverdue === 0) {
        await updateUserBadDebtFlag(tx, invoice.contract.tenantId, false);
      }
    }

    await recordAuditLog(tx, {
      actorId: landlordId,
      entityType: AUDIT_ENTITY_TYPE.INVOICE_PAYMENT_PROOF,
      entityId: proof.id,
      action: AUDIT_ACTION.PAYMENT_PROOF_CONFIRMED,
      oldData: { proofStatus: proof.status, invoiceStatus: invoice.status, paidAmount: invoice.paidAmount.toNumber() },
      newData: {
        proofStatus: PAYMENT_PROOF_STATUS.CONFIRMED,
        acceptedAmount: acceptedAmount.toNumber(),
        invoiceStatus: nextInvoiceStatus,
        paidAmount: newPaidAmount.toNumber(),
        lateFee: updatedLateFee.toNumber(),
      },
    });

    await createNotificationsBatch(tx, [{
      recipientId: invoice.contract.tenantId,
      title: 'Chứng từ thanh toán đã được xác nhận',
      eventType: BILLING_NOTIFICATION_EVENT_TYPE.PAYMENT_CONFIRMED,
      payload: {
        content: `Chủ trọ đã xác nhận khoản thanh toán ${acceptedAmount.toFixed(2)}đ cho hóa đơn.`,
        actionUrl: `/invoices/${invoice.id}`,
        relatedEntityType: 'INVOICE',
        relatedEntityId: invoice.id,
      },
    }]);

    return {
      proof: mapToPaymentProof(updatedProof),
      invoice: {
        id: updatedInvoice.id,
        status: updatedInvoice.status,
        paidAmount: updatedInvoice.paidAmount.toNumber(),
        lateFee: updatedInvoice.lateFee.toNumber(),
        paidAt: updatedInvoice.paidAt?.toISOString() ?? null,
      },
    };
  });
}

export async function rejectPaymentProof(landlordId: string, proofId: string, rejectionReason: string) {
  return withHoldTransaction(async (tx) => {
    const preProof = await findProofForLandlordReview(proofId, landlordId, tx);
    if (!preProof) throw proofNotFound();

    await lockInvoiceRow(tx, preProof.invoiceId);
    const proof = await findProofForLandlordReview(proofId, landlordId, tx);
    if (!proof) throw proofNotFound();
    if (proof.status !== PAYMENT_PROOF_STATUS.PENDING) {
      throw new ApiError(409, 'INVALID_PAYMENT_PROOF_STATUS', 'Chứng từ thanh toán này đã được xử lý');
    }

    const now = new Date();
    const updatedProof = await updateProofReviewed(tx, proof.id, {
      status: PAYMENT_PROOF_STATUS.REJECTED,
      confirmedById: landlordId,
      reviewedAt: now,
      rejectionReason,
    });

    await recordAuditLog(tx, {
      actorId: landlordId,
      entityType: AUDIT_ENTITY_TYPE.INVOICE_PAYMENT_PROOF,
      entityId: proof.id,
      action: AUDIT_ACTION.PAYMENT_PROOF_REJECTED,
      oldData: { status: proof.status },
      newData: { status: PAYMENT_PROOF_STATUS.REJECTED, rejectionReason },
    });

    await createNotificationsBatch(tx, [{
      recipientId: proof.invoice.contract.tenantId,
      title: 'Chứng từ thanh toán bị từ chối',
      eventType: BILLING_NOTIFICATION_EVENT_TYPE.PAYMENT_REJECTED,
      payload: {
        content: rejectionReason,
        actionUrl: `/invoices/${proof.invoiceId}`,
        relatedEntityType: 'INVOICE_PAYMENT_PROOF',
        relatedEntityId: proof.id,
      },
    }]);

    return mapToPaymentProof(updatedProof);
  });
}

export async function listDebts(
  actor: HoldActor,
  filter: { status?: string; page: number; pageSize: number },
) {
  try {
    await syncOverdueInvoicesAndPenalties();
  } catch (error) {
    console.warn('[InvoicePayments] Lazy-check hóa đơn quá hạn thất bại:', error);
  }
  const now = new Date();
  const { items, totalItems } = await findDebtsForActor(actor, filter);
  return {
    items: items.map((item) => mapToDebtSummary(item, now)),
    page: filter.page,
    pageSize: filter.pageSize,
    totalItems,
    totalPages: Math.ceil(totalItems / filter.pageSize) || 0,
  };
}

export async function getDebtDetail(actor: HoldActor, invoiceId: string) {
  const existing = await findDebtDetailForActor(invoiceId, actor);
  if (!existing) throw invoiceNotFound();
  try {
    await syncOverdueInvoicesAndPenalties(new Date(), { invoiceId });
  } catch (error) {
    console.warn('[InvoicePayments] Lazy-check chi tiết công nợ thất bại:', error);
  }
  const refreshed = await findDebtDetailForActor(invoiceId, actor);
  if (!refreshed) throw invoiceNotFound();
  return mapToDebtSummary(refreshed, new Date());
}

export async function syncOverdueInvoicesAndPenalties(now = new Date(), scope?: { invoiceId?: string }) {
  const candidates = await findOverdueCandidateInvoices(now, scope?.invoiceId);
  let updatedCount = 0;
  const errors: unknown[] = [];

  for (const candidate of candidates) {
    try {
      const changed = await withHoldTransaction(async (tx) => {
        await lockInvoiceRow(tx, candidate.id);
        const invoice = await findInvoiceForOverdueSyncTx(tx, candidate.id);
        if (!invoice || !invoice.dueAt || !OPEN_DEBT_INVOICE_STATUSES.some((s) => s === invoice.status)) {
          return false;
        }
        const overdueDays = calculateOverdueDays(invoice.dueAt, now);
        if (overdueDays < 1) return false;

        const computedLateFee = calculateDailyLateFee(invoice.dueAt, now);
        const nextLateFee = Math.max(invoice.lateFee.toNumber(), computedLateFee);
        const wasOverdue = invoice.status === INVOICE_STATUS.OVERDUE;
        const feeChanged = nextLateFee > invoice.lateFee.toNumber();
        if (wasOverdue && !feeChanged) return false;

        await updateInvoiceAfterPayment(tx, invoice.id, {
          status: INVOICE_STATUS.OVERDUE,
          lateFee: new Prisma.Decimal(nextLateFee.toFixed(2)),
        });

        if (overdueDays >= BILLING_RULES.BAD_DEBT_OVERDUE_DAYS) {
          await updateUserBadDebtFlag(tx, invoice.contract.tenantId, true);
        }

        if (!wasOverdue) {
          const landlordId = invoice.contract.room.property.landlordId;
          await createNotificationsBatch(tx, [landlordId, invoice.contract.tenantId].map((recipientId) => ({
            recipientId,
            title: 'Hóa đơn đã quá hạn thanh toán',
            eventType: BILLING_NOTIFICATION_EVENT_TYPE.INVOICE_OVERDUE,
            payload: {
              content: `Hóa đơn đã quá hạn ${overdueDays} ngày (phạt ${nextLateFee.toLocaleString('vi-VN')}đ).`,
              actionUrl: recipientId === landlordId ? `/landlord/invoices/${invoice.id}` : `/invoices/${invoice.id}`,
              relatedEntityType: 'INVOICE',
              relatedEntityId: invoice.id,
            },
          })));
        }
        return true;
      });
      if (changed) updatedCount += 1;
    } catch (error) {
      errors.push(error);
    }
  }

  if (errors.length > 0) {
    throw new AggregateError(errors, 'Không thể đồng bộ hết hóa đơn quá hạn');
  }
  return { updatedCount };
}
