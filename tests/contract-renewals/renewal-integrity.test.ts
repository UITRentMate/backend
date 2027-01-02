import { Prisma } from '@prisma/client';
import assert from 'node:assert/strict';
import { afterEach, describe, test } from 'node:test';

import { INVOICE_STATUS } from '../../src/common/constants/billing.constants';
import { RENEWAL_STATUS } from '../../src/common/constants/contract-lifecycle.constants';
import { prisma } from '../../src/infrastructure/database/prisma';
import { mapToRenewalRequest } from '../../src/modules/contract-renewals/contract-renewal.mapper';
import {
  findContractForRenewalTx,
  findRenewalHistory,
} from '../../src/modules/contract-renewals/contract-renewal.repository';
import {
  createContractRenewal,
  respondContractRenewal,
} from '../../src/modules/contract-renewals/contract-renewal.service';

const undo: Array<() => void> = [];
afterEach(() => {
  while (undo.length) undo.pop()!();
});

function stub(target: any, key: string, impl: (...args: any[]) => any) {
  const original = target[key];
  target[key] = impl;
  undo.push(() => {
    target[key] = original;
  });
}

function withFakeDateNow(iso: string) {
  const fixedMs = new Date(iso).getTime();
  const OriginalDate = globalThis.Date;
  class FixedDate extends OriginalDate {
    constructor(...args: any[]) {
      if (args.length === 0) {
        super(fixedMs);
      } else {
        // @ts-expect-error forwarding constructor args
        super(...args);
      }
    }
    static now() {
      return fixedMs;
    }
  }
  globalThis.Date = FixedDate as DateConstructor;
  undo.push(() => {
    globalThis.Date = OriginalDate;
  });
}

const landlordId = '550e8400-e29b-41d4-a716-446655440301';
const tenantId = '550e8400-e29b-41d4-a716-446655440302';
const resident1Id = '550e8400-e29b-41d4-a716-446655440311';
const resident2Id = '550e8400-e29b-41d4-a716-446655440312';
const roomId = '550e8400-e29b-41d4-a716-446655440303';
const contractId = '550e8400-e29b-41d4-a716-446655440304';
const newContractId = '550e8400-e29b-41d4-a716-446655440399';
const renewalId = '550e8400-e29b-41d4-a716-446655440305';

const OPEN_INVOICE_MSG =
  'Hợp đồng cũ còn hóa đơn chưa thanh toán, vui lòng thanh toán hết trước khi gia hạn';

function makeActiveContract(overrides: Record<string, unknown> = {}) {
  return {
    id: contractId,
    roomId,
    tenantId,
    rentalRequestId: null,
    status: 'ACTIVE',
    pendingMoveout: false,
    startDate: new Date('2025-07-01T00:00:00.000Z'),
    endDate: new Date('2026-06-30T00:00:00.000Z'),
    rentSnapshot: new Prisma.Decimal(3500000),
    depositSnapshot: new Prisma.Decimal(3500000),
    electricityRate: new Prisma.Decimal(3500),
    waterRate: new Prisma.Decimal(20000),
    room: {
      id: roomId,
      adminLocked: false,
      isArchived: false,
      property: {
        landlordId,
        status: 'ACTIVE',
        landlord: { accountStatus: 'ACTIVE' },
      },
    },
    tenant: { accountStatus: 'ACTIVE' },
    contractServiceFees: [],
    contractResidents: [],
    terminationNotices: [],
    invoices: [],
    renewalRequests: [],
    ...overrides,
  };
}

function makeRenewalRow(overrides: Record<string, unknown> = {}) {
  return {
    id: renewalId,
    contractId,
    requestedById: tenantId,
    respondedById: landlordId,
    proposedEndDate: new Date('2027-06-30T00:00:00.000Z'),
    proposedRent: new Prisma.Decimal(3800000),
    note: 'Gia hạn thêm 1 năm',
    responseNote: 'Đồng ý',
    status: RENEWAL_STATUS.ACCEPTED,
    acceptedAt: new Date('2026-06-15T03:00:00.000Z'),
    respondedAt: new Date('2026-06-15T03:00:00.000Z'),
    createdAt: new Date('2026-06-14T03:00:00.000Z'),
    ...overrides,
  };
}

