import { Prisma } from '@prisma/client';
import {
  ROOMMATE_CONNECTION_STATUS,
  type RoommateConnectionStatus,
} from '../../common/constants/roommate.constants';
import { ApiError } from '../../common/errors/api-error';
import {
  createNotification,
  type CreateNotificationInput,
} from '../../common/utils/notification.util';
import { prisma } from '../../infrastructure/database/prisma';
import {
  ROOMMATE_CONNECTION_DIRECTION,
  type ListRoommateConnectionsQuery,
  type RoommateConnectionWithProfilesRecord,
} from './connection.types';

const ROOMMATE_PROFILE_WITH_USER_SELECT = {
  id: true,
  userId: true,
  gender: true,
  preferredGender: true,
  districtKeyword: true,
  maxBudget: true,
  sleepSchedule: true,
  smoking: true,
  hasPets: true,
  cookingFrequency: true,
  noiseLevel: true,
  university: true,
  major: true,
  hometown: true,
  bio: true,
  status: true,
  createdAt: true,
  updatedAt: true,
  user: {
    select: {
      id: true,
      fullName: true,
      phone: true,
      avatarUrl: true,
      role: true,
      accountStatus: true,
    },
  },
} as const;

const ROOMMATE_CONNECTION_SELECT = {
  id: true,
  senderProfileId: true,
  receiverProfileId: true,
  matchScore: true,
  message: true,
  status: true,
  createdAt: true,
  respondedAt: true,
  acceptedAt: true,
  senderProfile: {
    select: ROOMMATE_PROFILE_WITH_USER_SELECT,
  },
  receiverProfile: {
    select: ROOMMATE_PROFILE_WITH_USER_SELECT,
  },
} as const;

export interface CreateConnectionRepoInput {
  senderProfileId: string;
  receiverProfileId: string;
  matchScore: number;
  message: string | null;
}

export interface TransitionConnectionStatusRepoInput {
  connectionId: string;
  expectedStatus: RoommateConnectionStatus;
  nextStatus: RoommateConnectionStatus;
  matchScore?: number;
  acceptedAt?: Date;
  respondedAt: Date;
  requireActiveTenants?: boolean;
  notification: CreateNotificationInput;
}

function isUniqueConstraintError(error: unknown): boolean {
  return (
    error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002'
  );
}

export class ConnectionRepository {
  public static async findActivePair(
    profileIdA: string,
    profileIdB: string,
  ): Promise<{ id: string; status: string } | null> {
    return prisma.roommateConnection.findFirst({
      where: {
        status: {
          in: [ROOMMATE_CONNECTION_STATUS.PENDING, ROOMMATE_CONNECTION_STATUS.ACCEPTED],
        },
        OR: [
          { senderProfileId: profileIdA, receiverProfileId: profileIdB },
          { senderProfileId: profileIdB, receiverProfileId: profileIdA },
        ],
      },
      select: { id: true, status: true },
    });
  }

  public static async findConnectionById(
    connectionId: string,
  ): Promise<RoommateConnectionWithProfilesRecord | null> {
    return prisma.roommateConnection.findUnique({
      where: { id: connectionId },
      select: ROOMMATE_CONNECTION_SELECT,
    });
  }

  public static async createConnectionWithNotification(
    input: CreateConnectionRepoInput,
    buildNotification: (connectionId: string) => CreateNotificationInput,
  ): Promise<RoommateConnectionWithProfilesRecord> {
    try {
      return await prisma.$transaction(async (tx) => {
        const created = await tx.roommateConnection.create({
          data: {
            senderProfileId: input.senderProfileId,
            receiverProfileId: input.receiverProfileId,
            matchScore: input.matchScore,
            message: input.message,
            status: ROOMMATE_CONNECTION_STATUS.PENDING,
          },
          select: ROOMMATE_CONNECTION_SELECT,
        });

        await createNotification(tx, buildNotification(created.id));
        return created;
      });
    } catch (error) {
      if (isUniqueConstraintError(error)) {
        throw new ApiError(
          409,
          'CONNECTION_ALREADY_EXISTS',
          'Giữa hai hồ sơ đã tồn tại lời mời đang chờ hoặc kết nối đang hoạt động',
        );
      }
      throw error;
    }
  }

