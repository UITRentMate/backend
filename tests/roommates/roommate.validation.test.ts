import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ApiError } from '../../src/common/errors/api-error';
import {
  validateListRoommateCandidatesQuery,
  validateProfileIdParam,
  validateUpdateRoommateVisibilityBody,
  validateUpsertRoommateProfileBody,
} from '../../src/modules/roommates/roommate.validation';

function validUpsertPayload(overrides: Record<string, unknown> = {}) {
  return {
    gender: 'MALE',
    preferredGender: 'MALE',
    districtKeyword: 'Thủ Đức, Quận 9',
    maxBudget: 3_500_000,
    sleepSchedule: 'EARLY',
    smoking: false,
    hasPets: false,
    cookingFrequency: 'OCCASIONALLY',
    noiseLevel: 'QUIET',
    ...overrides,
  };
}

test('validateUpsertRoommateProfileBody accepts valid payload with and without optional fields', () => {
  const minimal = validateUpsertRoommateProfileBody(validUpsertPayload());
  assert.equal(minimal.gender, 'MALE');
  assert.equal(minimal.preferredGender, 'MALE');
  assert.equal(minimal.districtKeyword, 'Thủ Đức, Quận 9');
  assert.equal(minimal.maxBudget, 3_500_000);
  assert.equal(minimal.status, undefined);

  const full = validateUpsertRoommateProfileBody(
    validUpsertPayload({
      university: '  Đại học CNTT  ',
      major: 'Kỹ thuật Phần mềm',
      hometown: null,
      bio: 'Gọn gàng, yên tĩnh',
      status: 'PAUSED',
    }),
  );
  assert.equal(full.university, 'Đại học CNTT');
  assert.equal(full.hometown, null);
  assert.equal(full.status, 'PAUSED');
});

test('validateUpsertRoommateProfileBody rejects invalid fields, short districtKeyword tokens, and extra keys', () => {
  assert.throws(
    () => validateUpsertRoommateProfileBody(validUpsertPayload({ maxBudget: 0 })),
    (err: unknown) => err instanceof ApiError && err.statusCode === 400 && err.code === 'VALIDATION_ERROR',
  );

  assert.throws(
    () => validateUpsertRoommateProfileBody(validUpsertPayload({ districtKeyword: 'a' })),
    (err: unknown) => err instanceof ApiError && err.statusCode === 400 && err.code === 'VALIDATION_ERROR',
  );

  assert.throws(
    () => validateUpsertRoommateProfileBody(validUpsertPayload({ districtKeyword: ', , a' })),
    (err: unknown) => err instanceof ApiError && err.statusCode === 400 && err.code === 'VALIDATION_ERROR',
  );

  assert.throws(
    () => validateUpsertRoommateProfileBody(validUpsertPayload({ gender: 'OTHER' })),
    (err: unknown) => err instanceof ApiError && err.statusCode === 400 && err.code === 'VALIDATION_ERROR',
  );

  assert.throws(
    () => validateUpsertRoommateProfileBody(validUpsertPayload({ bio: 'x'.repeat(2001) })),
    (err: unknown) => err instanceof ApiError && err.statusCode === 400 && err.code === 'VALIDATION_ERROR',
  );

  assert.throws(
    () => validateUpsertRoommateProfileBody(validUpsertPayload({ userId: 'extra-not-allowed' })),
    (err: unknown) => err instanceof ApiError && err.statusCode === 400 && err.code === 'VALIDATION_ERROR',
  );

  const missingField = validUpsertPayload();
  delete (missingField as Record<string, unknown>).smoking;
  assert.throws(
    () => validateUpsertRoommateProfileBody(missingField),
    (err: unknown) => err instanceof ApiError && err.statusCode === 400 && err.code === 'VALIDATION_ERROR',
  );
});

