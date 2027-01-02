import { Prisma } from '@prisma/client';
import { prisma } from '../../infrastructure/database/prisma';
import { ApiError } from '../../common/errors/api-error';
import { NOTIFICATION_EVENT_TYPE } from '../../common/constants/phase3-status';
import { createNotification } from '../../common/utils/notification.util';
import { ViewingAppointmentRepository } from './viewing-appointment.repository';
import {
  mapToViewingAppointmentItemDTO,
  mapToViewingAppointmentDetailDTO,
  mapToViewingSlotDTO,
} from './viewing-appointment.mapper';
import {
  DEFAULT_VIEWING_DURATION_MINUTES,
  VIEWING_SOURCE,
  VIEWING_STATUS,
  type CreateViewingAppointmentInput,
  type CreateExternalViewingAppointmentInput,
  type ConfirmViewingAppointmentInput,
  type RescheduleViewingAppointmentInput,
  type RejectViewingAppointmentInput,
  type CancelViewingAppointmentInput,
  type ViewingAppointmentListQuery,
  type CreateViewingAppointmentResponseDTO,
  type CreateExternalViewingAppointmentResponseDTO,
  type ConfirmViewingAppointmentResponseDTO,
  type RescheduleViewingAppointmentResponseDTO,
  type CompleteViewingAppointmentResponseDTO,
  type RejectViewingAppointmentResponseDTO,
  type CancelViewingAppointmentResponseDTO,
  type PaginatedViewingAppointmentsDTO,
  type ViewingAppointmentDetailDTO,
} from './viewing-appointment.types';

function formatRoomLabel(roomCode?: string | null, propertyName?: string | null): string {
  if (roomCode && propertyName) {
    return `phòng ${roomCode} (${propertyName})`;
  }
  if (roomCode) {
    return `phòng ${roomCode}`;
  }
  return 'phòng trọ';
}

function buildViewingNotificationPayload(
  appointmentId: string,
  content: string,
  actionUrl: string,
  metadata?: Record<string, Prisma.InputJsonValue | null | undefined>,
) {
  return {
    content,
    actionUrl,
    relatedEntityType: 'VIEWING_APPOINTMENT',
    relatedEntityId: appointmentId,
    ...(metadata ? { metadata } : {}),
  };
}

function assertRoomAvailableForViewing(
  room: {
    adminLocked: boolean;
    isArchived: boolean;
    occupancyStatus: string;
    property: {
      status: string;
      landlord?: { accountStatus?: string } | null;
    };
  },
  options: { checkLandlordAccount: boolean; message: string },
): void {
  if (
    room.adminLocked ||
    room.isArchived ||
    room.property.status !== 'ACTIVE' ||
    room.occupancyStatus !== 'VACANT' ||
    (options.checkLandlordAccount &&
      room.property.landlord?.accountStatus !== undefined &&
      room.property.landlord.accountStatus !== 'ACTIVE')
  ) {
    throw new ApiError(409, 'ROOM_UNAVAILABLE_FOR_VIEWING', options.message);
  }
}