describe('BE-176 Task 2: contract-renewals integrity', () => {
  test('findContractForRenewalTx blocks any open unpaid invoice without dueAt filter and selects room/resident fields', async () => {
    let capturedArgs: any;
    const mockTx = {
      contract: {
        findUnique: async (args: any) => {
          capturedArgs = args;
          return null;
        },
      },
    } as unknown as Parameters<typeof findContractForRenewalTx>[0];

    await findContractForRenewalTx(mockTx, contractId, new Date('2026-06-15T03:00:00.000Z'));

    assert.deepEqual(capturedArgs.include.invoices.where, {
      status: {
        in: [INVOICE_STATUS.ISSUED, INVOICE_STATUS.PARTIALLY_PAID, INVOICE_STATUS.OVERDUE],
      },
    });
    assert.equal(capturedArgs.include.invoices.where.OR, undefined);
    assert.equal(capturedArgs.include.invoices.where.dueAt, undefined);
    assert.equal(capturedArgs.include.room.select.adminLocked, true);
    assert.equal(capturedArgs.include.room.select.isArchived, true);
    assert.equal(capturedArgs.include.room.select.property.select.status, true);
    assert.deepEqual(capturedArgs.include.contractResidents.select, {
      userId: true,
      joinedAt: true,
    });
  });

  test('findRenewalHistory includes contract.renewedContracts id for newContractId mapping', async () => {
    let capturedArgs: any;
    stub(prisma.renewalRequest, 'findMany', async (args: any) => {
      capturedArgs = args;
      return [];
    });

    await findRenewalHistory(contractId);

    assert.deepEqual(capturedArgs.include, {
      contract: {
        select: {
          renewedContracts: {
            select: { id: true },
            take: 1,
          },
        },
      },
    });
  });

  test('non-overdue ISSUED/PARTIALLY_PAID invoice blocks renewal with 422 OVERDUE_INVOICE_BLOCKS_RENEWAL and updated message', async () => {
    withFakeDateNow('2026-06-15T03:00:00.000Z');
    stub(prisma.contract, 'findFirst', async () => ({ roomId }));
    stub(prisma, '$transaction', async (work: any) =>
      work({
        $queryRaw: async () => [],
        contract: {
          findFirst: async () => ({ roomId }),
          findUnique: async () =>
            makeActiveContract({
              invoices: [{ id: 'inv-issued-not-overdue' }],
            }),
        },
      }),
    );

    await assert.rejects(
      () =>
        createContractRenewal(
          { id: tenantId, role: 'TENANT' },
          {
            contractId,
            proposedEndDate: new Date('2027-06-30T00:00:00.000Z'),
            proposedRent: null,
            note: null,
          },
        ),
      (err: any) => {
        assert.equal(err.statusCode, 422);
        assert.equal(err.code, 'OVERDUE_INVOICE_BLOCKS_RENEWAL');
        assert.equal(err.message, OPEN_INVOICE_MSG);
        return true;
      },
    );
  });

  test('room.adminLocked, room.isArchived, and property.status !== ACTIVE block renewal with 409 ROOM_UNAVAILABLE_FOR_RENEWAL', async () => {
    withFakeDateNow('2026-06-15T03:00:00.000Z');
    stub(prisma.contract, 'findFirst', async () => ({ roomId }));

    const unavailableCases = [
      { label: 'adminLocked', roomOverrides: { adminLocked: true } },
      { label: 'isArchived', roomOverrides: { isArchived: true } },
      {
        label: 'property non-ACTIVE',
        roomOverrides: {
          property: {
            landlordId,
            status: 'LOCKED',
            landlord: { accountStatus: 'ACTIVE' },
          },
        },
      },
    ];

    for (const tc of unavailableCases) {
      stub(prisma, '$transaction', async (work: any) =>
        work({
          $queryRaw: async () => [],
          contract: {
            findFirst: async () => ({ roomId }),
            findUnique: async () =>
              makeActiveContract({
                room: {
                  ...makeActiveContract().room,
                  ...tc.roomOverrides,
                },
              }),
          },
        }),
      );

      await assert.rejects(
        () =>
          createContractRenewal(
            { id: tenantId, role: 'TENANT' },
            {
              contractId,
              proposedEndDate: new Date('2027-06-30T00:00:00.000Z'),
              proposedRent: null,
              note: null,
            },
          ),
        (err: any) => {
          assert.equal(err.statusCode, 409, `${tc.label}: expected 409`);
          assert.equal(err.code, 'ROOM_UNAVAILABLE_FOR_RENEWAL', `${tc.label}: expected code`);
          return true;
        },
      );
    }
  });

  test('accepting an early renewal sets C2.activatedAt === nextStartDate, preserves original resident joinedAt, and returns renewal.newContractId', async () => {
    withFakeDateNow('2026-06-15T03:00:00.000Z');
    const joinedAt1 = new Date('2025-07-01T02:00:00.000Z');
    const joinedAt2 = new Date('2025-09-10T08:30:00.000Z');
    const expectedNextStartDate = new Date('2026-07-01T00:00:00.000Z');

    let capturedCreateData: any;
    stub(prisma.contract, 'findFirst', async () => ({ roomId }));
    stub(prisma, '$transaction', async (work: any) =>
      work({
        $queryRaw: async () => [],
        contract: {
          findFirst: async () => ({ roomId }),
          findUnique: async () =>
            makeActiveContract({
              endDate: new Date('2026-06-30T00:00:00.000Z'),
              contractResidents: [
                { userId: resident1Id, joinedAt: joinedAt1 },
                { userId: resident2Id, joinedAt: joinedAt2 },
              ],
            }),
          update: async () => ({}),
          create: async ({ data }: any) => {
            capturedCreateData = data;
            return {
              ...makeActiveContract({
                id: newContractId,
                startDate: data.startDate,
                endDate: data.endDate,
                activatedAt: data.activatedAt,
              }),
              renewedFromId: contractId,
              depositCarried: data.depositCarried,
              rentalRequestId: null,
              holdExpiresAt: null,
              depositDeadlineAt: null,
              cancellationReason: null,
            };
          },
        },
        renewalRequest: {
          findUnique: async () => makeRenewalRow({ status: RENEWAL_STATUS.PENDING, acceptedAt: null, respondedAt: null }),
          update: async ({ data }: any) =>
            makeRenewalRow({
              status: data.status,
              acceptedAt: data.acceptedAt,
              respondedAt: data.respondedAt,
              respondedById: data.respondedById,
              responseNote: data.responseNote,
            }),
        },
        contractResident: { updateMany: async () => ({ count: 2 }) },
        auditLog: { create: async () => ({}) },
        notification: { createMany: async () => ({ count: 4 }) },
      }),
    );

    const result = await respondContractRenewal(
      { id: landlordId, role: 'LANDLORD' },
      {
        contractId,
        renewalId,
        decision: 'ACCEPTED',
        responseNote: 'Đồng ý gia hạn sớm',
      },
    );

    assert.equal(
      capturedCreateData.startDate.toISOString(),
      expectedNextStartDate.toISOString(),
    );
    assert.equal(
      capturedCreateData.activatedAt.toISOString(),
      expectedNextStartDate.toISOString(),
    );
    assert.deepEqual(capturedCreateData.contractResidents, {
      create: [
        { userId: resident1Id, joinedAt: joinedAt1 },
        { userId: resident2Id, joinedAt: joinedAt2 },
      ],
    });
    assert.equal(result.renewal.newContractId, newContractId);
    assert.equal(result.newContract?.id, newContractId);
  });

  test('mapToRenewalRequest exposes newContractId only for ACCEPTED rows', () => {
    const linkedContract = { renewedContracts: [{ id: newContractId }] };

    // ACCEPTED via relation
    assert.equal(
      mapToRenewalRequest({ ...makeRenewalRow({ status: RENEWAL_STATUS.ACCEPTED }), contract: linkedContract }).newContractId,
      newContractId,
    );
    // ACCEPTED via explicit arg
    assert.equal(
      mapToRenewalRequest(makeRenewalRow({ status: RENEWAL_STATUS.ACCEPTED }), newContractId).newContractId,
      newContractId,
    );
    // ACCEPTED with no link
    assert.equal(
      mapToRenewalRequest(makeRenewalRow({ status: RENEWAL_STATUS.ACCEPTED })).newContractId,
      null,
    );

    // Non-ACCEPTED rows always return null even when contract.renewedContracts is populated
    for (const status of [RENEWAL_STATUS.PENDING, RENEWAL_STATUS.REJECTED, RENEWAL_STATUS.CANCELLED]) {
      assert.equal(
        mapToRenewalRequest({ ...makeRenewalRow({ status }), contract: linkedContract }).newContractId,
        null,
        `expected null for status=${status}`,
      );
      assert.equal(
        mapToRenewalRequest({ ...makeRenewalRow({ status }), contract: linkedContract }, newContractId).newContractId,
        null,
        `expected null with explicit arg for status=${status}`,
      );
    }
  });
});
