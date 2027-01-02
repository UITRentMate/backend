import { Prisma } from '@prisma/client';
import assert from 'node:assert/strict';
import { afterEach, describe, test } from 'node:test';

import {
  COMPLAINT_REASON_CODE,
  COMPLAINT_STATUS,
  OPEN_COMPLAINT_STATUSES,
} from '../../src/common/constants/admin-complaint.constants';
import { CONTRACT_STATUS } from '../../src/common/constants/phase3-status';
import { ApiError } from '../../src/common/errors/api-error';
import type { CurrentUser } from '../../src/common/middleware/require-role';
import { prisma } from '../../src/infrastructure/database/prisma';
import {
  AssistantToolCollector,
  createTenantToolExecutor,
} from '../../src/modules/ai/assistant.tools';
import { ComplaintRepository } from '../../src/modules/complaints/complaint.repository';
import { ComplaintService } from '../../src/modules/complaints/complaint.service';
import type {
  ComplaintDetailRow,
  RoomTargetRow,
} from '../../src/modules/complaints/complaint.types';
import { acceptContractTerms } from '../../src/modules/contracts/contract.service';
import { submitDepositReceipt } from '../../src/modules/deposits/deposit.service';
import { mediaService } from '../../src/modules/media/media.service';
import { RentalRequestRepository } from '../../src/modules/rental-requests/rental-request.repository';
import { RentalRequestService } from '../../src/modules/rental-requests/rental-request.service';

const undo: Array<() => void> = [];
afterEach(() => {
  while (undo.length > 0) {
    undo.pop()!();
  }
});

function stub(target: any, key: string, impl: (...args: any[]) => any) {
  const original = target[key];
  target[key] = impl;
  undo.push(() => {
    target[key] = original;
  });
}

async function assertApiError(
  fn: () => Promise<unknown>,
  statusCode: number,
  code: string,
) {
  await assert.rejects(fn, (err: unknown) => {
    assert(err instanceof ApiError, `Expected ApiError, got ${String(err)}`);
    assert.equal(err.statusCode, statusCode);
    assert.equal(err.code, code);
    return true;
  });
}

const LANDLORD_ID = '11111111-1111-4111-8111-111111111101';
const TENANT_ID = '11111111-1111-4111-8111-111111111102';
const CO_RESIDENT_ID = '11111111-1111-4111-8111-111111111103';
const ADMIN_ID = '11111111-1111-4111-8111-111111111104';
const PROPERTY_ID = '22222222-2222-4222-8222-222222222201';
const ROOM_ID = '33333333-3333-4333-8333-333333333301';
const CONTRACT_ID = '44444444-4444-4444-8444-444444444401';
const REQUEST_ID = '55555555-5555-4555-8555-555555555501';
const COMPLAINT_ID = '66666666-6666-4666-8666-666666666601';

const PNG_BYTES = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

const TENANT_USER: CurrentUser = {
  id: TENANT_ID,
  role: 'TENANT',
  accountStatus: 'ACTIVE',
  fullName: 'Nguyễn Văn A',
};

function makeLifecycleContract(overrides: Record<string, unknown> = {}) {
  const baseRoom = {
    roomCode: 'P.101',
    occupancyStatus: 'HELD',
    isArchived: false,
    adminLocked: false,
    property: {
      landlordId: LANDLORD_ID,
      name: 'Nhà trọ Xanh',
      status: 'ACTIVE',
      landlord: { accountStatus: 'ACTIVE' },
    },
  };
  return {
    id: CONTRACT_ID,
    roomId: ROOM_ID,
    tenantId: TENANT_ID,
    rentalRequestId: null,
    renewedFromId: null,
    startDate: new Date('2027-02-01T00:00:00.000Z'),
    endDate: new Date('2027-08-01T00:00:00.000Z'),
    status: CONTRACT_STATUS.PENDING_TENANT_CONFIRMATION,
    pendingMoveout: false,
    rentSnapshot: new Prisma.Decimal('3500000.00'),
    depositSnapshot: new Prisma.Decimal('3500000.00'),
    electricityRate: new Prisma.Decimal('3500.00'),
    waterRate: new Prisma.Decimal('18000.00'),
    depositCarried: new Prisma.Decimal('0.00'),
    holdExpiresAt: new Date(Date.now() + 24 * 3600 * 1000),
    tenantNote: null,
    cancellationReason: null,
    acceptedAt: null,
    depositDeadlineAt: null,
    activatedAt: null,
    contractServiceFees: [],
    handoverRecord: null,
    depositReceipts: [],
    tenant: { accountStatus: 'ACTIVE' },
    room: baseRoom,
    ...overrides,
  };
}

