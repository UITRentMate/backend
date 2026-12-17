import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Prisma } from '@prisma/client';
import { ApiError } from '../../src/common/errors/api-error';
import { mapToRoommateConnectionDTO } from '../../src/modules/roommates/connection.mapper';
import type { RoommateConnectionWithProfilesRecord } from '../../src/modules/roommates/connection.types';
import {
  validateConnectionIdParam,
  validateCreateConnectionBody,
  validateListConnectionsQuery,
} from '../../src/modules/roommates/connection.validation';

const SENDER_PROFILE_ID = '550e8400-e29b-41d4-a716-446655440101';
const RECEIVER_PROFILE_ID = '550e8400-e29b-41d4-a716-446655440102';
const CONNECTION_ID = '550e8400-e29b-41d4-a716-446655440201';

function makeConnectionRecord(
  status: string,
): RoommateConnectionWithProfilesRecord {
  const now = new Date('2026-12-15T07:00:00.000Z');
  return {
    id: CONNECTION_ID,
    senderProfileId: SENDER_PROFILE_ID,
    receiverProfileId: RECEIVER_PROFILE_ID,
    matchScore: new Prisma.Decimal(85),
    message: 'Chào bạn, mình cũng tìm phòng khu Thủ Đức.',
    status,
    createdAt: now,
    respondedAt: status === 'PENDING' ? null : now,
    acceptedAt: status === 'ACCEPTED' ? now : null,
    senderProfile: {
      id: SENDER_PROFILE_ID,
      userId: '550e8400-e29b-41d4-a716-446655440001',
      gender: 'MALE',
      preferredGender: 'ANY',
      districtKeyword: 'Thủ Đức',
      maxBudget: new Prisma.Decimal(3_500_000),
      sleepSchedule: 'EARLY',
      smoking: false,
      hasPets: false,
      cookingFrequency: 'OCCASIONALLY',
      noiseLevel: 'QUIET',
      university: 'UIT',
      major: 'SE',
      hometown: 'Đà Nẵng',
      bio: 'Gọn gàng',
      status: 'SEARCHING',
      createdAt: now,
      updatedAt: now,
      user: {
        id: '550e8400-e29b-41d4-a716-446655440001',
        fullName: 'Nguyễn Văn An',
        phone: '0901111111',
        avatarUrl: null,
        role: 'TENANT',
        accountStatus: 'ACTIVE',
      },
    },
    receiverProfile: {
      id: RECEIVER_PROFILE_ID,
      userId: '550e8400-e29b-41d4-a716-446655440002',
      gender: 'MALE',
      preferredGender: 'MALE',
      districtKeyword: 'Thủ Đức, Quận 9',
      maxBudget: new Prisma.Decimal(4_000_000),
      sleepSchedule: 'EARLY',
      smoking: false,
      hasPets: false,
      cookingFrequency: 'RARELY',
      noiseLevel: 'QUIET',
      university: 'UIT',
      major: 'CS',
      hometown: 'Huế',
      bio: 'Thích yên tĩnh',
      status: 'SEARCHING',
      createdAt: now,
      updatedAt: now,
      user: {
        id: '550e8400-e29b-41d4-a716-446655440002',
        fullName: 'Trần Văn Bình',
        phone: '0902222222',
        avatarUrl: 'https://example.com/b.png',
        role: 'TENANT',
        accountStatus: 'ACTIVE',
      },
    },
  };
}

test('validateCreateConnectionBody accepts valid payload, normalizes UUID and trims message', () => {
  const result = validateCreateConnectionBody({
    receiverProfileId: `  ${RECEIVER_PROFILE_ID.toUpperCase()}  `,
    message: '  Xin chào bạn  ',
  });
  assert.deepEqual(result, {
    receiverProfileId: RECEIVER_PROFILE_ID,
    message: 'Xin chào bạn',
  });

  const emptyMessage = validateCreateConnectionBody({
    receiverProfileId: RECEIVER_PROFILE_ID,
    message: '   ',
  });
  assert.equal(emptyMessage.message, null);

  const omittedMessage = validateCreateConnectionBody({
    receiverProfileId: RECEIVER_PROFILE_ID,
  });
  assert.equal(omittedMessage.message, null);
});

test('validateCreateConnectionBody rejects invalid UUID, >500 chars message, and unknown fields', () => {
  assert.throws(
    () => validateCreateConnectionBody({ receiverProfileId: 'not-a-uuid' }),
    (err: unknown) => err instanceof ApiError && err.statusCode === 400 && err.code === 'VALIDATION_ERROR',
  );

  assert.throws(
    () =>
      validateCreateConnectionBody({
        receiverProfileId: RECEIVER_PROFILE_ID,
        message: 'a'.repeat(501),
      }),
    (err: unknown) => err instanceof ApiError && err.statusCode === 400 && err.code === 'VALIDATION_ERROR',
  );

  const exact500 = validateCreateConnectionBody({
    receiverProfileId: RECEIVER_PROFILE_ID,
    message: 'a'.repeat(500),
  });
  assert.equal(exact500.message?.length, 500);

  assert.throws(
    () =>
      validateCreateConnectionBody({
        receiverProfileId: RECEIVER_PROFILE_ID,
        extraField: 'nope',
      }),
    (err: unknown) => err instanceof ApiError && err.statusCode === 400 && err.code === 'VALIDATION_ERROR',
  );
});

