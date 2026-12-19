import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Prisma } from '@prisma/client';
import {
  mapToGroupInvitationDTO,
  mapToRoommateGroupDTO,
} from '../../src/modules/roommates/group.mapper';
import type {
  RoommateGroupDetailRecord,
  RoommateGroupInvitationRecord,
} from '../../src/modules/roommates/group.types';
import {
  validateCreateGroupBody,
  validateCreateInvitationBody,
  validateGroupIdParam,
  validateInvitationIdParam,
  validateJoinByCodeBody,
  validateListInvitationsQuery,
  validateMemberIdParam,
  validateRespondInvitationBody,
  validateTransferLeaderBody,
} from '../../src/modules/roommates/group.validation';
import { validateCreateRentalRequest } from '../../src/modules/rental-requests/rental-request.validation';

const VALID_UUID = '550e8400-e29b-41d4-a716-446655440001';
const VALID_UUID_2 = '550e8400-e29b-41d4-a716-446655440002';

test('validateCreateGroupBody accepts valid input and rejects out-of-range maxMembers / budget', () => {
  const valid = validateCreateGroupBody({
    name: '  Nhóm UIT  ',
    description: '  Tìm phòng gần Làng ĐH  ',
    districtKeyword: '  Thủ Đức  ',
    budgetPerPerson: 2_500_000,
    maxMembers: 4,
  });
  assert.equal(valid.name, 'Nhóm UIT');
  assert.equal(valid.description, 'Tìm phòng gần Làng ĐH');
  assert.equal(valid.districtKeyword, 'Thủ Đức');
  assert.equal(valid.budgetPerPerson, 2_500_000);
  assert.equal(valid.maxMembers, 4);

  assert.throws(
    () =>
      validateCreateGroupBody({
        name: 'Nhóm lỗi',
        districtKeyword: 'Thủ Đức',
        budgetPerPerson: 2_500_000,
        maxMembers: 1,
      }),
    /Dữ liệu đầu vào không hợp lệ/,
  );

  assert.throws(
    () =>
      validateCreateGroupBody({
        name: 'Nhóm lỗi',
        districtKeyword: 'Thủ Đức',
        budgetPerPerson: 2_500_000,
        maxMembers: 7,
      }),
    /Dữ liệu đầu vào không hợp lệ/,
  );

  assert.throws(
    () =>
      validateCreateGroupBody({
        name: 'Nhóm lỗi',
        districtKeyword: 'Thủ Đức',
        budgetPerPerson: 0,
        maxMembers: 3,
      }),
    /Dữ liệu đầu vào không hợp lệ/,
  );

  assert.throws(
    () =>
      validateCreateGroupBody({
        name: 'Nhóm lỗi',
        districtKeyword: 'Thủ Đức',
        budgetPerPerson: 2_500_000,
        maxMembers: 3,
        extraField: true,
      }),
    /Dữ liệu đầu vào không hợp lệ/,
  );
});

test('validateJoinByCodeBody uppercases valid 8-char alphanumeric code and rejects invalid codes', () => {
  const result = validateJoinByCodeBody({ groupCode: '  ab12cd34  ' });
  assert.equal(result.groupCode, 'AB12CD34');

  assert.throws(() => validateJoinByCodeBody({ groupCode: 'SHORT' }));
  assert.throws(() => validateJoinByCodeBody({ groupCode: 'AB12-D34' }));
});

test('validateCreateInvitationBody, respond, transfer leader, list query, and UUID params', () => {
  const invite = validateCreateInvitationBody({
    invitedProfileId: VALID_UUID.toUpperCase(),
    message: '  Tham gia nhóm nhé  ',
  });
  assert.equal(invite.invitedProfileId, VALID_UUID);
  assert.equal(invite.message, 'Tham gia nhóm nhé');

  assert.equal(validateRespondInvitationBody({ status: 'ACCEPTED' }).status, 'ACCEPTED');
  assert.equal(validateRespondInvitationBody({ status: 'REJECTED' }).status, 'REJECTED');
  assert.equal(validateRespondInvitationBody({ status: 'CANCELLED' }).status, 'CANCELLED');
  assert.throws(() => validateRespondInvitationBody({ status: 'PENDING' }));

  const transfer = validateTransferLeaderBody({ targetProfileId: VALID_UUID_2 });
  assert.equal(transfer.targetProfileId, VALID_UUID_2);

  const query = validateListInvitationsQuery({
    direction: 'RECEIVED',
    status: 'PENDING',
    page: '2',
    pageSize: '20',
  });
  assert.deepEqual(query, {
    direction: 'RECEIVED',
    status: 'PENDING',
    page: 2,
    pageSize: 20,
  });

  assert.equal(validateGroupIdParam(VALID_UUID), VALID_UUID);
  assert.equal(validateInvitationIdParam(VALID_UUID), VALID_UUID);
  assert.equal(validateMemberIdParam(VALID_UUID), VALID_UUID);
  assert.throws(() => validateGroupIdParam('not-a-uuid'));
});