function makeRoomTarget(overrides: Partial<RoomTargetRow> = {}): RoomTargetRow {
  return {
    id: ROOM_ID,
    isArchived: false,
    adminLocked: false,
    visibilityStatus: 'VISIBLE',
    property: {
      id: PROPERTY_ID,
      landlordId: LANDLORD_ID,
      status: 'ACTIVE',
    },
    ...overrides,
  };
}

function makeComplaintDetailRow(
  overrides: Partial<ComplaintDetailRow> = {},
): ComplaintDetailRow {
  const now = new Date('2027-01-02T08:00:00.000Z');
  return {
    id: COMPLAINT_ID,
    reporterId: TENANT_ID,
    targetUserId: LANDLORD_ID,
    targetRoomId: ROOM_ID,
    originTicketId: null,
    contractId: null,
    subject: 'Khiếu nại hợp lệ',
    reason: COMPLAINT_REASON_CODE.OTHER,
    description: 'Mô tả chi tiết khiếu nại hợp lệ.',
    evidenceUrl: null,
    evidenceRequestMessage: null,
    extraEvidenceUrl: null,
    evidenceNote: null,
    status: COMPLAINT_STATUS.SUBMITTED,
    handledById: null,
    resolution: null,
    createdAt: now,
    updatedAt: now,
    reporter: { id: TENANT_ID, fullName: 'Tenant', avatarUrl: null, role: 'TENANT' },
    targetUser: { id: LANDLORD_ID, fullName: 'Landlord', avatarUrl: null, role: 'LANDLORD' },
    targetRoom: {
      id: ROOM_ID,
      roomCode: 'P.101',
      property: { id: PROPERTY_ID, name: 'Nhà trọ Xanh' },
    },
    originTicket: null,
    contract: null,
    handledBy: null,
    ...overrides,
  };
}

function stubComplaintTx() {
  const created: any[] = [];
  stub(ComplaintRepository, 'withTransaction', async (fn: any) => fn({} as any));
  stub(ComplaintRepository, 'findActiveAdminIds', async () => [ADMIN_ID]);
  stub(ComplaintRepository, 'recordComplaintAudit', async () => undefined);
  stub(ComplaintRepository, 'createComplaintNotifications', async () => undefined);
  stub(ComplaintRepository, 'createComplaint', async (_tx: any, data: any) => {
    created.push(data);
    return makeComplaintDetailRow({
      id: data.id,
      reporterId: data.reporterId,
      targetUserId: data.targetUserId,
      targetRoomId: data.targetRoomId,
      subject: data.subject,
      reason: data.reason,
      description: data.description,
      status: data.status,
    });
  });
  return created;
}

describe('M7 — Deposits upper bound guard', () => {
  test('rejects excess deposit amount with 400 EXCESS_DEPOSIT_AMOUNT without uploading', async () => {
    const deadline = new Date(Date.now() + 24 * 3600 * 1000);
    const depositContract = {
      tenantId: TENANT_ID,
      status: CONTRACT_STATUS.AWAITING_DEPOSIT,
      depositSnapshot: new Prisma.Decimal('3500000.00'),
      depositDeadlineAt: deadline,
      room: { property: { landlordId: LANDLORD_ID } },
      depositReceipts: [],
    };
    let uploadCalls = 0;

    stub(prisma.contract, 'findMany', async () => []);
    stub(prisma.contract, 'findFirst', async () => depositContract);
    stub(mediaService, 'uploadStream', async () => {
      uploadCalls += 1;
      return {
        publicId: 'pub-1',
        secureUrl: 'https://example.test/proof.png',
        assetRef: 'cloudinary-auth:v1:png:pub-1',
        format: 'png',
        deliveryType: 'authenticated',
      };
    });

    await assertApiError(
      () => submitDepositReceipt(TENANT_ID, CONTRACT_ID, new Prisma.Decimal('3500000.01'), PNG_BYTES),
      400,
      'EXCESS_DEPOSIT_AMOUNT',
    );
    assert.equal(uploadCalls, 0);

    await assertApiError(
      () => submitDepositReceipt(TENANT_ID, CONTRACT_ID, new Prisma.Decimal('3499999.99'), PNG_BYTES),
      400,
      'INSUFFICIENT_DEPOSIT_AMOUNT',
    );
    assert.equal(uploadCalls, 0);

    stub(prisma, '$transaction', async (work: any) =>
      work({
        $queryRaw: async () => [],
        contract: { findFirst: async () => depositContract },
        depositReceipt: {
          create: async ({ data }: any) => ({
            id: 'rcpt-1',
            contractId: data.contractId,
            amount: data.amount,
            proofUrl: data.proofUrl,
            status: 'PENDING',
            submittedAt: new Date('2027-01-02T08:00:00.000Z'),
            confirmedById: null,
            confirmedAt: null,
            rejectionReason: null,
          }),
        },
        notification: { create: async () => ({}) },
      }),
    );

    const ok = await submitDepositReceipt(
      TENANT_ID,
      CONTRACT_ID,
      new Prisma.Decimal('3500000.00'),
      PNG_BYTES,
    );
    assert.equal(ok.amount, '3500000.00');
    assert.equal(uploadCalls, 1);
  });
});

