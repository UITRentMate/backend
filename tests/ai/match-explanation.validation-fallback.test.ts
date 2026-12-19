import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { ApiError } from '../../src/common/errors/api-error';
import { buildFallbackMatchNarrative } from '../../src/modules/ai/match-explanation.fallback';
import {
  sanitizeAiMatchExplanationOutput,
  validateMatchExplanationBody,
} from '../../src/modules/ai/match-explanation.validation';
import type { CompatibilityFactor } from '../../src/modules/roommates/roommate.types';

const VALID_UUID = '550e8400-e29b-41d4-a716-446655440002';

const SAMPLE_FACTORS: CompatibilityFactor[] = [
  { key: 'districtKeyword', label: 'Khu vực mong muốn', score: 20, maxScore: 20, matched: true },
  { key: 'maxBudget', label: 'Ngân sách tối đa', score: 15, maxScore: 20, matched: true },
  { key: 'smoking', label: 'Thói quen hút thuốc', score: 15, maxScore: 15, matched: true },
  { key: 'sleepSchedule', label: 'Giờ giấc sinh hoạt', score: 10, maxScore: 15, matched: true },
  { key: 'hasPets', label: 'Thú cưng', score: 0, maxScore: 10, matched: false },
  { key: 'cookingFrequency', label: 'Tần suất nấu ăn', score: 5, maxScore: 10, matched: true },
  { key: 'noiseLevel', label: 'Mức độ ồn ào', score: 10, maxScore: 10, matched: true },
];

describe('BE-P5-07 validateMatchExplanationBody', () => {
  it('chấp nhận UUID hợp lệ và chuẩn hóa lowercase', () => {
    const result = validateMatchExplanationBody({
      candidateProfileId: `  ${VALID_UUID.toUpperCase()}  `,
    });
    assert.deepEqual(result, { candidateProfileId: VALID_UUID });
  });

  it('từ chối UUID sai định dạng, thiếu trường hoặc trường thừa (.strict())', () => {
    assert.throws(
      () => validateMatchExplanationBody({ candidateProfileId: 'not-a-uuid' }),
      (err: unknown) =>
        err instanceof ApiError && err.statusCode === 400 && err.code === 'VALIDATION_ERROR',
    );
    assert.throws(
      () => validateMatchExplanationBody({}),
      (err: unknown) =>
        err instanceof ApiError && err.statusCode === 400 && err.code === 'VALIDATION_ERROR',
    );
    assert.throws(
      () => validateMatchExplanationBody({ candidateProfileId: VALID_UUID, extra: true }),
      (err: unknown) =>
        err instanceof ApiError && err.statusCode === 400 && err.code === 'VALIDATION_ERROR',
    );
  });
});

describe('BE-P5-07 sanitizeAiMatchExplanationOutput', () => {
  it('làm sạch chuỗi, che PII nếu AI lỡ lặp lại và giới hạn tối đa 6 mục mỗi danh sách', () => {
    const sanitized = sanitizeAiMatchExplanationOutput({
      summary: '  Hai bạn khá hợp nhau, liên hệ 0912345678 hoặc a@test.com  ',
      highlights: ['Cùng khu vực Thủ Đức', 'Cùng khu vực Thủ Đức', 123, 'Không hút thuốc'],
      considerations: ['a', 'b', 'c', 'd', 'e', 'f', 'g'],
    });

    assert.ok(sanitized);
    assert.ok(!sanitized.summary.includes('0912345678'));
    assert.ok(!sanitized.summary.includes('a@test.com'));
    assert.deepEqual(sanitized.highlights, ['Cùng khu vực Thủ Đức', 'Không hút thuốc']);
    assert.equal(sanitized.considerations.length, 6);

    const withNullArrays = sanitizeAiMatchExplanationOutput({
      summary: 'Hai bạn có mức hòa hợp tốt trên nhiều tiêu chí.',
      highlights: null,
      considerations: null,
    });
    assert.ok(withNullArrays);
    assert.deepEqual(withNullArrays.highlights, []);
    assert.deepEqual(withNullArrays.considerations, []);
  });

  it('trả về null nếu phản hồi không phải object hoặc summary rỗng/quá ngắn', () => {
    assert.equal(sanitizeAiMatchExplanationOutput(null), null);
    assert.equal(sanitizeAiMatchExplanationOutput({ summary: '   ' }), null);
    assert.equal(sanitizeAiMatchExplanationOutput({ summary: 'ok' }), null);
    assert.equal(sanitizeAiMatchExplanationOutput({ highlights: ['x'] }), null);
  });
});

describe('BE-P5-07 buildFallbackMatchNarrative', () => {
  it('tạo summary, highlights và considerations deterministic từ 7 factors', () => {
    const narrative = buildFallbackMatchNarrative(75, SAMPLE_FACTORS);

    assert.match(narrative.summary, /75\/100/);
    assert.ok(narrative.highlights.some((h) => h.includes('Khu vực mong muốn')));
    assert.ok(narrative.highlights.some((h) => h.includes('Thói quen hút thuốc')));
    assert.ok(narrative.considerations.some((c) => c.includes('Thú cưng')));
    assert.ok(narrative.considerations.some((c) => c.includes('Tần suất nấu ăn')));
  });
});
