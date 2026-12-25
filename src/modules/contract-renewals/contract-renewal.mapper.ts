import type { RenewalRequestRow } from './contract-renewal.repository';

export function mapToRenewalRequest(renewal: RenewalRequestRow) {
  return {
    id: renewal.id,
    contractId: renewal.contractId,
    requestedById: renewal.requestedById,
    respondedById: renewal.respondedById,
    proposedEndDate: renewal.proposedEndDate.toISOString().slice(0, 10),
    proposedRent: renewal.proposedRent ? renewal.proposedRent.toNumber() : null,
    note: renewal.note,
    responseNote: renewal.responseNote,
    status: renewal.status,
    acceptedAt: renewal.acceptedAt?.toISOString() ?? null,
    respondedAt: renewal.respondedAt?.toISOString() ?? null,
    createdAt: renewal.createdAt.toISOString(),
  };
}