describe('Low #2 — acceptContractTerms room & account guards', () => {
  test('findLifecycleContract selects landlord.accountStatus alongside room/tenant guards', async () => {
    let capturedInclude: any = null;
    stub(prisma, '$transaction', async (work: any) =>
      work({
        $queryRaw: async () => [],
        contract: {
          findFirst: async () => ({ roomId: ROOM_ID }),
          findUnique: async (args: any) => {
            capturedInclude = args.include;
            return makeLifecycleContract();
          },
          update: async ({ data }: any) =>
            makeLifecycleContract({
              status: data.status,
              acceptedAt: data.acceptedAt,
              depositDeadlineAt: data.depositDeadlineAt,
            }),
        },
        auditLog: { create: async () => ({}) },
        notification: { createMany: async () => ({ count: 2 }) },
      }),
    );

    const accepted = await acceptContractTerms(TENANT_ID, CONTRACT_ID);
    assert.equal(accepted.status, CONTRACT_STATUS.AWAITING_DEPOSIT);
    assert.equal(capturedInclude?.room?.select?.adminLocked, true);
    assert.equal(capturedInclude?.room?.select?.isArchived, true);
    assert.equal(capturedInclude?.room?.select?.property?.select?.status, true);
    assert.equal(
      capturedInclude?.room?.select?.property?.select?.landlord?.select?.accountStatus,
      true,
    );
    assert.equal(capturedInclude?.tenant?.select?.accountStatus, true);
  });

  test('blocks room adminLocked/isArchived/non-ACTIVE property with 409 ROOM_UNAVAILABLE', async () => {
    const cases = [
      makeLifecycleContract({
        room: { ...makeLifecycleContract().room, adminLocked: true },
      }),
      makeLifecycleContract({
        room: { ...makeLifecycleContract().room, isArchived: true },
      }),
      makeLifecycleContract({
        room: {
          ...makeLifecycleContract().room,
          property: { ...makeLifecycleContract().room.property, status: 'INACTIVE' },
        },
      }),
    ];

    for (const row of cases) {
      stub(prisma, '$transaction', async (work: any) =>
        work({
          $queryRaw: async () => [],
          contract: {
            findFirst: async () => ({ roomId: ROOM_ID }),
            findUnique: async () => row,
          },
        }),
      );
      await assertApiError(() => acceptContractTerms(TENANT_ID, CONTRACT_ID), 409, 'ROOM_UNAVAILABLE');
    }
  });

  test('blocks inactive landlord or tenant account with 409 ACCOUNT_NOT_ACTIVE', async () => {
    const cases = [
      makeLifecycleContract({
        room: {
          ...makeLifecycleContract().room,
          property: {
            ...makeLifecycleContract().room.property,
            landlord: { accountStatus: 'LOCKED' },
          },
        },
      }),
      makeLifecycleContract({
        tenant: { accountStatus: 'LOCKED' },
      }),
    ];

    for (const row of cases) {
      stub(prisma, '$transaction', async (work: any) =>
        work({
          $queryRaw: async () => [],
          contract: {
            findFirst: async () => ({ roomId: ROOM_ID }),
            findUnique: async () => row,
          },
        }),
      );
      await assertApiError(
        () => acceptContractTerms(TENANT_ID, CONTRACT_ID),
        409,
        'ACCOUNT_NOT_ACTIVE',
      );
    }
  });
});

