import type { Prisma } from '@prisma/client';
import type { CompatibilityFactor } from '../roommates/roommate.types';
import type { AiStatus } from './ai.shared';

export interface MatchExplanationRequestInput {
  candidateProfileId: string;
}

export interface AiMatchNarrative {
  summary: string;
  highlights: string[];
  considerations: string[];
}

export interface MatchExplanationProfileRecord {
  id: string;
  gender: string;
  preferredGender: string;
  districtKeyword: string;
  maxBudget: Prisma.Decimal | number;
  sleepSchedule: string;
  smoking: boolean;
  hasPets: boolean;
  cookingFrequency: string;
  noiseLevel: string;
  university: string | null;
  major: string | null;
  hometown: string | null;
  status: string;
  user: {
    role: string;
    accountStatus: string;
  };
}

export interface MatchExplanationResponseDTO {
  aiStatus: AiStatus;
  fallbackUsed: boolean;
  fallbackNotice?: string;
  candidateProfileId: string;
  score: number;
  factors: CompatibilityFactor[];
  summary: string;
  highlights: string[];
  considerations: string[];
}
