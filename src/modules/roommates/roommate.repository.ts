import {
  PREFERRED_GENDER,
  ROOMMATE_CONNECTION_STATUS,
  ROOMMATE_GROUP_STATUS,
  ROOMMATE_PROFILE_STATUS,
  ROOMMATE_RULES,
  type RoommateProfileStatus,
} from '../../common/constants/roommate.constants';
import { prisma } from '../../infrastructure/database/prisma';
import type {
  ListRoommateCandidatesQuery,
  RoommateCandidateListRecord,
  RoommateProfileWithUserRecord,
  UpsertRoommateProfileInput,
} from './roommate.types';

const ROOMMATE_PROFILE_BASE_SELECT = {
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
} as const;

const ROOMMATE_CANDIDATE_USER_SELECT = {
  id: true,
  fullName: true,
  avatarUrl: true,
  role: true,
  accountStatus: true,
} as const;

const ROOMMATE_CANDIDATE_LIST_SELECT = {
  ...ROOMMATE_PROFILE_BASE_SELECT,
  user: {
    select: ROOMMATE_CANDIDATE_USER_SELECT,
  },
} as const;

const ROOMMATE_PROFILE_WITH_USER_SELECT = {
  ...ROOMMATE_PROFILE_BASE_SELECT,
  user: {
    select: {
      ...ROOMMATE_CANDIDATE_USER_SELECT,
      phone: true,
    },
  },
} as const;

export function computeBudgetHardBounds(
  myBudget: number,
  maxDiffRatio: number = ROOMMATE_RULES.MAX_BUDGET_DIFF_RATIO,
): { minHardBudget: number; maxHardBudget: number } {
  const minRatio = 1 - maxDiffRatio;
  if (minRatio <= 0 || minRatio >= 1) {
    throw new Error('ROOMMATE_RULES.MAX_BUDGET_DIFF_RATIO must be strictly between 0 and 1');
  }
  return {
    minHardBudget: myBudget * minRatio,
    maxHardBudget: myBudget / minRatio,
  };
}

export class RoommateRepository {
  public static async findProfileByUserId(
    userId: string,
  ): Promise<RoommateProfileWithUserRecord | null> {
    return prisma.roommateProfile.findUnique({
      where: { userId },
      select: ROOMMATE_PROFILE_WITH_USER_SELECT,
    });
  }

  public static async upsertProfileByUserId(
    userId: string,
    input: UpsertRoommateProfileInput,
  ): Promise<RoommateProfileWithUserRecord> {
    const sharedFields = {
      gender: input.gender,
      preferredGender: input.preferredGender,
      districtKeyword: input.districtKeyword,
      maxBudget: input.maxBudget,
      sleepSchedule: input.sleepSchedule,
      smoking: input.smoking,
      hasPets: input.hasPets,
      cookingFrequency: input.cookingFrequency,
      noiseLevel: input.noiseLevel,
      university: input.university ?? null,
      major: input.major ?? null,
      hometown: input.hometown ?? null,
      bio: input.bio ?? null,
    };

    return prisma.roommateProfile.upsert({
      where: { userId },
      create: {
        userId,
        ...sharedFields,
        status: input.status ?? ROOMMATE_PROFILE_STATUS.SEARCHING,
      },
      update: {
        ...sharedFields,
        ...(input.status !== undefined ? { status: input.status } : {}),
      },
      select: ROOMMATE_PROFILE_WITH_USER_SELECT,
    });
  }

  public static async updateProfileStatus(
    profileId: string,
    status: RoommateProfileStatus,
  ): Promise<RoommateProfileWithUserRecord> {
    return prisma.roommateProfile.update({
      where: { id: profileId },
      data: { status },
      select: ROOMMATE_PROFILE_WITH_USER_SELECT,
    });
  }

  public static async findCandidatePool(
    myProfile: RoommateProfileWithUserRecord,
    query: ListRoommateCandidatesQuery,
  ): Promise<RoommateCandidateListRecord[]> {
    const myBudget = Number(myProfile.maxBudget);
    if (!Number.isFinite(myBudget) || myBudget <= 0) {
      return [];
    }

    const { minHardBudget, maxHardBudget } = computeBudgetHardBounds(myBudget);
    const effectiveMinBudget =
      query.minBudget !== undefined ? Math.max(minHardBudget, query.minBudget) : minHardBudget;
    const effectiveMaxBudget =
      query.maxBudget !== undefined ? Math.min(maxHardBudget, query.maxBudget) : maxHardBudget;

    if (effectiveMinBudget > effectiveMaxBudget) {
      return [];
    }

    let genderFilter = query.preferredGender;
    if (myProfile.preferredGender !== PREFERRED_GENDER.ANY) {
      if (
        query.preferredGender !== undefined &&
        query.preferredGender !== myProfile.preferredGender
      ) {
        return [];
      }
      genderFilter = myProfile.preferredGender as ListRoommateCandidatesQuery['preferredGender'];
    }

    return prisma.roommateProfile.findMany({
      where: {
        id: { not: myProfile.id },
        status: ROOMMATE_PROFILE_STATUS.SEARCHING,
        user: {
          accountStatus: 'ACTIVE',
          role: 'TENANT',
        },
        ...(genderFilter !== undefined ? { gender: genderFilter } : {}),
        preferredGender: {
          in: [myProfile.gender, PREFERRED_GENDER.ANY],
        },
        maxBudget: {
          gte: effectiveMinBudget,
          lte: effectiveMaxBudget,
        },
        ...(query.sleepSchedule !== undefined ? { sleepSchedule: query.sleepSchedule } : {}),
        ...(query.smoking !== undefined ? { smoking: query.smoking } : {}),
        ...(query.hasPets !== undefined ? { hasPets: query.hasPets } : {}),
        ...(query.university !== undefined ? { university: { not: null } } : {}),
      },
      select: ROOMMATE_CANDIDATE_LIST_SELECT,
    });
  }

  public static async findProfileWithUserById(
    profileId: string,
  ): Promise<RoommateProfileWithUserRecord | null> {
    return prisma.roommateProfile.findUnique({
      where: { id: profileId },
      select: ROOMMATE_PROFILE_WITH_USER_SELECT,
    });
  }

  public static async hasContactUnlockRelation(
    profileIdA: string,
    profileIdB: string,
  ): Promise<boolean> {
    const acceptedConnection = await prisma.roommateConnection.findFirst({
      where: {
        status: ROOMMATE_CONNECTION_STATUS.ACCEPTED,
        OR: [
          { senderProfileId: profileIdA, receiverProfileId: profileIdB },
          { senderProfileId: profileIdB, receiverProfileId: profileIdA },
        ],
      },
      select: { id: true },
    });

    if (acceptedConnection) {
      return true;
    }

    const activeSharedGroupMember = await prisma.roommateGroupMember.findFirst({
      where: {
        profileId: profileIdA,
        leftAt: null,
        group: {
          status: { not: ROOMMATE_GROUP_STATUS.DISSOLVED },
          members: {
            some: {
              profileId: profileIdB,
              leftAt: null,
            },
          },
        },
      },
      select: { id: true },
    });

    return Boolean(activeSharedGroupMember);
  }
}
