import type { Prisma } from '@prisma/client';
import { CONTRACT_STATUS, LIVE_CONTRACT_STATUSES } from '../constants/phase3-status';
import { ROOMMATE_GROUP_STATUS } from '../constants/roommate.constants';

/**
 * Điều kiện nhận diện RentalRequest còn giữ khóa nhóm ở ghép:
 * - Đang chờ duyệt (PENDING)
 * - Hoặc đã duyệt (APPROVED) và vẫn còn hợp đồng đang hiệu lực (LIVE_CONTRACT_STATUSES)
 *   hoặc hợp đồng đã hết hạn đang chờ thanh lý / trả phòng (EXPIRED + pendingMoveout: true).
 * Khi giữ chỗ hết hạn/hủy (EXPIRED + pendingMoveout: false / CANCELLED) hoặc thanh lý xong
 * (TERMINATED), điều kiện này không còn khớp để mở khóa nhóm.
 */
export function buildActiveGroupRentalRequestWhere(
  groupId: string,
): Prisma.RentalRequestWhereInput {
  return {
    roommateGroupId: groupId,
    OR: [
      { status: 'PENDING' },
      {
        status: 'APPROVED',
        contracts: {
          some: {
            OR: [
              { status: { in: [...LIVE_CONTRACT_STATUSES] } },
              { status: CONTRACT_STATUS.EXPIRED, pendingMoveout: true },
            ],
          },
        },
      },
    ],
  };
}

/**
 * Mở khóa nhóm ở ghép (LOCKED_IN_RENTAL -> OPEN/FULL) nếu không còn RentalRequest nào giữ khóa.
 * Luôn khóa bản ghi roommate_groups FOR UPDATE để tránh race condition khi nhiều request/hợp đồng đóng đồng thời.
 */
export async function unlockGroupIfNoActiveRentalRequests(
  tx: Prisma.TransactionClient,
  groupId: string,
): Promise<void> {
  const locked = await tx.$queryRaw<
    Array<{ id: string; status: string; maxMembers: number }>
  >`
    SELECT
      id,
      status,
      max_members AS "maxMembers"
    FROM roommate_groups
    WHERE id = ${groupId}::uuid
    FOR UPDATE
  `;
  const group = locked[0];
  if (!group || group.status !== ROOMMATE_GROUP_STATUS.LOCKED_IN_RENTAL) {
    return;
  }

  const activeRequestCount = await tx.rentalRequest.count({
    where: buildActiveGroupRentalRequestWhere(groupId),
  });
  if (activeRequestCount > 0) {
    return;
  }

  const activeMemberCount = await tx.roommateGroupMember.count({
    where: { groupId, leftAt: null },
  });

  const nextStatus =
    activeMemberCount >= group.maxMembers
      ? ROOMMATE_GROUP_STATUS.FULL
      : ROOMMATE_GROUP_STATUS.OPEN;

  await tx.roommateGroup.update({
    where: { id: groupId },
    data: { status: nextStatus },
  });
}

/**
 * Mở khóa nhóm ở ghép (nếu có) gắn với một rentalRequestId khi hợp đồng kết thúc.
 */
export async function unlockGroupByRentalRequestId(
  tx: Prisma.TransactionClient,
  rentalRequestId: string | null | undefined,
): Promise<void> {
  if (!rentalRequestId) {
    return;
  }
  const request = await tx.rentalRequest.findUnique({
    where: { id: rentalRequestId },
    select: { roommateGroupId: true },
  });
  if (!request?.roommateGroupId) {
    return;
  }
  await unlockGroupIfNoActiveRentalRequests(tx, request.roommateGroupId);
}