test('validateListConnectionsQuery applies defaults and rejects invalid values', () => {
  const defaults = validateListConnectionsQuery({});
  assert.equal(defaults.direction, 'ALL');
  assert.equal(defaults.status, undefined);
  assert.equal(defaults.page, 1);
  assert.equal(defaults.pageSize, 10);

  const valid = validateListConnectionsQuery({
    direction: 'RECEIVED',
    status: 'PENDING',
    page: '2',
    pageSize: '25',
  });
  assert.deepEqual(valid, {
    direction: 'RECEIVED',
    status: 'PENDING',
    page: 2,
    pageSize: 25,
  });

  assert.throws(
    () => validateListConnectionsQuery({ direction: 'INVALID' }),
    (err: unknown) => err instanceof ApiError && err.statusCode === 400,
  );
  assert.throws(
    () => validateListConnectionsQuery({ status: 'UNKNOWN' }),
    (err: unknown) => err instanceof ApiError && err.statusCode === 400,
  );
  assert.throws(
    () => validateListConnectionsQuery({ page: '0' }),
    (err: unknown) => err instanceof ApiError && err.statusCode === 400,
  );
  assert.throws(
    () => validateListConnectionsQuery({ page: '10001' }),
    (err: unknown) => err instanceof ApiError && err.statusCode === 400,
  );
  assert.throws(
    () => validateListConnectionsQuery({ pageSize: '51' }),
    (err: unknown) => err instanceof ApiError && err.statusCode === 400,
  );
});

test('validateConnectionIdParam normalizes valid UUID and rejects invalid param', () => {
  assert.equal(
    validateConnectionIdParam(` ${CONNECTION_ID.toUpperCase()} `),
    CONNECTION_ID,
  );
  assert.throws(
    () => validateConnectionIdParam('123'),
    (err: unknown) => err instanceof ApiError && err.statusCode === 400 && err.code === 'VALIDATION_ERROR',
  );
});

test('mapToRoommateConnectionDTO masks phone for PENDING/REJECTED/CANCELLED and unlocks only for ACCEPTED (BR-22)', () => {
  for (const status of ['PENDING', 'REJECTED', 'CANCELLED']) {
    const asSender = mapToRoommateConnectionDTO(makeConnectionRecord(status), SENDER_PROFILE_ID);
    assert.equal(asSender.direction, 'SENT');
    assert.equal(asSender.counterpart.profileId, RECEIVER_PROFILE_ID);
    assert.equal(asSender.counterpart.isPhoneUnlocked, false);
    assert.equal(asSender.counterpart.phone, null);
    assert.equal(asSender.counterpart.email, null);

    const asReceiver = mapToRoommateConnectionDTO(makeConnectionRecord(status), RECEIVER_PROFILE_ID);
    assert.equal(asReceiver.direction, 'RECEIVED');
    assert.equal(asReceiver.counterpart.profileId, SENDER_PROFILE_ID);
    assert.equal(asReceiver.counterpart.isPhoneUnlocked, false);
    assert.equal(asReceiver.counterpart.phone, null);
    assert.equal(asReceiver.counterpart.email, null);
  }

  const acceptedAsSender = mapToRoommateConnectionDTO(
    makeConnectionRecord('ACCEPTED'),
    SENDER_PROFILE_ID,
  );
  assert.equal(acceptedAsSender.counterpart.isPhoneUnlocked, true);
  assert.equal(acceptedAsSender.counterpart.phone, '0902222222');
  assert.equal(acceptedAsSender.counterpart.email, null);

  const acceptedAsReceiver = mapToRoommateConnectionDTO(
    makeConnectionRecord('ACCEPTED'),
    RECEIVER_PROFILE_ID,
  );
  assert.equal(acceptedAsReceiver.counterpart.isPhoneUnlocked, true);
  assert.equal(acceptedAsReceiver.counterpart.phone, '0901111111');
  assert.equal(acceptedAsReceiver.counterpart.email, null);

  const lockedCounterpartRecord = makeConnectionRecord('ACCEPTED');
  lockedCounterpartRecord.receiverProfile.user.accountStatus = 'LOCKED';
  const lockedView = mapToRoommateConnectionDTO(lockedCounterpartRecord, SENDER_PROFILE_ID);
  assert.equal(lockedView.counterpart.isPhoneUnlocked, false);
  assert.equal(lockedView.counterpart.phone, null);

  const nonTenantCounterpartRecord = makeConnectionRecord('ACCEPTED');
  nonTenantCounterpartRecord.receiverProfile.user.role = 'LANDLORD';
  const nonTenantView = mapToRoommateConnectionDTO(nonTenantCounterpartRecord, SENDER_PROFILE_ID);
  assert.equal(nonTenantView.counterpart.isPhoneUnlocked, false);
  assert.equal(nonTenantView.counterpart.phone, null);
});