describe('M11 — RentalRequest tenant accountStatus & badDebt guards', () => {
  test('createRentalRequest blocks inactive tenant and bad debt, allows multi-room active tenant', async () => {
    stub(prisma.contract, 'findMany', async () => []);

    const makeTx = (tenantRow: { accountStatus: string; hasBadDebt: boolean }) => ({
      $queryRaw: async () => [],
      user: { findUnique: async () => tenantRow },
      notification: { create: async () => ({}) },
    });

    stub(prisma, '$transaction', async (work: any) =>
      work(makeTx({ accountStatus: 'LOCKED', hasBadDebt: false })),
    );
    await assertApiError(
      () =>
        RentalRequestService.createRentalRequest(TENANT_ID, {
          roomId: ROOM_ID,
          desiredMoveInDate: '2099-12-01',
        }),
      409,
      'TENANT_ACCOUNT_INACTIVE',
    );

    stub(prisma, '$transaction', async (work: any) =>
      work(makeTx({ accountStatus: 'ACTIVE', hasBadDebt: true })),
    );
    await assertApiError(
      () =>
        RentalRequestService.createRentalRequest(TENANT_ID, {
          roomId: ROOM_ID,
          desiredMoveInDate: '2099-12-01',
        }),
      409,
      'TENANT_HAS_BAD_DEBT',
    );

    stub(prisma, '$transaction', async (work: any) =>
      work(makeTx({ accountStatus: 'ACTIVE', hasBadDebt: false })),
    );
    stub(RentalRequestRepository, 'findEligiblePublicRoom', async () => ({
      id: ROOM_ID,
      roomCode: 'P.101',
      maxOccupants: 2,
      property: { name: 'Nhà trọ Xanh', landlordId: LANDLORD_ID },
    }));
    stub(RentalRequestRepository, 'findPendingByTenantAndRoom', async () => null);
    stub(RentalRequestRepository, 'createRentalRequest', async () => ({
      id: REQUEST_ID,
      roomId: ROOM_ID,
      tenantId: TENANT_ID,
      roommateGroupId: null,
      desiredStartDate: new Date('2099-12-01'),
      durationMonths: 6,
      message: null,
      status: 'PENDING',
      rejectionReason: null,
      reviewedAt: null,
      createdAt: new Date('2027-01-02T08:00:00.000Z'),
    }));

    const created = await RentalRequestService.createRentalRequest(TENANT_ID, {
      roomId: ROOM_ID,
      desiredMoveInDate: '2099-12-01',
      durationMonths: 6,
    });
    assert.equal(created.status, 'PENDING');
  });

  test('approveRentalRequest selects tenant eligibility and blocks inactive / badDebt tenant', async () => {
    let capturedInclude: any = null;
    stub(RentalRequestRepository, 'findRoomForApproval', async () => ({ roomId: ROOM_ID }));
    stub(prisma.contract, 'findMany', async () => []);

    const makeRequestRow = (tenant: { id: string; accountStatus: string; hasBadDebt: boolean }) => ({
      id: REQUEST_ID,
      roomId: ROOM_ID,
      tenantId: TENANT_ID,
      status: 'PENDING',
      desiredStartDate: new Date('2099-12-01'),
      durationMonths: 6,
      tenant,
      room: {
        occupancyStatus: 'VACANT',
        isArchived: false,
        adminLocked: false,
        monthlyRent: new Prisma.Decimal('3500000.00'),
        depositRequired: new Prisma.Decimal('3500000.00'),
        electricityRate: new Prisma.Decimal('3500.00'),
        waterRate: new Prisma.Decimal('18000.00'),
        property: { status: 'ACTIVE' },
        serviceFees: [],
      },
    });

    stub(prisma, '$transaction', async (work: any) =>
      work({
        $queryRaw: async () => [],
        rentalRequest: {
          findFirst: async (args: any) => {
            capturedInclude = args.include;
            return makeRequestRow({ id: TENANT_ID, accountStatus: 'LOCKED', hasBadDebt: false });
          },
        },
        contract: { findFirst: async () => null },
      }),
    );

    await assertApiError(
      () => RentalRequestService.approveRentalRequest(LANDLORD_ID, REQUEST_ID),
      409,
      'TENANT_ACCOUNT_INACTIVE',
    );
    assert.deepEqual(capturedInclude?.tenant, {
      select: { id: true, accountStatus: true, hasBadDebt: true },
    });

    stub(prisma, '$transaction', async (work: any) =>
      work({
        $queryRaw: async () => [],
        rentalRequest: {
          findFirst: async () =>
            makeRequestRow({ id: TENANT_ID, accountStatus: 'ACTIVE', hasBadDebt: true }),
        },
        contract: { findFirst: async () => null },
      }),
    );
    await assertApiError(
      () => RentalRequestService.approveRentalRequest(LANDLORD_ID, REQUEST_ID),
      409,
      'TENANT_HAS_BAD_DEBT',
    );

    stub(prisma, '$transaction', async (work: any) =>
      work({
        $queryRaw: async () => [],
        rentalRequest: {
          findFirst: async () =>
            makeRequestRow({ id: TENANT_ID, accountStatus: 'ACTIVE', hasBadDebt: false }),
          updateMany: async () => ({ count: 1 }),
          updateManyAndReturn: async () => [],
        },
        room: { update: async () => ({}) },
        contract: {
          findFirst: async () => null,
          create: async ({ data }: any) => ({
            id: CONTRACT_ID,
            ...data,
            contractServiceFees: [],
          }),
        },
        notification: { create: async () => ({}), createMany: async () => ({ count: 0 }) },
        auditLog: { create: async () => ({}) },
      }),
    );
    const approved = await RentalRequestService.approveRentalRequest(LANDLORD_ID, REQUEST_ID);
    assert.equal(approved.status, 'APPROVED');
  });
});

