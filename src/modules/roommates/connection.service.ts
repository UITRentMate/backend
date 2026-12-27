import {
  ROOMMATE_CONNECTION_STATUS,
  ROOMMATE_NOTIFICATION_EVENT_TYPE,
  ROOMMATE_PROFILE_STATUS,
} from '../../common/constants/roommate.constants';
import { ApiError } from '../../common/errors/api-error';
import { mapToRoommateConnectionDTO } from './connection.mapper';
import { ConnectionRepository } from './connection.repository';
import type {
  CreateRoommateConnectionInput,
  ListRoommateConnectionsQuery,
  PaginatedRoommateConnectionsDTO,
  RoommateConnectionDTO,
  RoommateConnectionWithProfilesRecord,
} from './connection.types';
import {
  calculateRoommateCompatibility,
  passesTwoWayHardFilter,
} from './roommate-compatibility';
import { toCompatibilityProfileInput } from './roommate.mapper';
import { RoommateRepository } from './roommate.repository';
import type { RoommateProfileWithUserRecord } from './roommate.types';

async function requireCallerProfile(userId: string): Promise<RoommateProfileWithUserRecord> {
  const myProfile = await RoommateRepository.findProfileByUserId(userId);
  if (!myProfile) {
    throw new ApiError(
      422,
      'ROOMMATE_PROFILE_REQUIRED',
      'Vui lòng tạo hồ sơ ở ghép trước khi thực hiện thao tác kết nối',
    );
  }
  return myProfile;
}

async function requireParticipantConnection(
  connectionId: string,
  myProfileId: string,
): Promise<RoommateConnectionWithProfilesRecord> {
  const connection = await ConnectionRepository.findConnectionById(connectionId);
  if (
    !connection ||
    (connection.senderProfileId !== myProfileId &&
      connection.receiverProfileId !== myProfileId)
  ) {
    throw new ApiError(404, 'ROOMMATE_CONNECTION_NOT_FOUND', 'Kết nối ở ghép không tồn tại');
  }
  return connection;
}

function isActiveTenantProfile(profile: RoommateProfileWithUserRecord): boolean {
  return profile.user.role === 'TENANT' && profile.user.accountStatus === 'ACTIVE';
}

async function resolveEligibleReceiver(
  senderProfile: RoommateProfileWithUserRecord,
  receiverProfileId: string,
): Promise<RoommateProfileWithUserRecord> {
  if (receiverProfileId === senderProfile.id) {
    throw new ApiError(
      404,
      'ROOMMATE_CANDIDATE_NOT_FOUND',
      'Hồ sơ ứng viên không tồn tại hoặc không khả dụng',
    );
  }

  const receiverProfile = await RoommateRepository.findProfileWithUserById(receiverProfileId);
  if (
    !receiverProfile ||
    !isActiveTenantProfile(receiverProfile) ||
    receiverProfile.status !== ROOMMATE_PROFILE_STATUS.SEARCHING
  ) {
    throw new ApiError(
      404,
      'ROOMMATE_CANDIDATE_NOT_FOUND',
      'Hồ sơ ứng viên không tồn tại hoặc không khả dụng',
    );
  }

  return receiverProfile;
}