test('validateCreateRentalRequest supports optional roommateGroupId', () => {
  const futureDate = new Date();
  futureDate.setDate(futureDate.getDate() + 10);
  const dateStr = futureDate.toISOString().split('T')[0];

  const withGroup = validateCreateRentalRequest({
    roomId: VALID_UUID,
    desiredMoveInDate: dateStr,
    roommateGroupId: VALID_UUID_2.toUpperCase(),
  });
  assert.equal(withGroup.roommateGroupId, VALID_UUID_2);

  const withoutGroup = validateCreateRentalRequest({
    roomId: VALID_UUID,
    desiredMoveInDate: dateStr,
  });
  assert.equal(withoutGroup.roommateGroupId, null);

  assert.throws(() =>
    validateCreateRentalRequest({
      roomId: VALID_UUID,
      desiredMoveInDate: dateStr,
      roommateGroupId: 'invalid-uuid',
    }),
  );
});

test('mapToRoommateGroupDTO and mapToGroupInvitationDTO map Decimal and nested fields accurately', () => {
  const now = new Date('2026-12-19T04:00:00.000Z');
  const groupRecord: RoommateGroupDetailRecord = {
    id: VALID_UUID,
    name: 'Nhóm A',
    description: null,
    groupCode: 'ABCD1234',
    leaderProfileId: VALID_UUID_2,
    districtKeyword: 'Thủ Đức',
    budgetPerPerson: new Prisma.Decimal(3_000_000),
    maxMembers: 3,
    status: 'OPEN',
    createdAt: now,
    updatedAt: now,
    members: [
      {
        id: '550e8400-e29b-41d4-a716-446655440010',
        groupId: VALID_UUID,
        profileId: VALID_UUID_2,
        role: 'LEADER',
        joinedAt: now,
        leftAt: null,
        profile: {
          id: VALID_UUID_2,
          userId: '550e8400-e29b-41d4-a716-446655440011',
          gender: 'MALE',
          sleepSchedule: 'EARLY',
          smoking: false,
          hasPets: false,
          university: 'UIT',
          major: 'SE',
          hometown: 'TP.HCM',
          status: 'SEARCHING',
          user: {
            id: '550e8400-e29b-41d4-a716-446655440011',
            fullName: 'Leader A',
            phone: '0901111222',
            avatarUrl: null,
            role: 'TENANT',
            accountStatus: 'ACTIVE',
          },
        },
      },
    ],
    rentalRequests: [],
    conversations: [{ id: '550e8400-e29b-41d4-a716-446655440099' }],
  };

  const dto = mapToRoommateGroupDTO(groupRecord);
  assert.equal(dto.budgetPerPerson, 3_000_000);
  assert.equal(dto.activeMemberCount, 1);
  assert.equal(dto.conversationId, '550e8400-e29b-41d4-a716-446655440099');
  assert.equal(dto.members[0].fullName, 'Leader A');

  const invitationRecord: RoommateGroupInvitationRecord = {
    id: '550e8400-e29b-41d4-a716-446655440050',
    groupId: VALID_UUID,
    invitedProfileId: '550e8400-e29b-41d4-a716-446655440051',
    invitedByProfileId: VALID_UUID_2,
    message: 'Chào bạn',
    status: 'PENDING',
    createdAt: now,
    respondedAt: null,
    group: {
      id: VALID_UUID,
      name: 'Nhóm A',
      groupCode: 'ABCD1234',
      districtKeyword: 'Thủ Đức',
      budgetPerPerson: new Prisma.Decimal(3_000_000),
      maxMembers: 3,
      status: 'OPEN',
      leaderProfileId: VALID_UUID_2,
    },
    invitedProfile: {
      id: '550e8400-e29b-41d4-a716-446655440051',
      userId: '550e8400-e29b-41d4-a716-446655440052',
      user: {
        id: '550e8400-e29b-41d4-a716-446655440052',
        fullName: 'Invitee B',
        avatarUrl: null,
      },
    },
    invitedByProfile: {
      id: VALID_UUID_2,
      userId: '550e8400-e29b-41d4-a716-446655440011',
      user: {
        id: '550e8400-e29b-41d4-a716-446655440011',
        fullName: 'Leader A',
        avatarUrl: null,
      },
    },
  };

  const invDto = mapToGroupInvitationDTO(invitationRecord);
  assert.equal(invDto.budgetPerPerson, 3_000_000);
  assert.equal(invDto.invitedUser.fullName, 'Invitee B');
  assert.equal(invDto.invitedByUser.fullName, 'Leader A');
});