export class ViewingAppointmentService {
  /**
   * Tạo lịch hẹn xem phòng mới (VIEW-01)
   */
  public static async createAppointment(
    tenantId: string,
    input: CreateViewingAppointmentInput,
  ): Promise<CreateViewingAppointmentResponseDTO> {
    // Lấy thông tin user để dự phòng contactPhone nếu client không truyền
    const tenantUser = await prisma.user.findUnique({
      where: { id: tenantId },
      select: { id: true, phone: true },
    });

    if (!tenantUser) {
      throw new ApiError(401, 'UNAUTHORIZED', 'Tài khoản không tồn tại hoặc phiên đăng nhập không hợp lệ');
    }

    const contactPhone = input.contactPhone ?? tenantUser.phone;
    if (!contactPhone) {
      throw new ApiError(400, 'VALIDATION_ERROR', 'Cần cung cấp số điện thoại liên hệ hợp lệ', {
        contactPhone: ['Số điện thoại liên hệ là bắt buộc'],
      });
    }

    // Kiểm tra điều kiện công khai của phòng trọ
    const room = await ViewingAppointmentRepository.validateRoomPublicEligibility(input.roomId);
    if (!room) {
      throw new ApiError(
        404,
        'ROOM_NOT_FOUND',
        'Phòng trọ không tồn tại hoặc không khả dụng để đặt lịch xem phòng',
      );
    }

    // Không cho phép chủ trọ tự đặt lịch xem phòng của chính mình
    if (room.property.landlordId === tenantId) {
      throw new ApiError(
        400,
        'VALIDATION_ERROR',
        'Chủ trọ không thể tự đặt lịch xem phòng của chính mình',
        { roomId: ['Bạn không thể đặt lịch xem phòng thuộc sở hữu của mình'] },
      );
    }

    // Kiểm tra lịch PENDING trùng lặp của cùng người thuê và phòng
    const hasPending = await ViewingAppointmentRepository.hasPendingAppointmentForRoom(
      input.roomId,
      tenantId,
    );
    if (hasPending) {
      throw new ApiError(
        409,
        'DUPLICATE_APPOINTMENT',
        'Bạn đã có một lịch hẹn xem phòng đang chờ xử lý cho phòng trọ này',
      );
    }

    // Tạo lịch, các slot đề xuất và thông báo In-App trong cùng một transaction
    const roomLabel = formatRoomLabel(room.roomCode, room.property.name);
    let appointment: Awaited<ReturnType<typeof ViewingAppointmentRepository.createAppointmentWithSlots>>;
    try {
      appointment = await prisma.$transaction(async (tx) => {
        const created = await ViewingAppointmentRepository.createAppointmentWithSlots(
          tenantId,
          contactPhone,
          input,
          tx,
        );

        if (room.property.landlordId) {
          await createNotification(tx, {
            recipientId: room.property.landlordId,
            title: 'Có lịch hẹn xem phòng mới',
            eventType: NOTIFICATION_EVENT_TYPE.VIEWING_APPOINTMENT_CREATED,
            payload: buildViewingNotificationPayload(
              created.id,
              `Người thuê vừa đặt lịch hẹn xem ${roomLabel}.`,
              `/landlord/viewing-appointments/${created.id}`,
            ),
          });
        }

        return created;
      });
    } catch (error) {
      if (error && typeof error === 'object' && 'code' in error && error.code === 'P2002') {
        throw new ApiError(
          409,
          'DUPLICATE_APPOINTMENT',
          'Bạn đã có một lịch hẹn xem phòng đang chờ xử lý cho phòng trọ này',
        );
      }
      throw error;
    }

    return {
      appointmentId: appointment.id,
      status: appointment.status,
    };
  }

  /**
   * Lấy danh sách lịch hẹn theo phân quyền người thuê / chủ trọ (VIEW-02)
   */
  public static async getAppointmentList(
    user: { id: string; role: string },
    query: ViewingAppointmentListQuery,
  ): Promise<PaginatedViewingAppointmentsDTO> {
    const { items, total } = await ViewingAppointmentRepository.findAppointmentsList(user, query);

    const mappedItems = items.map(mapToViewingAppointmentItemDTO);
    const totalPages = Math.ceil(total / query.pageSize) || (total === 0 ? 0 : 1);

    return {
      items: mappedItems,
      total,
      page: query.page,
      pageSize: query.pageSize,
      totalPages,
    };
  }

  /**
   * Xem chi tiết một lịch hẹn xem phòng (VIEW-03)
   */
  public static async getAppointmentDetail(
    user: { id: string; role: string },
    appointmentId: string,
  ): Promise<ViewingAppointmentDetailDTO> {
    const appointment = await ViewingAppointmentRepository.findAppointmentById(appointmentId);

    if (!appointment) {
      throw new ApiError(
        404,
        'APPOINTMENT_NOT_FOUND',
        'Lịch hẹn không tồn tại hoặc bạn không có quyền truy cập',
      );
    }

    // Kiểm tra phân quyền truy cập:
    // Chủ trọ chỉ xem lịch thuộc phòng do mình sở hữu
    // Người thuê chỉ xem lịch do mình tạo
    const isLandlordOwner =
      user.role === 'LANDLORD' && appointment.room?.property?.landlordId === user.id;
    const isTenantOwner = appointment.tenantId !== null && appointment.tenantId === user.id;

    if (!isLandlordOwner && !isTenantOwner) {
      throw new ApiError(
        404,
        'APPOINTMENT_NOT_FOUND',
        'Lịch hẹn không tồn tại hoặc bạn không có quyền truy cập',
      );
    }

    return mapToViewingAppointmentDetailDTO(appointment);
  }