  public static async listConnectionsByProfileId(
    myProfileId: string,
    query: ListRoommateConnectionsQuery,
  ): Promise<{ items: RoommateConnectionWithProfilesRecord[]; totalItems: number }> {
    const directionFilter: Prisma.RoommateConnectionWhereInput =
      query.direction === ROOMMATE_CONNECTION_DIRECTION.SENT
        ? { senderProfileId: myProfileId }
        : query.direction === ROOMMATE_CONNECTION_DIRECTION.RECEIVED
          ? { receiverProfileId: myProfileId }
          : {
              OR: [{ senderProfileId: myProfileId }, { receiverProfileId: myProfileId }],
            };

    const where: Prisma.RoommateConnectionWhereInput = {
      ...directionFilter,
      ...(query.status !== undefined ? { status: query.status } : {}),
    };

    const skip = (query.page - 1) * query.pageSize;

    const [items, totalItems] = await Promise.all([
      prisma.roommateConnection.findMany({
        where,
        orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
        skip,
        take: query.pageSize,
        select: ROOMMATE_CONNECTION_SELECT,
      }),
      prisma.roommateConnection.count({ where }),
    ]);

    return { items, totalItems };
  }

  public static async transitionStatusWithNotification(
    input: TransitionConnectionStatusRepoInput,
  ): Promise<RoommateConnectionWithProfilesRecord> {
    return prisma.$transaction(async (tx) => {
      const updatedCount = await tx.roommateConnection.updateMany({
        where: {
          id: input.connectionId,
          status: input.expectedStatus,
          ...(input.requireActiveTenants
            ? {
                senderProfile: {
                  user: { role: 'TENANT', accountStatus: 'ACTIVE' },
                },
                receiverProfile: {
                  user: { role: 'TENANT', accountStatus: 'ACTIVE' },
                },
              }
            : {}),
        },
        data: {
          status: input.nextStatus,
          respondedAt: input.respondedAt,
          ...(input.acceptedAt !== undefined ? { acceptedAt: input.acceptedAt } : {}),
          ...(input.matchScore !== undefined ? { matchScore: input.matchScore } : {}),
        },
      });

      if (updatedCount.count === 0) {
        if (input.requireActiveTenants) {
          const current = await tx.roommateConnection.findUnique({
            where: { id: input.connectionId },
            select: {
              status: true,
              senderProfile: {
                select: { user: { select: { role: true, accountStatus: true } } },
              },
              receiverProfile: {
                select: { user: { select: { role: true, accountStatus: true } } },
              },
            },
          });

          if (
            current &&
            current.status === input.expectedStatus &&
            (current.senderProfile.user.role !== 'TENANT' ||
              current.senderProfile.user.accountStatus !== 'ACTIVE' ||
              current.receiverProfile.user.role !== 'TENANT' ||
              current.receiverProfile.user.accountStatus !== 'ACTIVE')
          ) {
            throw new ApiError(
              409,
              'ROOMMATE_COUNTERPART_INACTIVE',
              'Tài khoản đối phương hiện không còn hoạt động',
            );
          }
        }

        throw new ApiError(
          409,
          'CONNECTION_INVALID_STATUS',
          'Trạng thái kết nối hiện tại không cho phép thực hiện thao tác này',
        );
      }

      const updated = await tx.roommateConnection.findUniqueOrThrow({
        where: { id: input.connectionId },
        select: ROOMMATE_CONNECTION_SELECT,
      });

      await createNotification(tx, input.notification);
      return updated;
    });
  }
}
