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