  /**
   * Chủ trọ xác nhận lịch hẹn xem phòng (VIEW-04)
   */
  public static async confirmAppointment(
    landlordId: string,
    appointmentId: string,
    input: ConfirmViewingAppointmentInput,
  ): Promise<ConfirmViewingAppointmentResponseDTO> {
    const appointment = await ViewingAppointmentRepository.findAppointmentById(appointmentId);

    if (!appointment || appointment.room?.property?.landlordId !== landlordId) {
      throw new ApiError(
        404,
        'APPOINTMENT_NOT_FOUND',
        'Lịch hẹn không tồn tại hoặc bạn không có quyền truy cập',
      );
    }

    if (appointment.status === VIEWING_STATUS.CONFIRMED) {
      throw new ApiError(409, 'CONFLICT', 'Lịch hẹn đã được xác nhận trước đó');
    }

    if (appointment.status === VIEWING_STATUS.REJECTED) {
      throw new ApiError(409, 'CONFLICT', 'Không thể xác nhận lịch hẹn đã bị từ chối');
    }

    if (appointment.status === VIEWING_STATUS.CANCELLED) {
      throw new ApiError(409, 'CONFLICT', 'Không thể xác nhận lịch hẹn đã bị hủy');
    }

    if (appointment.status !== VIEWING_STATUS.PENDING) {
      throw new ApiError(
        409,
        'CONFLICT',
        'Chỉ có thể xác nhận lịch hẹn đang chờ xác nhận',
      );
    }

    const slotExists = appointment.timeOptions.some((s) => s.id === input.selectedSlotId);
    if (!slotExists) {
      throw new ApiError(
        400,
        'VALIDATION_ERROR',
        'Khung giờ được chọn không thuộc danh sách đề xuất của lịch hẹn này',
        { selectedSlotId: ['Mã khung giờ không thuộc lịch hẹn này'] },
      );
    }

    // Thực hiện xác nhận an toàn chống double-booking và phát thông báo trong cùng Serializable transaction
    let updated: Awaited<ReturnType<typeof ViewingAppointmentRepository.confirmAppointmentSelection>>;
    try {
      updated = await prisma.$transaction(
        async (tx) => {
          const txAppointment = await ViewingAppointmentRepository.findAppointmentById(appointmentId, tx);

          if (!txAppointment || txAppointment.room?.property?.landlordId !== landlordId) {
            throw new ApiError(
              404,
              'APPOINTMENT_NOT_FOUND',
              'Lịch hẹn không tồn tại hoặc bạn không có quyền truy cập',
            );
          }

          if (txAppointment.status !== VIEWING_STATUS.PENDING) {
            throw new ApiError(
              409,
              'CONFLICT',
              'Không thể xác nhận lịch hẹn ở trạng thái hiện tại',
            );
          }

          const chosenSlot = txAppointment.timeOptions.find((slot) => slot.id === input.selectedSlotId);
          if (!chosenSlot) {
            throw new ApiError(
              400,
              'VALIDATION_ERROR',
              'Khung giờ được chọn không thuộc danh sách đề xuất của lịch hẹn này',
              { selectedSlotId: ['Mã khung giờ không thuộc lịch hẹn này'] },
            );
          }

          assertRoomAvailableForViewing(txAppointment.room, {
            checkLandlordAccount: txAppointment.tenantId !== null,
            message: 'Phòng hiện không còn khả dụng để xem phòng',
          });

          const slotStart = chosenSlot.startAt;
          const durationMs = DEFAULT_VIEWING_DURATION_MINUTES * 60 * 1000;
          const conflictingAppointment =
            await ViewingAppointmentRepository.findConflictingConfirmedAppointment(
              appointmentId,
              txAppointment.roomId,
              new Date(slotStart.getTime() - durationMs),
              new Date(slotStart.getTime() + durationMs),
              tx,
            );

          if (conflictingAppointment) {
            throw new ApiError(
              409,
              'SLOT_CONFLICT',
              'Khung giờ này đã bị trùng với một lịch hẹn khác đã xác nhận cho phòng này',
            );
          }

          const confirmed = await ViewingAppointmentRepository.confirmAppointmentSelection(
            appointmentId,
            input.selectedSlotId,
            tx,
          );

          const roomLabel = formatRoomLabel(
            txAppointment.room?.roomCode,
            txAppointment.room?.property?.name,
          );
          if (txAppointment.tenantId) {
            await createNotification(tx, {
              recipientId: txAppointment.tenantId,
              title: 'Lịch hẹn xem phòng đã được xác nhận',
              eventType: NOTIFICATION_EVENT_TYPE.VIEWING_APPOINTMENT_CONFIRMED,
              payload: buildViewingNotificationPayload(
                appointmentId,
                `Chủ trọ đã xác nhận lịch hẹn xem ${roomLabel}.`,
                `/viewing-appointments/${appointmentId}`,
                {
                  selectedSlotId: input.selectedSlotId,
                  startAt: chosenSlot.startAt.toISOString(),
                },
              ),
            });
          }

          return confirmed;
        },
        { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
      );
    } catch (error) {
      if (error && typeof error === 'object' && 'code' in error && error.code === 'P2034') {
        const current = await ViewingAppointmentRepository.findAppointmentStatusById(appointmentId);
        if (current && current.status !== VIEWING_STATUS.PENDING) {
          throw new ApiError(409, 'CONFLICT', 'Lịch hẹn đã được xử lý bởi một yêu cầu đồng thời khác');
        }
        throw new ApiError(
          409,
          'SLOT_CONFLICT',
          'Khung giờ này vừa được xác nhận cho một lịch hẹn khác của phòng',
        );
      }
      throw error;
    }

    return {
      appointmentId: updated.id,
      status: VIEWING_STATUS.CONFIRMED,
      selectedSlot: mapToViewingSlotDTO(updated.selectedSlot!),
    };
  }

  /**
   * Chủ trọ tạo lịch hẹn cho khách vãng lai (EXTERNAL) ở trạng thái CONFIRMED
   */
  public static async createExternalAppointment(
    landlordId: string,
    input: CreateExternalViewingAppointmentInput,
  ): Promise<CreateExternalViewingAppointmentResponseDTO> {
    const slotStart = new Date(input.slotStartAt);
    const durationMs = DEFAULT_VIEWING_DURATION_MINUTES * 60 * 1000;

    try {
      const created = await prisma.$transaction(
        async (tx) => {
          const room = await ViewingAppointmentRepository.findRoomOwnedByLandlord(
            input.roomId,
            landlordId,
            tx,
          );
          if (!room) {
            throw new ApiError(
              404,
              'ROOM_NOT_FOUND',
              'Phòng trọ không tồn tại hoặc không thuộc quyền quản lý của bạn',
            );
          }

          assertRoomAvailableForViewing(room, {
            checkLandlordAccount: false,
            message: 'Phòng hiện không khả dụng để đặt lịch xem phòng',
          });

          const conflict = await ViewingAppointmentRepository.findConflictingConfirmedAppointment(
            null,
            input.roomId,
            new Date(slotStart.getTime() - durationMs),
            new Date(slotStart.getTime() + durationMs),
            tx,
          );
          if (conflict) {
            throw new ApiError(
              409,
              'SLOT_CONFLICT',
              'Khung giờ này đã bị trùng với một lịch hẹn khác đã xác nhận cho phòng này',
            );
          }

          return ViewingAppointmentRepository.createExternalAppointmentWithSlot(
            landlordId,
            input,
            tx,
          );
        },
        { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
      );

      return {
        appointmentId: created.id,
        status: VIEWING_STATUS.CONFIRMED,
        source: VIEWING_SOURCE.EXTERNAL,
        guestName: created.guestName ?? input.guestName,
        contactPhone: created.contactPhone,
        selectedSlot: mapToViewingSlotDTO(created.selectedSlot!),
      };
    } catch (error) {
      if (error && typeof error === 'object' && 'code' in error && error.code === 'P2034') {
        throw new ApiError(
          409,
          'SLOT_CONFLICT',
          'Khung giờ này vừa được xác nhận cho một lịch hẹn khác của phòng',
        );
      }
      throw error;
    }
  }

  /**
   * Chủ trọ đổi khung giờ xem phòng (PENDING/CONFIRMED -> CONFIRMED)
   */
  public static async rescheduleAppointment(
    landlordId: string,
    appointmentId: string,
    input: RescheduleViewingAppointmentInput,
  ): Promise<RescheduleViewingAppointmentResponseDTO> {
    const slotStart = new Date(input.slotStartAt);
    const durationMs = DEFAULT_VIEWING_DURATION_MINUTES * 60 * 1000;

    try {
      const updated = await prisma.$transaction(
        async (tx) => {
          const txAppointment = await ViewingAppointmentRepository.findAppointmentById(
            appointmentId,
            tx,
          );
          if (!txAppointment || txAppointment.room?.property?.landlordId !== landlordId) {
            throw new ApiError(
              404,
              'APPOINTMENT_NOT_FOUND',
              'Lịch hẹn không tồn tại hoặc bạn không có quyền truy cập',
            );
          }

          if (
            txAppointment.status !== VIEWING_STATUS.PENDING &&
            txAppointment.status !== VIEWING_STATUS.CONFIRMED
          ) {
            throw new ApiError(
              409,
              'CONFLICT',
              'Không thể dời lịch hẹn ở trạng thái hiện tại',
            );
          }

          assertRoomAvailableForViewing(txAppointment.room, {
            checkLandlordAccount: txAppointment.tenantId !== null,
            message: 'Phòng hiện không còn khả dụng để xem phòng',
          });

          const conflict = await ViewingAppointmentRepository.findConflictingConfirmedAppointment(
            appointmentId,
            txAppointment.roomId,
            new Date(slotStart.getTime() - durationMs),
            new Date(slotStart.getTime() + durationMs),
            tx,
          );
          if (conflict) {
            throw new ApiError(
              409,
              'SLOT_CONFLICT',
              'Khung giờ này đã bị trùng với một lịch hẹn khác đã xác nhận cho phòng này',
            );
          }

          const rescheduled = await ViewingAppointmentRepository.rescheduleAppointmentSlot(
            appointmentId,
            landlordId,
            input.slotStartAt,
            input.note,
            tx,
          );

          if (txAppointment.tenantId) {
            const roomLabel = formatRoomLabel(
              txAppointment.room?.roomCode,
              txAppointment.room?.property?.name,
            );
            await createNotification(tx, {
              recipientId: txAppointment.tenantId,
              title: 'Lịch hẹn xem phòng đã được đổi giờ',
              eventType: NOTIFICATION_EVENT_TYPE.VIEWING_APPOINTMENT_RESCHEDULED,
              payload: buildViewingNotificationPayload(
                appointmentId,
                `Chủ trọ đã cập nhật khung giờ xem ${roomLabel}.`,
                `/viewing-appointments/${appointmentId}`,
                { startAt: slotStart.toISOString() },
              ),
            });
          }

          return rescheduled;
        },
        { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
      );

      return {
        appointmentId: updated.id,
        status: VIEWING_STATUS.CONFIRMED,
        selectedSlot: mapToViewingSlotDTO(updated.selectedSlot!),
        note: updated.note ?? null,
      };
    } catch (error) {
      if (error && typeof error === 'object' && 'code' in error && error.code === 'P2034') {
        const current = await ViewingAppointmentRepository.findAppointmentStatusById(appointmentId);
        if (
          current &&
          current.status !== VIEWING_STATUS.PENDING &&
          current.status !== VIEWING_STATUS.CONFIRMED
        ) {
          throw new ApiError(409, 'CONFLICT', 'Lịch hẹn đã được xử lý bởi một yêu cầu đồng thời khác');
        }
        throw new ApiError(
          409,
          'SLOT_CONFLICT',
          'Khung giờ này vừa được xác nhận cho một lịch hẹn khác của phòng',
        );
      }
      throw error;
    }
  }

  /**
   * Chủ trọ đánh dấu hoàn tất buổi xem phòng (CONFIRMED -> COMPLETED)
   */
  public static async completeAppointment(
    landlordId: string,
    appointmentId: string,
  ): Promise<CompleteViewingAppointmentResponseDTO> {
    const appointment = await ViewingAppointmentRepository.findAppointmentById(appointmentId);
    if (!appointment || appointment.room?.property?.landlordId !== landlordId) {
      throw new ApiError(
        404,
        'APPOINTMENT_NOT_FOUND',
        'Lịch hẹn không tồn tại hoặc bạn không có quyền truy cập',
      );
    }

    if (appointment.status !== VIEWING_STATUS.CONFIRMED) {
      throw new ApiError(
        409,
        'CONFLICT',
        'Chỉ có thể hoàn tất lịch hẹn đã được xác nhận',
      );
    }

    const roomLabel = formatRoomLabel(appointment.room?.roomCode, appointment.room?.property?.name);
    await prisma.$transaction(async (tx) => {
      const result = await ViewingAppointmentRepository.completeAppointment(appointmentId, tx);
      if (result.count === 0) {
        throw new ApiError(409, 'CONFLICT', 'Lịch hẹn không còn ở trạng thái đã xác nhận');
      }

      if (appointment.tenantId) {
        await createNotification(tx, {
          recipientId: appointment.tenantId,
          title: 'Buổi xem phòng đã hoàn tất',
          eventType: NOTIFICATION_EVENT_TYPE.VIEWING_APPOINTMENT_COMPLETED,
          payload: buildViewingNotificationPayload(
            appointmentId,
            `Chủ trọ đã đánh dấu hoàn tất buổi xem ${roomLabel}.`,
            `/viewing-appointments/${appointmentId}`,
          ),
        });
      }
    });

    return {
      appointmentId,
      status: VIEWING_STATUS.COMPLETED,
    };
  }

  /**
   * Chủ trọ từ chối lịch hẹn xem phòng (VIEW-06)
   */
  public static async rejectAppointment(
    landlordId: string,
    appointmentId: string,
    input: RejectViewingAppointmentInput,
  ): Promise<RejectViewingAppointmentResponseDTO> {
    const appointment = await ViewingAppointmentRepository.findAppointmentById(appointmentId);

    if (!appointment || appointment.room?.property?.landlordId !== landlordId) {
      throw new ApiError(
        404,
        'APPOINTMENT_NOT_FOUND',
        'Lịch hẹn không tồn tại hoặc bạn không có quyền truy cập',
      );
    }

    if (appointment.status === VIEWING_STATUS.CONFIRMED) {
      throw new ApiError(409, 'CONFLICT', 'Không thể từ chối lịch hẹn đã được xác nhận');
    }

    if (appointment.status === VIEWING_STATUS.REJECTED) {
      throw new ApiError(409, 'CONFLICT', 'Lịch hẹn đã bị từ chối trước đó');
    }

    if (appointment.status === VIEWING_STATUS.CANCELLED) {
      throw new ApiError(409, 'CONFLICT', 'Không thể từ chối lịch hẹn đã bị hủy');
    }

    if (appointment.status !== VIEWING_STATUS.PENDING) {
      throw new ApiError(
        409,
        'CONFLICT',
        'Chỉ có thể từ chối lịch hẹn đang chờ xác nhận',
      );
    }

    const roomLabel = formatRoomLabel(appointment.room?.roomCode, appointment.room?.property?.name);

    await prisma.$transaction(async (tx) => {
      const result = await ViewingAppointmentRepository.rejectAppointment(
        appointmentId,
        input.reason,
        tx,
      );

      if (result.count === 0) {
        throw new ApiError(409, 'CONFLICT', 'Lịch hẹn không còn ở trạng thái chờ xác nhận để từ chối');
      }

      if (appointment.tenantId) {
        await createNotification(tx, {
          recipientId: appointment.tenantId,
          title: 'Lịch hẹn xem phòng bị từ chối',
          eventType: NOTIFICATION_EVENT_TYPE.VIEWING_APPOINTMENT_REJECTED,
          payload: buildViewingNotificationPayload(
            appointmentId,
            `Chủ trọ đã từ chối lịch hẹn xem ${roomLabel}. Lý do: ${input.reason}`,
            `/viewing-appointments/${appointmentId}`,
          ),
        });
      }
    });

    return {
      appointmentId,
      status: VIEWING_STATUS.REJECTED,
      rejectionReason: input.reason,
    };
  }

  /**
   * Người thuê hoặc Chủ trọ hủy lịch hẹn xem phòng (VIEW-07)
   */
  public static async cancelAppointment(
    user: { id: string; role: string },
    appointmentId: string,
    input: CancelViewingAppointmentInput,
  ): Promise<CancelViewingAppointmentResponseDTO> {
    const appointment = await ViewingAppointmentRepository.findAppointmentById(appointmentId);

    if (!appointment) {
      throw new ApiError(
        404,
        'APPOINTMENT_NOT_FOUND',
        'Lịch hẹn không tồn tại hoặc bạn không có quyền truy cập',
      );
    }

    // Kiểm tra quyền hủy:
    // Người thuê chỉ được hủy lịch của mình
    // Chủ trọ chỉ được hủy lịch thuộc phòng do mình sở hữu
    const isLandlordOwner =
      user.role === 'LANDLORD' && appointment.room?.property?.landlordId === user.id;
    const isTenantOwner = appointment.tenantId !== null && appointment.tenantId === user.id;

    if (!isLandlordOwner && !isTenantOwner) {
      throw new ApiError(
        404,
        'APPOINTMENT_NOT_FOUND',
        'Lịch hẹn không tồn tại hoặc bạn không có quyền truy cập',
      );
    }

    // Kiểm tra trạng thái cuối không thể thay đổi
    if (appointment.status === VIEWING_STATUS.CANCELLED) {
      throw new ApiError(409, 'CONFLICT', 'Lịch hẹn đã bị hủy trước đó');
    }

    if (appointment.status === VIEWING_STATUS.REJECTED) {
      throw new ApiError(409, 'CONFLICT', 'Không thể hủy lịch hẹn đã bị từ chối');
    }

    // Kiểm tra cutoff time đối với CONFIRMED
    if (appointment.status === VIEWING_STATUS.CONFIRMED) {
      if (!appointment.selectedSlot) {
        throw new ApiError(409, 'CONFLICT', 'Lịch hẹn không có khung giờ đã chọn');
      }

      const slotStart = new Date(appointment.selectedSlot.startAt).getTime();
      const now = Date.now();
      if (slotStart <= now) {
        throw new ApiError(
          409,
          'CANCELLATION_CUTOFF_EXCEEDED',
          'Không thể hủy lịch hẹn đã xác nhận khi đã đến hoặc qua giờ hẹn',
        );
      }
    } else if (appointment.status !== VIEWING_STATUS.PENDING) {
      throw new ApiError(
        409,
        'CONFLICT',
        'Không thể hủy lịch hẹn ở trạng thái hiện tại',
      );
    }

    const recipientId = isTenantOwner
      ? appointment.room?.property?.landlordId
      : appointment.tenantId;
    const expectedStatus = appointment.status as
      | typeof VIEWING_STATUS.PENDING
      | typeof VIEWING_STATUS.CONFIRMED;
    const roomLabel = formatRoomLabel(appointment.room?.roomCode, appointment.room?.property?.name);
    const actorLabel = isTenantOwner ? 'Người thuê' : 'Chủ trọ';
    const actionUrl = isTenantOwner
      ? `/landlord/viewing-appointments/${appointmentId}`
      : `/viewing-appointments/${appointmentId}`;

    await prisma.$transaction(async (tx) => {
      const result = await ViewingAppointmentRepository.cancelAppointment(
        appointmentId,
        input.reason,
        expectedStatus,
        tx,
      );

      if (result.count === 0) {
        throw new ApiError(409, 'CONFLICT', 'Lịch hẹn đã được xử lý bởi một yêu cầu đồng thời khác');
      }

      if (recipientId) {
        await createNotification(tx, {
          recipientId,
          title: 'Lịch hẹn xem phòng đã bị hủy',
          eventType: NOTIFICATION_EVENT_TYPE.VIEWING_APPOINTMENT_CANCELLED,
          payload: buildViewingNotificationPayload(
            appointmentId,
            `${actorLabel} đã hủy lịch hẹn xem ${roomLabel}. Lý do: ${input.reason}`,
            actionUrl,
          ),
        });
      }
    });

    return {
      appointmentId,
      status: VIEWING_STATUS.CANCELLED,
      cancellationReason: input.reason,
    };
  }
}
