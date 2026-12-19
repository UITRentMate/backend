import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { AI_DEGRADED_STATUS } from '../../src/common/constants/ai.constants';
import { ApiError } from '../../src/common/errors/api-error';
import {
  AiServiceUnavailableError,
  type AiClient,
  type AiGenerateOptions,
} from '../../src/infrastructure/ai/gemini.client';
import {
  MATCH_EXPLANATION_PROFILE_SELECT,
  type MatchExplanationRepository,
} from '../../src/modules/ai/match-explanation.repository';
import { MatchExplanationService } from '../../src/modules/ai/match-explanation.service';
import type { MatchExplanationProfileRecord } from '../../src/modules/ai/match-explanation.types';
import { calculateRoommateCompatibility } from '../../src/modules/roommates';

const MY_USER_ID = '550e8400-e29b-41d4-a716-446655440001';
const MY_PROFILE_ID = '550e8400-e29b-41d4-a716-446655440101';
const CANDIDATE_PROFILE_ID = '550e8400-e29b-41d4-a716-446655440102';

function makeProfile(
  overrides: Partial<MatchExplanationProfileRecord> = {},
): MatchExplanationProfileRecord {
  return {
    id: MY_PROFILE_ID,
    gender: 'MALE',
    preferredGender: 'MALE',
    districtKeyword: 'Thủ Đức',
    maxBudget: 3_500_000,
    sleepSchedule: 'EARLY',
    smoking: false,
    hasPets: false,
    cookingFrequency: 'OCCASIONALLY',
    noiseLevel: 'QUIET',
    university: 'UIT - ĐHQG TP.HCM',
    major: 'Kỹ thuật Phần mềm',
    hometown: 'Đà Nẵng',
    status: 'SEARCHING',
    user: {
      role: 'TENANT',
      accountStatus: 'ACTIVE',
    },
    ...overrides,
  };
}

function createMockAi(generateJson: (options: AiGenerateOptions) => Promise<unknown>): AiClient {
  return {
    async generateText() {
      return '';
    },
    async generateJson<T>(options: AiGenerateOptions): Promise<T> {
      return (await generateJson(options)) as T;
    },
  };
}

