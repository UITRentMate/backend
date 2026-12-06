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

export function mapToLiquidation(liq: LiquidationRow) {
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
    inspectionUrl: liq.inspectionUrl,
    unilateralReason: liq.unilateralReason,
    refundProofUrl: liq.refundProofUrl,
    refundConfirmedAt: liq.refundConfirmedAt?.toISOString() ?? null,
    disputeReason: liq.disputeReason,
    disputeEvidenceUrl: liq.disputeEvidenceUrl,
    finalizedAt: liq.finalizedAt?.toISOString() ?? null,
    createdAt: liq.createdAt.toISOString(),
    updatedAt: liq.updatedAt.toISOString(),
  };
}