describe('M10 — Complaint room & user eligibility and duplicate guards', () => {
  test('repository helpers query OPEN_COMPLAINT_STATUSES and check all interaction types', async () => {
    const capturedRoomFindFirst: any[] = [];
    const capturedUserFindFirst: any[] = [];
    const mockDb = {
      room: {
        findUnique: async (args: any) => {
          assert.equal(args.select.isArchived, true);
          assert.equal(args.select.adminLocked, true);
          assert.equal(args.select.visibilityStatus, true);
          assert.equal(args.select.property.select.status, true);
          assert.equal(args.select.property.select.landlordId, true);
          return makeRoomTarget();
        },
      },
      complaint: {
        findFirst: async (args: any) => {
          if ('targetRoomId' in args.where) capturedRoomFindFirst.push(args.where);
          if ('targetUserId' in args.where) capturedUserFindFirst.push(args.where);
          return { id: COMPLAINT_ID };
        },
      },
      contract: { findFirst: async () => null },
      viewingAppointment: { findFirst: async () => null },
      rentalRequest: { findFirst: async () => null },
      conversation: { findFirst: async () => null },
      roommateConnection: { findFirst: async () => null },
      roommateGroupMember: { findFirst: async () => null },
    };

    await ComplaintRepository.findRoomTargetById(mockDb as any, ROOM_ID);
    await ComplaintRepository.findOpenComplaintByRoomReason(
      mockDb as any,
      TENANT_ID,
      ROOM_ID,
      COMPLAINT_REASON_CODE.FRAUD,
    );
    await ComplaintRepository.findOpenComplaintByUserReason(
      mockDb as any,
      TENANT_ID,
      LANDLORD_ID,
      COMPLAINT_REASON_CODE.FRAUD,
    );
    assert.deepEqual(capturedRoomFindFirst[0].status, { in: [...OPEN_COMPLAINT_STATUSES] });
    assert.deepEqual(capturedUserFindFirst[0].status, { in: [...OPEN_COMPLAINT_STATUSES] });

    const roomRelWheres: Record<string, any> = {};
    mockDb.contract.findFirst = async (args: any) => {
      roomRelWheres.contract = args.where;
      return null;
    };
    mockDb.viewingAppointment.findFirst = async (args: any) => {
      roomRelWheres.viewingAppointment = args.where;
      return null;
    };
    mockDb.rentalRequest.findFirst = async (args: any) => {
      roomRelWheres.rentalRequest = args.where;
      return null;
    };

    assert.equal(
      await ComplaintRepository.hasReporterRoomRelationship(mockDb as any, TENANT_ID, ROOM_ID),
      false,
    );
    assert.deepEqual(roomRelWheres.contract, {
      roomId: ROOM_ID,
      OR: [
        { tenantId: TENANT_ID },
        { contractResidents: { some: { userId: TENANT_ID } } },
      ],
    });
    assert.deepEqual(roomRelWheres.viewingAppointment, {
      roomId: ROOM_ID,
      tenantId: TENANT_ID,
    });
    assert.deepEqual(roomRelWheres.rentalRequest, {
      roomId: ROOM_ID,
      tenantId: TENANT_ID,
    });

    mockDb.viewingAppointment.findFirst = async () => ({ id: 'va-1' }) as any;
    assert.equal(
      await ComplaintRepository.hasReporterRoomRelationship(mockDb as any, TENANT_ID, ROOM_ID),
      true,
    );
    mockDb.viewingAppointment.findFirst = async () => null;
    mockDb.rentalRequest.findFirst = async () => ({ id: 'rr-1' }) as any;
    assert.equal(
      await ComplaintRepository.hasReporterRoomRelationship(mockDb as any, TENANT_ID, ROOM_ID),
      true,
    );
    mockDb.rentalRequest.findFirst = async () => null;
    mockDb.contract.findFirst = async () => ({ id: 'c-1' }) as any;
    assert.equal(
      await ComplaintRepository.hasReporterRoomRelationship(mockDb as any, TENANT_ID, ROOM_ID),
      true,
    );

    // hasPriorUserInteraction across all 6 interaction tables
    const interactionWheres: Record<string, any> = {};
    const tables = [
      'contract',
      'viewingAppointment',
      'rentalRequest',
      'conversation',
      'roommateConnection',
      'roommateGroupMember',
    ] as const;
    for (const table of tables) {
      mockDb[table].findFirst = async (args: any) => {
        interactionWheres[table] = args.where;
        return null;
      };
    }

    assert.equal(
      await ComplaintRepository.hasPriorUserInteraction(mockDb as any, TENANT_ID, LANDLORD_ID),
      false,
    );
    assert.deepEqual(interactionWheres.contract, {
      OR: [
        {
          AND: [
            { OR: [{ tenantId: TENANT_ID }, { contractResidents: { some: { userId: TENANT_ID } } }] },
            {
              OR: [
                { tenantId: LANDLORD_ID },
                { contractResidents: { some: { userId: LANDLORD_ID } } },
                { room: { property: { landlordId: LANDLORD_ID } } },
              ],
            },
          ],
        },
        {
          AND: [
            { OR: [{ tenantId: LANDLORD_ID }, { contractResidents: { some: { userId: LANDLORD_ID } } }] },
            {
              OR: [
                { tenantId: TENANT_ID },
                { contractResidents: { some: { userId: TENANT_ID } } },
                { room: { property: { landlordId: TENANT_ID } } },
              ],
            },
          ],
        },
      ],
    });
    assert.deepEqual(interactionWheres.viewingAppointment, {
      OR: [
        { tenantId: TENANT_ID, room: { property: { landlordId: LANDLORD_ID } } },
        { tenantId: LANDLORD_ID, room: { property: { landlordId: TENANT_ID } } },
      ],
    });
    assert.deepEqual(interactionWheres.rentalRequest, {
      OR: [
        { tenantId: TENANT_ID, room: { property: { landlordId: LANDLORD_ID } } },
        { tenantId: LANDLORD_ID, room: { property: { landlordId: TENANT_ID } } },
      ],
    });
    assert.deepEqual(interactionWheres.conversation, {
      AND: [
        { participants: { some: { userId: TENANT_ID } } },
        { participants: { some: { userId: LANDLORD_ID } } },
      ],
    });
    assert.deepEqual(interactionWheres.roommateConnection, {
      OR: [
        { senderProfile: { userId: TENANT_ID }, receiverProfile: { userId: LANDLORD_ID } },
        { senderProfile: { userId: LANDLORD_ID }, receiverProfile: { userId: TENANT_ID } },
      ],
    });
    assert.deepEqual(interactionWheres.roommateGroupMember, {
      profile: { userId: TENANT_ID },
      group: {
        members: {
          some: {
            profile: { userId: LANDLORD_ID },
          },
        },
      },
    });

    for (const table of tables) {
      mockDb[table].findFirst = async () => ({ id: `${table}-1` }) as any;
      assert.equal(
        await ComplaintRepository.hasPriorUserInteraction(mockDb as any, TENANT_ID, LANDLORD_ID),
        true,
        `expected interaction via ${table}`,
      );
      mockDb[table].findFirst = async () => null;
    }
  });

  test('resolveRoomBranch guards archived/inactive, hidden/adminLocked relationship, and duplicates', async () => {
    stubComplaintTx();
    stub(ComplaintRepository, 'findOpenComplaintByRoomReason', async () => null);
    stub(ComplaintRepository, 'hasReporterRoomRelationship', async () => false);

    // Archived -> 409 ROOM_UNAVAILABLE
    stub(ComplaintRepository, 'findRoomTargetById', async () =>
      makeRoomTarget({ isArchived: true }),
    );
    await assertApiError(
      () =>
        ComplaintService.createComplaint(
          {
            targetRoomId: ROOM_ID,
            reason: COMPLAINT_REASON_CODE.FRAUD,
            subject: 'Phòng đã lưu trữ',
            description: 'Phòng đã lưu trữ không được gửi khiếu nại mới.',
          },
          undefined,
          TENANT_USER,
        ),
      409,
      'ROOM_UNAVAILABLE',
    );

    // Property inactive -> 409 ROOM_UNAVAILABLE
    stub(ComplaintRepository, 'findRoomTargetById', async () =>
      makeRoomTarget({ property: { id: PROPERTY_ID, landlordId: LANDLORD_ID, status: 'INACTIVE' } }),
    );
    await assertApiError(
      () =>
        ComplaintService.createComplaint(
          {
            targetRoomId: ROOM_ID,
            reason: COMPLAINT_REASON_CODE.FRAUD,
            subject: 'Khu trọ ngừng hoạt động',
            description: 'Khu trọ không còn ACTIVE thì chặn khiếu nại mới.',
          },
          undefined,
          TENANT_USER,
        ),
      409,
      'ROOM_UNAVAILABLE',
    );

    // Hidden room without relationship -> 403 FORBIDDEN
    stub(ComplaintRepository, 'findRoomTargetById', async () =>
      makeRoomTarget({ visibilityStatus: 'HIDDEN' }),
    );
    await assertApiError(
      () =>
        ComplaintService.createComplaint(
          {
            targetRoomId: ROOM_ID,
            reason: COMPLAINT_REASON_CODE.PROPERTY_MISREPRESENTATION,
            subject: 'Phòng ẩn không liên quan',
            description: 'Người ngoài không được khiếu nại phòng đang ẩn.',
          },
          undefined,
          TENANT_USER,
        ),
      403,
      'FORBIDDEN',
    );

    // adminLocked room without relationship -> 403 FORBIDDEN
    stub(ComplaintRepository, 'findRoomTargetById', async () =>
      makeRoomTarget({ adminLocked: true }),
    );
    await assertApiError(
      () =>
        ComplaintService.createComplaint(
          {
            targetRoomId: ROOM_ID,
            reason: COMPLAINT_REASON_CODE.FRAUD,
            subject: 'Phòng khóa không liên quan',
            description: 'Người ngoài không được khiếu nại phòng bị khóa.',
          },
          undefined,
          TENANT_USER,
        ),
      403,
      'FORBIDDEN',
    );

    // Hidden & adminLocked WITH relationship -> allowed
    stub(ComplaintRepository, 'hasReporterRoomRelationship', async () => true);
    const createdHidden = await ComplaintService.createComplaint(
      {
        targetRoomId: ROOM_ID,
        reason: COMPLAINT_REASON_CODE.FRAUD,
        subject: 'Phòng ẩn từng thuê',
        description: 'Người từng có giao dịch vẫn khiếu nại được phòng bị khóa.',
      },
      undefined,
      TENANT_USER,
    );
    assert.equal(createdHidden.status, COMPLAINT_STATUS.SUBMITTED);

    // VISIBLE non-locked room WITHOUT relationship -> allowed
    stub(ComplaintRepository, 'hasReporterRoomRelationship', async () => false);
    stub(ComplaintRepository, 'findRoomTargetById', async () => makeRoomTarget());
    const createdVisible = await ComplaintService.createComplaint(
      {
        targetRoomId: ROOM_ID,
        reason: COMPLAINT_REASON_CODE.PROPERTY_MISREPRESENTATION,
        subject: 'Phòng công khai sai mô tả',
        description: 'Mọi người dùng ACTIVE được báo cáo phòng VISIBLE.',
      },
      undefined,
      TENANT_USER,
    );
    assert.equal(createdVisible.status, COMPLAINT_STATUS.SUBMITTED);

    // Duplicate open complaint with same reason -> 409 DUPLICATE_OPEN_COMPLAINT
    stub(ComplaintRepository, 'findOpenComplaintByRoomReason', async () => ({ id: COMPLAINT_ID }));
    await assertApiError(
      () =>
        ComplaintService.createComplaint(
          {
            targetRoomId: ROOM_ID,
            reason: COMPLAINT_REASON_CODE.PROPERTY_MISREPRESENTATION,
            subject: 'Trùng khiếu nại phòng',
            description: 'Cùng người dùng, phòng và lý do đang mở phải bị chặn.',
          },
          undefined,
          TENANT_USER,
        ),
      409,
      'DUPLICATE_OPEN_COMPLAINT',
    );
  });

  test('resolveUserBranch guards prior interaction and duplicate open complaints', async () => {
    stubComplaintTx();
    stub(ComplaintRepository, 'findUserTargetById', async () => ({
      id: LANDLORD_ID,
      role: 'LANDLORD',
      accountStatus: 'ACTIVE',
    }));
    stub(ComplaintRepository, 'findOpenComplaintByUserReason', async () => null);
    stub(ComplaintRepository, 'hasPriorUserInteraction', async () => false);

    await assertApiError(
      () =>
        ComplaintService.createComplaint(
          {
            targetUserId: LANDLORD_ID,
            reason: COMPLAINT_REASON_CODE.FRAUD,
            subject: 'Chưa từng tương tác',
            description: 'Không có lịch sử tương tác thì bị chặn 403.',
          },
          undefined,
          TENANT_USER,
        ),
      403,
      'NO_PRIOR_INTERACTION',
    );

    stub(ComplaintRepository, 'hasPriorUserInteraction', async () => true);
    stub(ComplaintRepository, 'findOpenComplaintByUserReason', async () => ({ id: COMPLAINT_ID }));
    await assertApiError(
      () =>
        ComplaintService.createComplaint(
          {
            targetUserId: LANDLORD_ID,
            reason: COMPLAINT_REASON_CODE.FRAUD,
            subject: 'Trùng khiếu nại người dùng',
            description: 'Đã tồn tại khiếu nại mở cùng lý do với người này.',
          },
          undefined,
          TENANT_USER,
        ),
      409,
      'DUPLICATE_OPEN_COMPLAINT',
    );

    stub(ComplaintRepository, 'findOpenComplaintByUserReason', async () => null);
    const created = await ComplaintService.createComplaint(
      {
        targetUserId: LANDLORD_ID,
        reason: COMPLAINT_REASON_CODE.FRAUD,
        subject: 'Khiếu nại người dùng hợp lệ',
        description: 'Đã từng tương tác và chưa có khiếu nại mở trùng lý do.',
      },
      undefined,
      TENANT_USER,
    );
    assert.equal(created.status, COMPLAINT_STATUS.SUBMITTED);
  });
});

