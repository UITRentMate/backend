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
  return {
    ...mapToContract(contract),
    renewedFromId: contract.renewedFromId,
    pendingMoveout: contract.pendingMoveout,
    depositCarried: contract.depositCarried.toNumber(),
    tenantNote: contract.tenantNote,
    acceptedAt: contract.acceptedAt?.toISOString() ?? null,
    activatedAt: contract.activatedAt?.toISOString() ?? null,
    handoverRecord: contract.handoverRecord ? mapToHandoverRecord(contract.handoverRecord) : null,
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
