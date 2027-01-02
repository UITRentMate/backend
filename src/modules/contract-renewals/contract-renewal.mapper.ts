import { RENEWAL_STATUS } from '../../common/constants/contract-lifecycle.constants';
import type { RenewalRequestRow } from './contract-renewal.repository';

type RenewalRowWithContract = RenewalRequestRow & {
  contract?: { renewedContracts?: Array<{ id: string }> };
};

export function mapToRenewalRequest(
  renewal: RenewalRowWithContract,
  explicitNewContractId?: string | null,
) {
  const derivedNewContractId =
    explicitNewContractId !== undefined
      ? explicitNewContractId
      : renewal.contract?.renewedContracts?.[0]?.id ?? null;
  const newContractId =
    renewal.status === RENEWAL_STATUS.ACCEPTED ? derivedNewContractId : null;

  return {
    id: renewal.id,
    contractId: renewal.contractId,
    newContractId,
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