describe('BE-P5-07 MatchExplanationService', () => {
  it('trả về điểm khớp 100% calculateRoommateCompatibility (không dùng điểm AI bịa) và không gửi PII vào prompt', async () => {
    const myProfile = makeProfile({
      university: 'UIT liên hệ 0912345678',
      major: 'SE a@b.com',
    });
    const candidateProfile = makeProfile({
      id: CANDIDATE_PROFILE_ID,
      maxBudget: 4_000_000,
      cookingFrequency: 'RARELY',
      noiseLevel: 'MODERATE',
    });

    const expectedCompat = calculateRoommateCompatibility(
      {
        gender: 'MALE',
        preferredGender: 'MALE',
        districtKeyword: 'Thủ Đức',
        maxBudget: 3_500_000,
        sleepSchedule: 'EARLY',
        smoking: false,
        hasPets: false,
        cookingFrequency: 'OCCASIONALLY',
        noiseLevel: 'QUIET',
      },
      {
        gender: 'MALE',
        preferredGender: 'MALE',
        districtKeyword: 'Thủ Đức',
        maxBudget: 4_000_000,
        sleepSchedule: 'EARLY',
        smoking: false,
        hasPets: false,
        cookingFrequency: 'RARELY',
        noiseLevel: 'MODERATE',
      },
    );

    let capturedPrompt = '';
    const mockAi = createMockAi(async (options) => {
      capturedPrompt = options.prompt;
      return {
        score: 99, // AI cố trả điểm giả — backend phải bỏ qua và lấy expectedCompat.matchScore
        summary: 'Hai bạn có mức độ hòa hợp rất tốt tại khu vực Thủ Đức.',
        highlights: ['Cùng khu vực Thủ Đức', 'Cùng giờ ngủ sớm'],
        considerations: ['Tần suất nấu ăn lệch nhẹ 1 mức'],
      };
    });

    const mockRepo: MatchExplanationRepository = {
      async findProfileByUserId() {
        return myProfile;
      },
      async findProfileById() {
        return candidateProfile;
      },
      async hasContactUnlockRelation() {
        return false;
      },
    };

    const service = new MatchExplanationService({ aiClient: mockAi, repository: mockRepo });
    const res = await service.explain(MY_USER_ID, { candidateProfileId: CANDIDATE_PROFILE_ID });

    assert.equal(res.aiStatus, 'OK');
    assert.equal(res.fallbackUsed, false);
    assert.equal(res.fallbackNotice, undefined);
    assert.equal(res.candidateProfileId, CANDIDATE_PROFILE_ID);
    assert.equal(res.score, expectedCompat.matchScore);
    assert.notEqual(res.score, 99);
    assert.deepEqual(res.factors, expectedCompat.factors);
    assert.equal(res.highlights.length, 2);
    assert.equal(res.considerations.length, 1);

    // Đảm bảo prompt không chứa userId, profileId, SĐT, email
    assert.ok(!capturedPrompt.includes(MY_USER_ID));
    assert.ok(!capturedPrompt.includes(MY_PROFILE_ID));
    assert.ok(!capturedPrompt.includes(CANDIDATE_PROFILE_ID));
    assert.ok(!capturedPrompt.includes('0912345678'));
    assert.ok(!capturedPrompt.includes('a@b.com'));
  });

  it('trả 422 ROOMMATE_PROFILE_REQUIRED khi người gọi chưa tạo hồ sơ ở ghép', async () => {
    const mockRepo: MatchExplanationRepository = {
      async findProfileByUserId() {
        return null;
      },
      async findProfileById() {
        return makeProfile({ id: CANDIDATE_PROFILE_ID });
      },
      async hasContactUnlockRelation() {
        return false;
      },
    };

    const service = new MatchExplanationService({
      aiClient: createMockAi(async () => ({})),
      repository: mockRepo,
    });

    await assert.rejects(
      () => service.explain(MY_USER_ID, { candidateProfileId: CANDIDATE_PROFILE_ID }),
      (err: unknown) =>
        err instanceof ApiError &&
        err.statusCode === 422 &&
        err.code === 'ROOMMATE_PROFILE_REQUIRED',
    );
  });

  it('chặn 404 Anti-IDOR khi gọi cho chính mình, target PAUSED, target LOCKED hoặc lệch lọc cứng giới tính 2 chiều', async () => {
    const myProfile = makeProfile({ gender: 'MALE', preferredGender: 'MALE' });
    const cases: Array<{ name: string; targetId: string; target: MatchExplanationProfileRecord | null }> = [
      { name: 'self', targetId: MY_PROFILE_ID, target: myProfile },
      { name: 'missing', targetId: CANDIDATE_PROFILE_ID, target: null },
      { name: 'paused', targetId: CANDIDATE_PROFILE_ID, target: makeProfile({ id: CANDIDATE_PROFILE_ID, status: 'PAUSED' }) },
      {
        name: 'locked',
        targetId: CANDIDATE_PROFILE_ID,
        target: makeProfile({ id: CANDIDATE_PROFILE_ID, user: { role: 'TENANT', accountStatus: 'LOCKED' } }),
      },
      {
        name: 'gender mismatch',
        targetId: CANDIDATE_PROFILE_ID,
        target: makeProfile({ id: CANDIDATE_PROFILE_ID, gender: 'FEMALE', preferredGender: 'FEMALE' }),
      },
      {
        name: 'budget > 50% diff',
        targetId: CANDIDATE_PROFILE_ID,
        target: makeProfile({ id: CANDIDATE_PROFILE_ID, maxBudget: 10_000_000 }),
      },
    ];

    for (const testCase of cases) {
      const mockRepo: MatchExplanationRepository = {
        async findProfileByUserId() {
          return myProfile;
        },
        async findProfileById() {
          return testCase.target;
        },
        async hasContactUnlockRelation() {
          return false;
        },
      };

      const service = new MatchExplanationService({
        aiClient: createMockAi(async () => ({ summary: 'Should not be called' })),
        repository: mockRepo,
      });

      await assert.rejects(
        () => service.explain(MY_USER_ID, { candidateProfileId: testCase.targetId }),
        (err: unknown) =>
          err instanceof ApiError &&
          err.statusCode === 404 &&
          err.code === 'ROOMMATE_CANDIDATE_NOT_FOUND',
        `Expected 404 for case: ${testCase.name}`,
      );
    }
  });

  it('cho phép giải thích khi đã có kết nối ACCEPTED dù ứng viên đang PAUSED (miễn user còn ACTIVE)', async () => {
    const myProfile = makeProfile();
    const pausedConnectedCandidate = makeProfile({
      id: CANDIDATE_PROFILE_ID,
      status: 'PAUSED',
    });

    const mockRepo: MatchExplanationRepository = {
      async findProfileByUserId() {
        return myProfile;
      },
      async findProfileById() {
        return pausedConnectedCandidate;
      },
      async hasContactUnlockRelation() {
        return true;
      },
    };

    const service = new MatchExplanationService({
      aiClient: createMockAi(async () => ({
        summary: 'Hai bạn có mức độ tương thích rất cao trên mọi tiêu chí.',
        highlights: ['Khớp toàn bộ 7 tiêu chí'],
        considerations: [],
      })),
      repository: mockRepo,
    });

    const res = await service.explain(MY_USER_ID, { candidateProfileId: CANDIDATE_PROFILE_ID });
    assert.equal(res.aiStatus, 'OK');
    assert.equal(res.score, 100);
  });

  it('fallback DEGRADED vẫn trả đủ score, factors[] và bản tóm tắt deterministic khi Gemini timeout/429', async () => {
    const myProfile = makeProfile();
    const candidateProfile = makeProfile({ id: CANDIDATE_PROFILE_ID, hasPets: true });

    const mockRepo: MatchExplanationRepository = {
      async findProfileByUserId() {
        return myProfile;
      },
      async findProfileById() {
        return candidateProfile;
      },
      async hasContactUnlockRelation() {
        return false;
      },
    };

    const service = new MatchExplanationService({
      aiClient: createMockAi(async () => {
        throw new AiServiceUnavailableError('TIMEOUT', 'Gemini timed out');
      }),
      repository: mockRepo,
    });

    const res = await service.explain(MY_USER_ID, { candidateProfileId: CANDIDATE_PROFILE_ID });
    assert.equal(res.aiStatus, AI_DEGRADED_STATUS);
    assert.equal(res.fallbackUsed, true);
    assert.ok(typeof res.fallbackNotice === 'string' && res.fallbackNotice.length > 0);
    assert.equal(res.score, 90);
    assert.equal(res.factors.length, 7);
    assert.match(res.summary, /90\/100/);
    assert.ok(res.considerations.some((c) => c.includes('Thú cưng')));
  });

  it('fallback DEGRADED khi Gemini trả JSON sai cấu trúc hoặc summary quá ngắn', async () => {
    const mockRepo: MatchExplanationRepository = {
      async findProfileByUserId() {
        return makeProfile();
      },
      async findProfileById() {
        return makeProfile({ id: CANDIDATE_PROFILE_ID });
      },
      async hasContactUnlockRelation() {
        return false;
      },
    };

    const service = new MatchExplanationService({
      aiClient: createMockAi(async () => ({ summary: 'ok', highlights: null })),
      repository: mockRepo,
    });

    const res = await service.explain(MY_USER_ID, { candidateProfileId: CANDIDATE_PROFILE_ID });
    assert.equal(res.aiStatus, AI_DEGRADED_STATUS);
    assert.equal(res.fallbackUsed, true);
    assert.equal(res.score, 100);
  });

  it('MATCH_EXPLANATION_PROFILE_SELECT không select bất kỳ trường PII hay bio nào (BR-22)', () => {
    assert.equal('bio' in MATCH_EXPLANATION_PROFILE_SELECT, false);
    assert.equal('userId' in MATCH_EXPLANATION_PROFILE_SELECT, false);
    assert.equal('fullName' in MATCH_EXPLANATION_PROFILE_SELECT.user.select, false);
    assert.equal('phone' in MATCH_EXPLANATION_PROFILE_SELECT.user.select, false);
    assert.equal('email' in MATCH_EXPLANATION_PROFILE_SELECT.user.select, false);
    assert.equal('passwordHash' in MATCH_EXPLANATION_PROFILE_SELECT.user.select, false);
  });
});
