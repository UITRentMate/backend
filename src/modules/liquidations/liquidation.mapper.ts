import type { Liquidation } from '@prisma/client';
import { resolveAssetUrl } from '../media/media.service';
import type { LiquidationRow, TerminationNoticeRow } from './liquidation.repository';

export function mapToTerminationNotice(notice: TerminationNoticeRow) {
  return {
    id: notice.id,
    contractId: notice.contractId,
    requestedById: notice.requestedById,
    noticeDate: notice.noticeDate.toISOString().slice(0, 10),
    plannedMoveout: notice.plannedMoveout.toISOString().slice(0, 10),
    reason: notice.reason,
    isShortNotice: notice.isShortNotice,
    status: notice.status,
    createdAt: notice.createdAt.toISOString(),
  };
}

export function mapToLiquidation(liq: Liquidation | LiquidationRow) {
  return {
    id: liq.id,
    contractId: liq.contractId,
    invoiceId: liq.invoiceId,
    actualMoveout: liq.actualMoveout ? liq.actualMoveout.toISOString().slice(0, 10) : null,
    depositCredit: liq.depositCredit.toNumber(),
    finalBalance: liq.finalBalance.toNumber(),
    status: liq.status,
    targetRoomStatus: liq.targetRoomStatus,
    responseDeadline: liq.responseDeadline?.toISOString() ?? null,
    inspectionUrl: resolveAssetUrl(liq.inspectionUrl),
    unilateralReason: liq.unilateralReason,
    refundProofUrl: resolveAssetUrl(liq.refundProofUrl),
    refundConfirmedAt: liq.refundConfirmedAt?.toISOString() ?? null,
    disputeReason: liq.disputeReason,
    disputeEvidenceUrl: resolveAssetUrl(liq.disputeEvidenceUrl),
    finalizedAt: liq.finalizedAt?.toISOString() ?? null,
    createdAt: liq.createdAt.toISOString(),
    updatedAt: liq.updatedAt.toISOString(),
    ...('invoice' in liq && liq.invoice
      ? {
          invoice: {
            id: liq.invoice.id,
            status: liq.invoice.status,
            baseAmount: liq.invoice.baseAmount.toNumber(),
            oldDebt: liq.invoice.oldDebt.toNumber(),
            totalAmount: liq.invoice.totalAmount.toNumber(),
            paidAmount: liq.invoice.paidAmount.toNumber(),
            items: liq.invoice.items.map((item) => ({
              id: item.id,
              itemType: item.itemType,
              description: item.description,
              quantity: item.quantity.toNumber(),
              unitPrice: item.unitPrice.toNumber(),
              amount: item.amount.toNumber(),
              reason: item.reason,
              evidenceUrl: resolveAssetUrl(item.evidenceUrl),
            })),
          },
        }
      : {}),
  };
}
