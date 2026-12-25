import type { ContractDetailRecord, ContractWithFees, HandoverRecordRow } from './contract.repository';

export function mapToHandoverRecord(record: HandoverRecordRow) {
  return {
    id: record.id,
    contractId: record.contractId,
    handoverAt: record.handoverAt.toISOString(),
    electricityE0: record.electricityE0.toNumber(),
    waterW0: record.waterW0.toNumber(),
    electricPhotoUrl: record.electricPhotoUrl,
    waterPhotoUrl: record.waterPhotoUrl,
  };
}

export function mapToContract(contract: ContractWithFees) {
  return {
    id: contract.id,
    roomId: contract.roomId,
    tenantId: contract.tenantId,
    rentalRequestId: contract.rentalRequestId,
    startDate: contract.startDate.toISOString().slice(0, 10),
    endDate: contract.endDate.toISOString().slice(0, 10),
    status: contract.status,
    rentSnapshot: contract.rentSnapshot.toNumber(),
    depositSnapshot: contract.depositSnapshot.toNumber(),
    electricityRate: contract.electricityRate.toNumber(),
    waterRate: contract.waterRate.toNumber(),
    holdExpiresAt: contract.holdExpiresAt?.toISOString() ?? null,
    depositDeadlineAt: contract.depositDeadlineAt?.toISOString() ?? null,
    cancellationReason: contract.cancellationReason,
    serviceFees: contract.contractServiceFees.map(({ feeName, monthlyAmount }) => ({
      feeName,
      monthlyAmount: monthlyAmount.toNumber(),
    })),
  };
}

export function mapToContractDetail(contract: ContractDetailRecord) {
  const residents = [
    ...(contract.tenant
      ? [{
          id: contract.tenant.id,
          fullName: contract.tenant.fullName,
          avatarUrl: contract.tenant.avatarUrl,
          role: 'PRIMARY_TENANT' as const,
          joinedAt: contract.acceptedAt?.toISOString() ?? null,
        }]
      : []),
    ...(contract.contractResidents ?? []).map((resident) => ({
      id: resident.user.id,
      fullName: resident.user.fullName,
      avatarUrl: resident.user.avatarUrl,
      role: 'CO_RESIDENT' as const,
      joinedAt: resident.joinedAt.toISOString(),
    })),
  ];

  return {
    ...mapToContract(contract),
    renewedFromId: contract.renewedFromId,
    pendingMoveout: contract.pendingMoveout,
    depositCarried: contract.depositCarried.toNumber(),
    tenantNote: contract.tenantNote,
    acceptedAt: contract.acceptedAt?.toISOString() ?? null,
    activatedAt: contract.activatedAt?.toISOString() ?? null,
    handoverRecord: contract.handoverRecord ? mapToHandoverRecord(contract.handoverRecord) : null,
    depositReceipts: (contract.depositReceipts ?? []).map((receipt) => ({
      id: receipt.id,
      amount: receipt.amount.toFixed(2),
      proofUrl: receipt.proofUrl,
      status: receipt.status,
      submittedAt: receipt.submittedAt.toISOString(),
      confirmedById: receipt.confirmedById,
      confirmedAt: receipt.confirmedAt?.toISOString() ?? null,
      rejectionReason: receipt.rejectionReason,
    })),
    residents,
    room: contract.room
      ? {
          id: contract.room.id,
          roomCode: contract.room.roomCode,
          property: {
            id: contract.room.property.id,
            name: contract.room.property.name,
          },
        }
      : undefined,
  };
}
