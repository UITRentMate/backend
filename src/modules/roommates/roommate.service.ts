import { ROOMMATE_PROFILE_STATUS } from '../../common/constants/roommate.constants';
import { ApiError } from '../../common/errors/api-error';
import {
  calculateRoommateCompatibility,
  matchDistrictKeywords,
  normalizeVietnameseText,
  passesTwoWayHardFilter,
  splitDistrictKeywords,
} from './roommate-compatibility';
import {
  mapToCandidateDetailDTO,
  mapToCandidateSummaryDTO,
  mapToMyRoommateProfileDTO,
  toCompatibilityProfileInput,
} from './roommate.mapper';
import { RoommateRepository } from './roommate.repository';
import type {
  ListRoommateCandidatesQuery,
  MyRoommateProfileDTO,
  PaginatedRoommateCandidatesDTO,
  RoommateCandidateDetailDTO,
  RoommateCompatibilityResponseDTO,
  RoommateProfileWithUserRecord,
  UpdateRoommateVisibilityInput,
  UpsertRoommateProfileInput,
} from './roommate.types';

async function requireCallerProfile(userId: string): Promise<RoommateProfileWithUserRecord> {
  const myProfile = await RoommateRepository.findProfileByUserId(userId);
  if (!myProfile) {
    throw new ApiError(
      422,
      'ROOMMATE_PROFILE_REQUIRED',
      'Vui lòng tạo hồ sơ ở ghép trước khi tìm kiếm hoặc cập nhật trạng thái',
    );
  }
  return myProfile;
}

async function resolveAuthorizedTargetProfile(userId: string, targetProfileId: string) {
  const myProfile = await requireCallerProfile(userId);

  if (targetProfileId === myProfile.id) {
    throw new ApiError(
      404,
      'ROOMMATE_CANDIDATE_NOT_FOUND',
      'Hồ sơ ứng viên không tồn tại hoặc không khả dụng',
    );
  }

  const targetProfile = await RoommateRepository.findProfileWithUserById(targetProfileId);
  if (
    !targetProfile ||
    targetProfile.user.accountStatus !== 'ACTIVE' ||
    targetProfile.user.role !== 'TENANT'
  ) {
    throw new ApiError(
      404,
      'ROOMMATE_CANDIDATE_NOT_FOUND',
      'Hồ sơ ứng viên không tồn tại hoặc không khả dụng',
    );
  }

  const isConnectedOrSameGroup = await RoommateRepository.hasContactUnlockRelation(
    myProfile.id,
    targetProfile.id,
  );

  const myCompatInput = toCompatibilityProfileInput(myProfile);
  const targetCompatInput = toCompatibilityProfileInput(targetProfile);

  if (!isConnectedOrSameGroup) {
    if (
      targetProfile.status !== ROOMMATE_PROFILE_STATUS.SEARCHING ||
      !passesTwoWayHardFilter(myCompatInput, targetCompatInput)
    ) {
      throw new ApiError(
        404,
        'ROOMMATE_CANDIDATE_NOT_FOUND',
        'Hồ sơ ứng viên không tồn tại hoặc không khả dụng',
      );
    }
  }

  const compatibility = calculateRoommateCompatibility(myCompatInput, targetCompatInput);

  return {
    targetProfile,
    compatibility,
    isConnectedOrSameGroup,
  };
}

export class RoommateService {
  public static async upsertMyProfile(
    userId: string,
    input: UpsertRoommateProfileInput,
  ): Promise<MyRoommateProfileDTO> {
    const record = await RoommateRepository.upsertProfileByUserId(userId, input);
    return mapToMyRoommateProfileDTO(record);
  }

  public static async getMyProfile(userId: string): Promise<MyRoommateProfileDTO> {
    const record = await RoommateRepository.findProfileByUserId(userId);
    if (!record) {
      throw new ApiError(404, 'ROOMMATE_PROFILE_NOT_FOUND', 'Bạn chưa tạo hồ sơ ở ghép');
    }
    return mapToMyRoommateProfileDTO(record);
  }

