import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, describe, test } from 'node:test';
import { AI_DEGRADED_STATUS } from '../../src/common/constants/ai.constants';
import { ApiError } from '../../src/common/errors/api-error';
import {
  AiServiceUnavailableError,
  type AiClient,
  type AiGenerateOptions,
} from '../../src/infrastructure/ai/gemini.client';
import { prisma } from '../../src/infrastructure/database/prisma';
import { MatchExplanationService } from '../../src/modules/ai/match-explanation.service';

function evaluateMatchExplanationTestDbGuard(
  testDbUrl = process.env.RENTMATE_AI_TEST_DATABASE_URL?.trim(),
  databaseUrl = process.env.DATABASE_URL?.trim(),
): { ok: boolean; fatal: boolean; reason: string } {
  if (!testDbUrl || !databaseUrl) {
    return {
      ok: false,
      fatal: false,
      reason: 'RENTMATE_AI_TEST_DATABASE_URL hoặc DATABASE_URL chưa được cấu hình.',
    };
  }
  if (/(?:_dev|rentmate_dev)(?:\?|$|\/)/i.test(databaseUrl) || /(?:_dev|rentmate_dev)(?:\?|$|\/)/i.test(testDbUrl)) {
    return {
      ok: false,
      fatal: true,
      reason: 'URL cơ sở dữ liệu kiểm thử đang trỏ tới DB phát triển (_dev/rentmate_dev). Bị chặn tuyệt đối.',
    };
  }
  if (testDbUrl !== databaseUrl) {
    return {
      ok: false,
      fatal: true,
      reason: 'RENTMATE_AI_TEST_DATABASE_URL không khớp DATABASE_URL.',
    };
  }
  if (!/_test(?:\?|$)/i.test(testDbUrl)) {
    return {
      ok: false,
      fatal: true,
      reason: 'URL cơ sở dữ liệu kiểm thử phải kết thúc bằng *_test.',
    };
  }
  return { ok: true, fatal: false, reason: 'OK' };
}

test('Negative guard evaluateMatchExplanationTestDbGuard chặn _dev và lệch URL', () => {
  assert.equal(evaluateMatchExplanationTestDbGuard('', '').ok, false);
  assert.equal(evaluateMatchExplanationTestDbGuard('', 'postgresql://u:p@localhost:5432/rentmate_dev').fatal, false);
  assert.equal(
    evaluateMatchExplanationTestDbGuard(
      'postgresql://u:p@localhost:5432/rentmate_dev',
      'postgresql://u:p@localhost:5432/rentmate_dev',
    ).fatal,
    true,
  );
  assert.equal(
    evaluateMatchExplanationTestDbGuard(
      'postgresql://u:p@localhost:5432/rentmate_test',
      'postgresql://u:p@localhost:5432/rentmate_test',
    ).ok,
    true,
  );
});

const dbGuard = evaluateMatchExplanationTestDbGuard();
const describeDb = dbGuard.ok || dbGuard.fatal ? describe : describe.skip;

