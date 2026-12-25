export const DEFAULT_VIEWING_DURATION_MINUTES = 30;

export const VIEWING_STATUS = {
  PENDING: 'PENDING',
  CONFIRMED: 'CONFIRMED',
  COMPLETED: 'COMPLETED',
  REJECTED: 'REJECTED',
  CANCELLED: 'CANCELLED',
} as const;

export type ViewingStatus = (typeof VIEWING_STATUS)[keyof typeof VIEWING_STATUS];

export const VIEWING_SOURCE = {
  INTERNAL: 'INTERNAL',
  EXTERNAL: 'EXTERNAL',
} as const;

export type ViewingSource = (typeof VIEWING_SOURCE)[keyof typeof VIEWING_SOURCE];

export interface CreateViewingAppointmentInput {
  roomId: string;
  proposedSlots: string[];
  contactPhone?: string;
  note?: string | null;
}

export interface CreateExternalViewingAppointmentInput {
  roomId: string;
  guestName: string;
  contactPhone: string;
  slotStartAt: string;
  note?: string | null;
}

export interface ConfirmViewingAppointmentInput {
  selectedSlotId: string;
}

export interface RescheduleViewingAppointmentInput {
  slotStartAt: string;
  note?: string | null;
}

export interface RejectViewingAppointmentInput {
  reason: string;
}

export interface CancelViewingAppointmentInput {
  reason: string;
}

export interface ViewingAppointmentListQuery {
  status?: ViewingStatus;
  roomId?: string;
  fromDate?: Date;
  toDate?: Date;
  page: number;
  pageSize: number;
}

export interface ViewingSlotDTO {
  id: string;
  startAt: string;
}

export interface ViewingAppointmentRoomSummaryDTO {
  id: string;
  roomCode: string;
  property?: {
    id: string;
    name: string;
    address?: string;
  };
}

export interface ViewingAppointmentTenantSummaryDTO {
  id: string;
  fullName: string;
}

export interface ViewingAppointmentItemDTO {
  appointmentId: string;
  roomId: string;
  tenantId: string | null;
  source: ViewingSource;
  guestName: string | null;
  status: string;
  contactPhone?: string | null;
  note?: string | null;
  rejectionReason?: string | null;
  cancellationReason?: string | null;
  proposedSlots: ViewingSlotDTO[];
  selectedSlot?: ViewingSlotDTO | null;
  room?: ViewingAppointmentRoomSummaryDTO;
  tenant?: ViewingAppointmentTenantSummaryDTO | null;
  createdAt: string;
}

export interface PaginatedViewingAppointmentsDTO {
  items: ViewingAppointmentItemDTO[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
}

export interface ViewingAppointmentDetailDTO extends ViewingAppointmentItemDTO {}

export interface CreateViewingAppointmentResponseDTO {
  appointmentId: string;
  status: string;
}

export interface CreateExternalViewingAppointmentResponseDTO {
  appointmentId: string;
  status: 'CONFIRMED';
  source: 'EXTERNAL';
  guestName: string;
  contactPhone: string;
  selectedSlot: ViewingSlotDTO;
}

export interface ConfirmViewingAppointmentResponseDTO {
  appointmentId: string;
  status: 'CONFIRMED';
  selectedSlot: ViewingSlotDTO;
}

export interface RescheduleViewingAppointmentResponseDTO {
  appointmentId: string;
  status: 'CONFIRMED';
  selectedSlot: ViewingSlotDTO;
  note: string | null;
}

export interface CompleteViewingAppointmentResponseDTO {
  appointmentId: string;
  status: 'COMPLETED';
}

export interface RejectViewingAppointmentResponseDTO {
  appointmentId: string;
  status: 'REJECTED';
  rejectionReason: string;
}

export interface CancelViewingAppointmentResponseDTO {
  appointmentId: string;
  status: 'CANCELLED';
  cancellationReason: string;
}
