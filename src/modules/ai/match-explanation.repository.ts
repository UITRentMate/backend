import { prisma } from '../../infrastructure/database/prisma';
import { RoommateRepository } from '../roommates/roommate.repository';
import type { MatchExplanationProfileRecord } from './match-explanation.types';

/**
 * Prisma select allowlist nghiêm ngặt cho BE-P5-07 (BR-22):
 * Tuyệt đối KHÔNG truy vấn user.id, fullName, phone, email, passwordHash, idCardNumber, address hay bio.
 */
export const MATCH_EXPLANATION_PROFILE_SELECT = {
  id: true,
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
  status: true,
  user: {
    select: {
      role: true,
      accountStatus: true,
    },
  },
} as const;

export interface MatchExplanationRepository {
  findProfileByUserId(userId: string): Promise<MatchExplanationProfileRecord | null>;
  findProfileById(profileId: string): Promise<MatchExplanationProfileRecord | null>;
  hasContactUnlockRelation(profileIdA: string, profileIdB: string): Promise<boolean>;
}

export class PrismaMatchExplanationRepository implements MatchExplanationRepository {
  async findProfileByUserId(userId: string): Promise<MatchExplanationProfileRecord | null> {
    return prisma.roommateProfile.findUnique({
      where: { userId },
      select: MATCH_EXPLANATION_PROFILE_SELECT,
    });
  }

  async findProfileById(profileId: string): Promise<MatchExplanationProfileRecord | null> {
    return prisma.roommateProfile.findUnique({
      where: { id: profileId },
      select: MATCH_EXPLANATION_PROFILE_SELECT,
    });
  }

  async hasContactUnlockRelation(profileIdA: string, profileIdB: string): Promise<boolean> {
    return RoommateRepository.hasContactUnlockRelation(profileIdA, profileIdB);
  }
}

export const matchExplanationRepository: MatchExplanationRepository =
  new PrismaMatchExplanationRepository();