  public static async updateMyVisibility(
    userId: string,
    input: UpdateRoommateVisibilityInput,
  ): Promise<MyRoommateProfileDTO> {
    const myProfile = await requireCallerProfile(userId);
    if (
      input.status === ROOMMATE_PROFILE_STATUS.SEARCHING &&
      !(
        Number(myProfile.maxBudget) > 0 &&
        splitDistrictKeywords(myProfile.districtKeyword).length > 0
      )
    ) {
      throw new ApiError(
        422,
        'ROOMMATE_PROFILE_INCOMPLETE',
        'Hồ sơ ở ghép chưa đủ thông tin tối thiểu (ngân sách và khu vực) để bật tìm kiếm',
      );
    }
    const updated = await RoommateRepository.updateProfileStatus(myProfile.id, input.status);
    return mapToMyRoommateProfileDTO(updated);
  }

  public static async listCandidates(
    userId: string,
    query: ListRoommateCandidatesQuery,
  ): Promise<PaginatedRoommateCandidatesDTO> {
    const myProfile = await requireCallerProfile(userId);
    const candidatePool = await RoommateRepository.findCandidatePool(myProfile, query);
    const myCompatInput = toCompatibilityProfileInput(myProfile);
    const normalizedUniversityQuery =
      query.university !== undefined ? normalizeVietnameseText(query.university) : undefined;

    const scoredCandidates = candidatePool
      .filter((candidate) => {
        const candidateCompatInput = toCompatibilityProfileInput(candidate);
        if (!passesTwoWayHardFilter(myCompatInput, candidateCompatInput)) {
          return false;
        }
        if (
          query.district !== undefined &&
          !matchDistrictKeywords(candidate.districtKeyword, query.district)
        ) {
          return false;
        }
        if (normalizedUniversityQuery !== undefined) {
          if (normalizedUniversityQuery.length === 0 || candidate.university === null) {
            return false;
          }
          if (!normalizeVietnameseText(candidate.university).includes(normalizedUniversityQuery)) {
            return false;
          }
        }
        return true;
      })
      .map((candidate) => {
        const candidateCompatInput = toCompatibilityProfileInput(candidate);
        const { matchScore } = calculateRoommateCompatibility(myCompatInput, candidateCompatInput);
        return {
          record: candidate,
          matchScore,
        };
      })
      .sort((a, b) => {
        if (b.matchScore !== a.matchScore) {
          return b.matchScore - a.matchScore;
        }
        const timeDiff = b.record.updatedAt.getTime() - a.record.updatedAt.getTime();
        if (timeDiff !== 0) {
          return timeDiff;
        }
        return a.record.id.localeCompare(b.record.id);
      });

    const totalItems = scoredCandidates.length;
    const totalPages = totalItems === 0 ? 0 : Math.ceil(totalItems / query.pageSize);
    const offset = (query.page - 1) * query.pageSize;
    const items = scoredCandidates
      .slice(offset, offset + query.pageSize)
      .map(({ record, matchScore }) => mapToCandidateSummaryDTO(record, matchScore));

    return {
      items,
      page: query.page,
      pageSize: query.pageSize,
      totalItems,
      totalPages,
    };
  }

  public static async getCandidateDetail(
    userId: string,
    targetProfileId: string,
  ): Promise<RoommateCandidateDetailDTO> {
    const { targetProfile, compatibility, isConnectedOrSameGroup } =
      await resolveAuthorizedTargetProfile(userId, targetProfileId);

    return mapToCandidateDetailDTO(targetProfile, compatibility, isConnectedOrSameGroup);
  }

  public static async getCandidateCompatibility(
    userId: string,
    targetProfileId: string,
  ): Promise<RoommateCompatibilityResponseDTO> {
    const { targetProfile, compatibility } = await resolveAuthorizedTargetProfile(
      userId,
      targetProfileId,
    );

    return {
      targetProfileId: targetProfile.id,
      matchScore: compatibility.matchScore,
      factors: compatibility.factors,
    };
  }
}