export class ConnectionService {
  public static async createConnection(
    userId: string,
    input: CreateRoommateConnectionInput,
  ): Promise<RoommateConnectionDTO> {
    const senderProfile = await requireCallerProfile(userId);
    if (senderProfile.status !== ROOMMATE_PROFILE_STATUS.SEARCHING) {
      throw new ApiError(
        422,
        'ROOMMATE_PROFILE_PAUSED',
        'Vui lòng bật trạng thái đang tìm bạn trước khi gửi lời mời kết nối',
      );
    }

    const receiverProfile = await resolveEligibleReceiver(
      senderProfile,
      input.receiverProfileId,
    );

    const senderCompat = toCompatibilityProfileInput(senderProfile);
    const receiverCompat = toCompatibilityProfileInput(receiverProfile);
    if (!passesTwoWayHardFilter(senderCompat, receiverCompat)) {
      throw new ApiError(
        422,
        'ROOMMATE_HARD_FILTER_MISMATCH',
        'Hồ sơ của bạn và ứng viên không đáp ứng tiêu chí lọc cứng 2 chiều',
      );
    }

    const existingActive = await ConnectionRepository.findActivePair(
      senderProfile.id,
      receiverProfile.id,
    );
    if (existingActive) {
      throw new ApiError(
        409,
        'CONNECTION_ALREADY_EXISTS',
        'Giữa hai hồ sơ đã tồn tại lời mời đang chờ hoặc kết nối đang hoạt động',
      );
    }

    const { matchScore } = calculateRoommateCompatibility(senderCompat, receiverCompat);
    const created = await ConnectionRepository.createConnectionWithNotification(
      {
        senderProfileId: senderProfile.id,
        receiverProfileId: receiverProfile.id,
        matchScore,
        message: input.message,
      },
      (connectionId) => ({
        recipientId: receiverProfile.userId,
        eventType: ROOMMATE_NOTIFICATION_EVENT_TYPE.ROOMMATE_CONNECTION_RECEIVED,
        title: `${senderProfile.user.fullName} đã gửi lời mời kết nối ở ghép`,
        payload: {
          content: input.message ?? 'Bạn có một lời mời kết nối ở ghép mới.',
          actionUrl: '/roommates',
          relatedEntityType: 'ROOMMATE_CONNECTION',
          relatedEntityId: connectionId,
          metadata: {
            connectionId,
            senderProfileId: senderProfile.id,
            senderName: senderProfile.user.fullName,
            matchScore,
          },
        },
      }),
    );

    return mapToRoommateConnectionDTO(created, senderProfile.id);
  }

  public static async listConnections(
    userId: string,
    query: ListRoommateConnectionsQuery,
  ): Promise<PaginatedRoommateConnectionsDTO> {
    const myProfile = await requireCallerProfile(userId);
    const { items, totalItems } = await ConnectionRepository.listConnectionsByProfileId(
      myProfile.id,
      query,
    );

    return {
      items: items.map((record) => mapToRoommateConnectionDTO(record, myProfile.id)),
      page: query.page,
      pageSize: query.pageSize,
      totalItems,
      totalPages: totalItems === 0 ? 0 : Math.ceil(totalItems / query.pageSize),
    };
  }

  public static async acceptConnection(
    userId: string,
    connectionId: string,
  ): Promise<RoommateConnectionDTO> {
    const myProfile = await requireCallerProfile(userId);
    const connection = await requireParticipantConnection(connectionId, myProfile.id);

    if (connection.receiverProfileId !== myProfile.id) {
      throw new ApiError(
        403,
        'ROOMMATE_CONNECTION_FORBIDDEN',
        'Chỉ người nhận lời mời mới có quyền chấp nhận kết nối',
      );
    }

    if (connection.status !== ROOMMATE_CONNECTION_STATUS.PENDING) {
      throw new ApiError(
        409,
        'CONNECTION_INVALID_STATUS',
        'Lời mời kết nối không còn ở trạng thái chờ phản hồi',
      );
    }

    if (
      !isActiveTenantProfile(connection.senderProfile) ||
      !isActiveTenantProfile(connection.receiverProfile)
    ) {
      throw new ApiError(
        409,
        'ROOMMATE_COUNTERPART_INACTIVE',
        'Tài khoản đối phương hiện không còn hoạt động',
      );
    }

    const { matchScore } = calculateRoommateCompatibility(
      toCompatibilityProfileInput(connection.senderProfile),
      toCompatibilityProfileInput(connection.receiverProfile),
    );
    const now = new Date();

    const updated = await ConnectionRepository.transitionStatusWithNotification({
      connectionId: connection.id,
      expectedStatus: ROOMMATE_CONNECTION_STATUS.PENDING,
      nextStatus: ROOMMATE_CONNECTION_STATUS.ACCEPTED,
      matchScore,
      acceptedAt: now,
      respondedAt: now,
      requireActiveTenants: true,
      notification: {
        recipientId: connection.senderProfile.userId,
        eventType: ROOMMATE_NOTIFICATION_EVENT_TYPE.ROOMMATE_CONNECTION_ACCEPTED,
        title: `${connection.receiverProfile.user.fullName} đã chấp nhận lời mời kết nối ở ghép`,
        payload: {
          content: 'Hai bạn đã kết nối ở ghép 1-1 và mở khóa thông tin liên lạc.',
          actionUrl: '/roommates',
          relatedEntityType: 'ROOMMATE_CONNECTION',
          relatedEntityId: connection.id,
          metadata: {
            connectionId: connection.id,
            receiverProfileId: connection.receiverProfileId,
            receiverName: connection.receiverProfile.user.fullName,
            matchScore,
          },
        },
      },
    });

    return mapToRoommateConnectionDTO(updated, myProfile.id);
  }