describe('AI QA UX — get_my_contracts co-resident clarity', () => {
  test('selects userId on contractResidents and returns isPrimaryTenant, coResidentCount, coResidents while keeping residents', async () => {
    let capturedSelect: any = null;
    const mockDb = {
      contract: {
        findMany: async (args: any) => {
          capturedSelect = args.select;
          return [
            {
              id: CONTRACT_ID,
              roomId: ROOM_ID,
              tenantId: TENANT_ID,
              status: 'ACTIVE',
              startDate: new Date('2026-01-01'),
              endDate: new Date('2027-01-01'),
              pendingMoveout: false,
              rentSnapshot: 3500000,
              depositSnapshot: 3500000,
              electricityRate: 3500,
              waterRate: 15000,
              room: {
                id: ROOM_ID,
                roomCode: '101',
                property: { id: PROPERTY_ID, name: 'Nhà Trọ A', address: 'Thủ Đức' },
              },
              handoverRecord: null,
              contractResidents: [
                { userId: TENANT_ID, user: { fullName: 'Nguyễn Văn An' } },
                { userId: CO_RESIDENT_ID, user: { fullName: 'Trần Thị Bình' } },
              ],
            },
            {
              id: '44444444-4444-4444-8444-444444444402',
              roomId: ROOM_ID,
              tenantId: CO_RESIDENT_ID,
              status: 'ACTIVE',
              startDate: new Date('2026-01-01'),
              endDate: new Date('2027-01-01'),
              pendingMoveout: false,
              rentSnapshot: 3500000,
              depositSnapshot: 3500000,
              electricityRate: 3500,
              waterRate: 15000,
              room: {
                id: ROOM_ID,
                roomCode: '102',
                property: { id: PROPERTY_ID, name: 'Nhà Trọ B', address: 'Q9' },
              },
              handoverRecord: null,
              contractResidents: [
                { user: { fullName: 'Lê Minh Châu' } },
              ],
            },
          ];
        },
      },
      renewalRequest: { findMany: async () => [] },
      terminationNotice: { findMany: async () => [] },
      liquidation: { findMany: async () => [] },
    };

    const collector = new AssistantToolCollector();
    const executeTool = createTenantToolExecutor({
      user: TENANT_USER,
      collector,
      db: mockDb as any,
    });
    const result = await executeTool('get_my_contracts', {});
    assert.equal(capturedSelect?.tenantId, true);
    assert.equal(capturedSelect?.contractResidents?.select?.userId, true);

    const contracts = result.contracts as Array<{
      isPrimaryTenant: boolean;
      coResidentCount: number;
      coResidents: string[];
      residentCount: number;
      residents: string[];
    }>;
    assert.equal(contracts.length, 2);
    assert.equal(contracts[0].isPrimaryTenant, true);
    assert.equal(contracts[0].coResidentCount, 1);
    assert.deepEqual(contracts[0].coResidents, ['T*** T*** B***']);
    assert.equal(contracts[0].residentCount, 2);
    assert.deepEqual(contracts[0].residents, ['N*** V*** A***', 'T*** T*** B***']);

    // Legacy row without userId on contractResidents stays safe
    assert.equal(contracts[1].isPrimaryTenant, false);
    assert.equal(contracts[1].coResidentCount, 1);
    assert.deepEqual(contracts[1].coResidents, ['L*** M*** C***']);
    assert.equal(contracts[1].residentCount, 1);
    assert.deepEqual(contracts[1].residents, ['L*** M*** C***']);
  });
});
