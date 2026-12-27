import type { AiStatus, SuggestedLink } from './ai.shared';

export type AssistantHistoryRole = 'user' | 'assistant';

export interface AssistantHistoryMessage {
  role: AssistantHistoryRole;
  content: string;
}

export interface AssistantQueryInput {
  question: string;
  history?: AssistantHistoryMessage[];
}

export type AssistantIntent =
  | 'GREETING_OR_HELP'
  | 'ROOM_SEARCH'
  | 'BILLING_INVOICE'
  | 'CONTRACT_LIFECYCLE'
  | 'REPAIR_COMPLAINT'
  | 'VIEWING_RENTAL'
  | 'PROPERTY_ROOM'
  | 'BILLING_VERIFICATION'
  | 'REPAIR_TICKET'
  | 'PLATFORM_STATS'
  | 'LANDLORD_APPROVAL'
  | 'COMPLAINT_AUDIT'
  | 'GENERAL';

export const ASSISTANT_REFERENCE_TYPES = [
  'CONTRACT',
  'INVOICE',
  'PAYMENT_PROOF',
  'RENEWAL_REQUEST',
  'TERMINATION_NOTICE',
  'LIQUIDATION',
  'REPAIR_TICKET',
  'COMPLAINT',
  'VIEWING_APPOINTMENT',
  'RENTAL_REQUEST',
  'PROPERTY',
  'ROOM',
  'LANDLORD_APPLICATION',
  'AUDIT_LOG',
  'PLATFORM_STATS',
] as const;

export type AssistantReferenceType = (typeof ASSISTANT_REFERENCE_TYPES)[number];

export interface AssistantReference {
  type: AssistantReferenceType;
  id: string;
  label: string;
}

export interface AssistantContextRecord {
  type: AssistantReferenceType;
  id: string;
  label: string;
  data: Record<string, unknown>;
}

export interface AssistantQueryResponseDTO {
  aiStatus: AiStatus;
  fallbackUsed: boolean;
  answer: string;
  foundRelevantData: boolean;
  references: AssistantReference[];
  suggestedLinks?: SuggestedLink[];
}

export interface AssistantRoomCard {
  roomId: string;
  roomCode: string;
  title: string;
  monthlyRent: number;
  areaM2: number;
  address: string;
  propertyName: string;
  coverImageUrl: string | null;
}

export type AssistantPendingActionStatus = 'DRAFT' | 'SUBMITTED' | 'CANCELLED';

export type AssistantPendingActionType =
  | 'CREATE_REPAIR_TICKET'
  | 'CREATE_VIEWING_APPOINTMENT';

export interface RepairTicketDraftPayload {
  roomId: string | null;
  propertyId: string;
  roomLabel: string;
  scope: 'ROOM' | 'COMMON_AREA';
  title: string;
  description: string;
  priority: 'LOW' | 'MEDIUM' | 'HIGH' | 'URGENT';
}

export interface ViewingAppointmentDraftPayload {
  roomId: string;
  roomCode: string;
  roomTitle: string;
  propertyName: string;
  address: string;
  proposedSlots: string[];
  contactPhone: string;
  note: string;
}

export interface AssistantPendingAction {
  type: AssistantPendingActionType;
  status: AssistantPendingActionStatus;
  summary: string;
  payload: RepairTicketDraftPayload | ViewingAppointmentDraftPayload;
  resultId?: string;
  resultPath?: string;
}

export interface AssistantMessageMetadata {
  aiStatus?: AiStatus;
  fallbackUsed?: boolean;
  foundRelevantData?: boolean;
  references?: AssistantReference[];
  suggestedLinks?: SuggestedLink[];
  roomCards?: AssistantRoomCard[];
  pendingAction?: AssistantPendingAction | null;
}

export interface AssistantHistoryMessageDTO {
  id: string;
  role: AssistantHistoryRole;
  content: string;
  metadata: AssistantMessageMetadata | null;
  createdAt: string;
}

export interface AssistantStreamDoneDTO extends AssistantQueryResponseDTO {
  assistantMessageId: string;
  roomCards: AssistantRoomCard[];
  pendingAction: AssistantPendingAction | null;
}

export interface UpdateMessageActionStatusInput {
  status: 'SUBMITTED' | 'CANCELLED';
  resultId?: string;
  resultPath?: string;
}
