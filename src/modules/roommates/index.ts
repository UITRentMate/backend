export { roommateRouter } from './roommate.routes';
export {
  calculateRoommateCompatibility,
  matchDistrictKeywords,
  normalizeVietnameseText,
  passesTwoWayHardFilter,
  splitDistrictKeywords,
} from './roommate-compatibility';
export type {
  CompatibilityFactor,
  CompatibilityFactorKey,
  CompatibilityProfileInput,
  CompatibilityResult,
  ListRoommateCandidatesQuery,
  MyRoommateProfileDTO,
  PaginatedRoommateCandidatesDTO,
  RoommateCandidateDetailDTO,
  RoommateCandidateSummaryDTO,
  RoommateCompatibilityResponseDTO,
  RoommateProfileWithUserRecord,
  UpdateRoommateVisibilityInput,
  UpsertRoommateProfileInput,
} from './roommate.types';