describeDb('BE-P5-07 AI Match Explanation — PostgreSQL Integration Tests (UC-35, BR-20..22)', () => {
  const marker = randomUUID().slice(0, 8);
  const phoneSeedBase = Date.now() % 90_000_000;
  const makePhone = (offset: number) =>
    `09${String((phoneSeedBase + offset) % 100_000_000).padStart(8, '0')}`;
  const callerPhone = makePhone(101);
  const matchedPhone = makePhone(102);
  const pausedPhone = makePhone(103);
  const genderMismatchPhone = makePhone(104);
  const acceptedPausedPhone = makePhone(105);

  const callerUserId = randomUUID();
  const matchedUserId = randomUUID();
  const pausedUserId = randomUUID();
  const genderMismatchUserId = randomUUID();
  const acceptedPausedUserId = randomUUID();

  const callerProfileId = randomUUID();
  const matchedProfileId = randomUUID();
  const pausedProfileId = randomUUID();
  const genderMismatchProfileId = randomUUID();
  const acceptedPausedProfileId = randomUUID();
  const acceptedConnectionId = randomUUID();

  before(async () => {
    if (dbGuard.fatal) {
      throw new Error(`[AI Match Explanation DB Guard] ${dbGuard.reason}`);
    }
    await prisma.user.createMany({
      data: [
        {
          id: callerUserId,
          email: `me-p507-${marker}@test.local`,
          passwordHash: 'hash',
          fullName: 'Caller Secret Name',
          phone: callerPhone,
          role: 'TENANT',
          accountStatus: 'ACTIVE',
        },
        {
          id: matchedUserId,
          email: `cand-p507-${marker}@test.local`,
          passwordHash: 'hash',
          fullName: 'Candidate Secret Name',
          phone: matchedPhone,
          role: 'TENANT',
          accountStatus: 'ACTIVE',
        },
        {
          id: pausedUserId,
          email: `paused-p507-${marker}@test.local`,
          passwordHash: 'hash',
          fullName: 'Paused User',
          phone: pausedPhone,
          role: 'TENANT',
          accountStatus: 'ACTIVE',
        },
        {
          id: genderMismatchUserId,
          email: `gender-p507-${marker}@test.local`,
          passwordHash: 'hash',
          fullName: 'Gender Mismatch User',
          phone: genderMismatchPhone,
          role: 'TENANT',
          accountStatus: 'ACTIVE',
        },
        {
          id: acceptedPausedUserId,
          email: `accepted-p507-${marker}@test.local`,
          passwordHash: 'hash',
          fullName: 'Accepted Paused User',
          phone: acceptedPausedPhone,
          role: 'TENANT',
          accountStatus: 'ACTIVE',
        },
      ],
    });

    await prisma.roommateProfile.createMany({
      data: [
        {
          id: callerProfileId,
          userId: callerUserId,
          gender: 'MALE',
          preferredGender: 'MALE',
          districtKeyword: 'Thủ Đức',
          maxBudget: 3_500_000,
          sleepSchedule: 'EARLY',
          smoking: false,
          hasPets: false,
          cookingFrequency: 'OCCASIONALLY',
          noiseLevel: 'QUIET',
          bio: `SĐT riêng ${callerPhone}`,
          status: 'SEARCHING',
        },
        {
          id: matchedProfileId,
          userId: matchedUserId,
          gender: 'MALE',
          preferredGender: 'MALE',
          districtKeyword: 'Thủ Đức',
          maxBudget: 3_500_000,
          sleepSchedule: 'EARLY',
          smoking: false,
          hasPets: false,
          cookingFrequency: 'OCCASIONALLY',
          noiseLevel: 'QUIET',
          bio: `SĐT riêng ${matchedPhone}`,
          status: 'SEARCHING',
        },
        {
          id: pausedProfileId,
          userId: pausedUserId,
          gender: 'MALE',
          preferredGender: 'MALE',
          districtKeyword: 'Thủ Đức',
          maxBudget: 3_500_000,
          sleepSchedule: 'EARLY',
          smoking: false,
          hasPets: false,
          cookingFrequency: 'OCCASIONALLY',
          noiseLevel: 'QUIET',
          status: 'PAUSED',
        },
        {
          id: genderMismatchProfileId,
          userId: genderMismatchUserId,
          gender: 'FEMALE',
          preferredGender: 'FEMALE',
          districtKeyword: 'Thủ Đức',
          maxBudget: 3_500_000,
          sleepSchedule: 'EARLY',
          smoking: false,
          hasPets: false,
          cookingFrequency: 'OCCASIONALLY',
          noiseLevel: 'QUIET',
          status: 'SEARCHING',
        },
        {
          id: acceptedPausedProfileId,
          userId: acceptedPausedUserId,
          gender: 'MALE',
          preferredGender: 'MALE',
          districtKeyword: 'Thủ Đức',
          maxBudget: 3_500_000,
          sleepSchedule: 'EARLY',
          smoking: false,
          hasPets: false,
          cookingFrequency: 'OCCASIONALLY',
          noiseLevel: 'QUIET',
          status: 'PAUSED',
        },
      ],
    });

    await prisma.roommateConnection.create({
      data: {
        id: acceptedConnectionId,
        senderProfileId: callerProfileId,
        receiverProfileId: acceptedPausedProfileId,
        status: 'ACCEPTED',
        matchScore: 100,
      },
    });
  });

  after(async () => {
    if (!dbGuard.ok) {
      await prisma.$disconnect();
      return;
    }
    await prisma.roommateConnection.deleteMany({ where: { id: acceptedConnectionId } });
    await prisma.roommateProfile.deleteMany({
      where: {
        id: {
          in: [
            callerProfileId,
            matchedProfileId,
            pausedProfileId,
            genderMismatchProfileId,
            acceptedPausedProfileId,
          ],
        },
      },
    });
    await prisma.user.deleteMany({
      where: {
        id: {
          in: [
            callerUserId,
            matchedUserId,
            pausedUserId,
            genderMismatchUserId,
            acceptedPausedUserId,
          ],
        },
      },
    });
    await prisma.$disconnect();
  });

  test('chặn 404 với target PAUSED chưa kết nối hoặc lệch giới tính 2 chiều; cho phép target PAUSED đã ACCEPTED', async () => {
    let capturedPrompt = '';
    const mockAi: AiClient = {
      async generateText() {
        return '';
      },
      async generateJson<T>(options: AiGenerateOptions): Promise<T> {
        capturedPrompt = options.prompt;
        return {
          summary: 'Hai bạn hòa hợp tuyệt đối trên toàn bộ tiêu chí.',
          highlights: ['Khớp 7/7 tiêu chí'],
          considerations: [],
        } as T;
      },
    };

    const service = new MatchExplanationService({ aiClient: mockAi });

    await assert.rejects(
      () => service.explain(callerUserId, { candidateProfileId: pausedProfileId }),
      (err: unknown) =>
        err instanceof ApiError &&
        err.statusCode === 404 &&
        err.code === 'ROOMMATE_CANDIDATE_NOT_FOUND',
    );

    await assert.rejects(
      () => service.explain(callerUserId, { candidateProfileId: genderMismatchProfileId }),
      (err: unknown) =>
        err instanceof ApiError &&
        err.statusCode === 404 &&
        err.code === 'ROOMMATE_CANDIDATE_NOT_FOUND',
    );

    const acceptedRes = await service.explain(callerUserId, {
      candidateProfileId: acceptedPausedProfileId,
    });
    assert.equal(acceptedRes.aiStatus, 'OK');
    assert.equal(acceptedRes.score, 100);

    const okRes = await service.explain(callerUserId, { candidateProfileId: matchedProfileId });
    assert.equal(okRes.score, 100);
    assert.ok(!capturedPrompt.includes(callerPhone));
    assert.ok(!capturedPrompt.includes(matchedPhone));
    assert.ok(!capturedPrompt.includes('Caller Secret Name'));
    assert.ok(!capturedPrompt.includes('Candidate Secret Name'));
  });

  test('fallback DEGRADED vẫn trả đủ score=100 và 7 factors khi Gemini timeout trên DB thật', async () => {
    const timeoutAi: AiClient = {
      async generateText() {
        return '';
      },
      async generateJson() {
        throw new AiServiceUnavailableError('TIMEOUT', 'Gemini timeout');
      },
    };

    const service = new MatchExplanationService({ aiClient: timeoutAi });
    const res = await service.explain(callerUserId, { candidateProfileId: matchedProfileId });
    assert.equal(res.aiStatus, AI_DEGRADED_STATUS);
    assert.equal(res.fallbackUsed, true);
    assert.equal(res.score, 100);
    assert.equal(res.factors.length, 7);
  });
});