test('validateUpdateRoommateVisibilityBody validates status and rejects extra fields', () => {
  assert.deepEqual(validateUpdateRoommateVisibilityBody({ status: 'PAUSED' }), { status: 'PAUSED' });
  assert.deepEqual(validateUpdateRoommateVisibilityBody({ status: 'SEARCHING' }), { status: 'SEARCHING' });

  assert.throws(
    () => validateUpdateRoommateVisibilityBody({ status: 'ACTIVE' }),
    (err: unknown) => err instanceof ApiError && err.statusCode === 400 && err.code === 'VALIDATION_ERROR',
  );
  assert.throws(
    () => validateUpdateRoommateVisibilityBody({ status: 'PAUSED', extra: true }),
    (err: unknown) => err instanceof ApiError && err.statusCode === 400 && err.code === 'VALIDATION_ERROR',
  );
});

test('validateListRoommateCandidatesQuery applies defaults, parses filters, and rejects invalid params', () => {
  const defaults = validateListRoommateCandidatesQuery({});
  assert.deepEqual(defaults, { page: 1, pageSize: 10 });

  const parsed = validateListRoommateCandidatesQuery({
    page: '2',
    pageSize: '25',
    district: '  Thủ Đức  ',
    university: '  UIT  ',
    minBudget: '2000000',
    maxBudget: '5000000',
    preferredGender: 'FEMALE',
    sleepSchedule: 'FLEXIBLE',
    smoking: 'false',
    hasPets: 'true',
  });
  assert.deepEqual(parsed, {
    page: 2,
    pageSize: 25,
    district: 'Thủ Đức',
    university: 'UIT',
    minBudget: 2_000_000,
    maxBudget: 5_000_000,
    preferredGender: 'FEMALE',
    sleepSchedule: 'FLEXIBLE',
    smoking: false,
    hasPets: true,
  });

  assert.throws(
    () => validateListRoommateCandidatesQuery({ district: 'q' }),
    (err: unknown) => err instanceof ApiError && err.statusCode === 400 && err.code === 'VALIDATION_ERROR',
  );
  assert.throws(
    () => validateListRoommateCandidatesQuery({ university: '   ' }),
    (err: unknown) => err instanceof ApiError && err.statusCode === 400 && err.code === 'VALIDATION_ERROR',
  );
  assert.throws(
    () => validateListRoommateCandidatesQuery({ university: 'a'.repeat(151) }),
    (err: unknown) => err instanceof ApiError && err.statusCode === 400 && err.code === 'VALIDATION_ERROR',
  );
  assert.throws(
    () => validateListRoommateCandidatesQuery({ pageSize: '51' }),
    (err: unknown) => err instanceof ApiError && err.statusCode === 400 && err.code === 'VALIDATION_ERROR',
  );
  assert.equal(validateListRoommateCandidatesQuery({ page: '10000' }).page, 10_000);
  assert.throws(
    () => validateListRoommateCandidatesQuery({ page: '10001' }),
    (err: unknown) => err instanceof ApiError && err.statusCode === 400 && err.code === 'VALIDATION_ERROR',
  );
  assert.throws(
    () => validateListRoommateCandidatesQuery({ minBudget: '5000000', maxBudget: '3000000' }),
    (err: unknown) => err instanceof ApiError && err.statusCode === 400 && err.code === 'VALIDATION_ERROR',
  );
  assert.throws(
    () => validateListRoommateCandidatesQuery({ smoking: 'yes' }),
    (err: unknown) => err instanceof ApiError && err.statusCode === 400 && err.code === 'VALIDATION_ERROR',
  );
  assert.throws(
    () => validateListRoommateCandidatesQuery({ unknownParam: '1' }),
    (err: unknown) => err instanceof ApiError && err.statusCode === 400 && err.code === 'VALIDATION_ERROR',
  );
});

test('validateProfileIdParam accepts valid UUID and rejects invalid strings', () => {
  const validId = '550E8400-E29B-41D4-A716-446655440000';
  assert.equal(validateProfileIdParam(validId), validId.toLowerCase());

  assert.throws(
    () => validateProfileIdParam('not-a-uuid'),
    (err: unknown) => err instanceof ApiError && err.statusCode === 400 && err.code === 'VALIDATION_ERROR',
  );
});