  public static async rejectConnection(
    userId: string,
    connectionId: string,
  ): Promise<RoommateConnectionDTO> {
    const myProfile = await requireCallerProfile(userId);
    const connection = await requireParticipantConnection(connectionId, myProfile.id);

    if (connection.receiverProfileId !== myProfile.id) {
      throw new ApiError(
        403,
        'ROOMMATE_CONNECTION_FORBIDDEN',
        'Chỉ người nhận lời mời mới có quyền từ chối kết nối',
      );
    }

    if (connection.status !== ROOMMATE_CONNECTION_STATUS.PENDING) {
      throw new ApiError(
        409,
        'CONNECTION_INVALID_STATUS',
        'Lời mời kết nối không còn ở trạng thái chờ phản hồi',
      );
    }

    const updated = await ConnectionRepository.transitionStatusWithNotification({
      connectionId: connection.id,
      expectedStatus: ROOMMATE_CONNECTION_STATUS.PENDING,
      nextStatus: ROOMMATE_CONNECTION_STATUS.REJECTED,
      respondedAt: new Date(),
      notification: {
        recipientId: connection.senderProfile.userId,
        eventType: ROOMMATE_NOTIFICATION_EVENT_TYPE.ROOMMATE_CONNECTION_REJECTED,
        title: `${connection.receiverProfile.user.fullName} đã từ chối lời mời kết nối ở ghép`,
        payload: {
          content: 'Lời mời kết nối ở ghép của bạn đã bị từ chối.',
          actionUrl: '/roommates',
          relatedEntityType: 'ROOMMATE_CONNECTION',
          relatedEntityId: connection.id,
          metadata: {
            connectionId: connection.id,
            receiverProfileId: connection.receiverProfileId,
          },
        },
      },
    });

    return mapToRoommateConnectionDTO(updated, myProfile.id);
  }

  public static async cancelConnection(
    userId: string,
    connectionId: string,
  ): Promise<RoommateConnectionDTO> {
    const myProfile = await requireCallerProfile(userId);
    const connection = await requireParticipantConnection(connectionId, myProfile.id);
    const isSender = connection.senderProfileId === myProfile.id;

    if (connection.status === ROOMMATE_CONNECTION_STATUS.PENDING && !isSender) {
      throw new ApiError(
        403,
        'ROOMMATE_CONNECTION_FORBIDDEN',
        'Chỉ người gửi mới có quyền hủy lời mời đang chờ phản hồi',
      );
    }

    if (
      connection.status !== ROOMMATE_CONNECTION_STATUS.PENDING &&
      connection.status !== ROOMMATE_CONNECTION_STATUS.ACCEPTED
    ) {
      throw new ApiError(
        409,
        'CONNECTION_INVALID_STATUS',
        'Trạng thái kết nối hiện tại không thể hủy hoặc ngắt kết nối',
      );
    }

    const isPending = connection.status === ROOMMATE_CONNECTION_STATUS.PENDING;
    const recipientUserId = isSender
      ? connection.receiverProfile.userId
      : connection.senderProfile.userId;

    const updated = await ConnectionRepository.transitionStatusWithNotification({
      connectionId: connection.id,
      expectedStatus: connection.status,
      nextStatus: ROOMMATE_CONNECTION_STATUS.CANCELLED,
      respondedAt: new Date(),
      notification: {
        recipientId: recipientUserId,
        eventType: ROOMMATE_NOTIFICATION_EVENT_TYPE.ROOMMATE_CONNECTION_CANCELLED,
        title: isPending
          ? `${myProfile.user.fullName} đã hủy lời mời kết nối ở ghép`
          : `${myProfile.user.fullName} đã ngắt kết nối ở ghép 1-1`,
        payload: {
          content: isPending
            ? 'Lời mời kết nối ở ghép đang chờ đã được người gửi hủy.'
            : 'Kết nối ở ghép 1-1 đã bị ngắt và quyền mở khóa liên lạc đã được thu hồi.',
          actionUrl: '/roommates',
          relatedEntityType: 'ROOMMATE_CONNECTION',
          relatedEntityId: connection.id,
          metadata: {
            connectionId: connection.id,
            cancelledByProfileId: myProfile.id,
          },
        },
      },
    });

    return mapToRoommateConnectionDTO(updated, myProfile.id);
  }
}
