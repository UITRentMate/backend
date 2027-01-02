import assert from 'node:assert/strict';
import { afterEach, describe, test } from 'node:test';
import {
  CONTRACT_STATUS,
  LIVE_CONTRACT_STATUSES,
} from '../../src/common/constants/phase3-status';
import { ApiError } from '../../src/common/errors/api-error';
import { prisma } from '../../src/infrastructure/database/prisma';
import { ResidenceReportRepository } from '../../src/modules/residence-reports/residence-report.repository';
import { ResidenceReportService } from '../../src/modules/residence-reports/residence-report.service';
import {
  RESIDENCE_REPORT_CONTRACT_STATUSES,
  type ResidenceContractStatus,
} from '../../src/modules/residence-reports/residence-report.types';
import { RoomManagementRepository } from '../../src/modules/rooms/room-management.repository';
import { RoomManagementService } from '../../src/modules/rooms/room-management.service';
import { ViewingAppointmentRepository } from '../../src/modules/viewing-appointments/viewing-appointment.repository';
import { ViewingAppointmentService } from '../../src/modules/viewing-appointments/viewing-appointment.service';

const undo: Array<() => void> = [];
afterEach(() => {
  while (undo.length > 0) {
    undo.pop()!();
  }
});

function stub(delegate: any, name: string, implementation: (...args: any[]) => any) {
  const original = delegate[name];
  delegate[name] = implementation;
  undo.push(() => {
    delegate[name] = original;
  });
}

const LANDLORD_ID = '550e8400-e29b-41d4-a716-446655440001';
const TENANT_ID = '550e8400-e29b-41d4-a716-446655440002';
const RESIDENT_A_ID = '550e8400-e29b-41d4-a716-446655440003';
const RESIDENT_B_ID = '550e8400-e29b-41d4-a716-446655440004';
const PROPERTY_ID = '550e8400-e29b-41d4-a716-446655440010';
const ROOM_ID = '550e8400-e29b-41d4-a716-446655440020';
const APPT_ID = '550e8400-e29b-41d4-a716-446655440030';
const SLOT_ID = '550e8400-e29b-41d4-a716-446655440040';

const futureIso = (hoursAhead = 48) => new Date(Date.now() + hoursAhead * 3600_000).toISOString();

function makeRoom(overrides: Record<string, unknown> = {}) {
  return {
    id: ROOM_ID,
    propertyId: PROPERTY_ID,
    roomCode: 'P.301',
    description: null,
    floor: 3,
    areaM2: 28,
    maxOccupants: 3,
    monthlyRent: 4500000,
    depositRequired: 4500000,
    electricityRate: 3800,
    waterRate: 25000,
    occupancyStatus: 'VACANT',
    visibilityStatus: 'HIDDEN',
    isArchived: false,
    adminLocked: false,
    createdAt: new Date('2026-10-30T10:00:00.000Z'),
    roomAmenities: [],
    serviceFees: [],
    images: [],
    property: {
      id: PROPERTY_ID,
      landlordId: LANDLORD_ID,
      name: 'Nhà trọ An Bình',
      address: '123 Đường A',
      status: 'ACTIVE',
      landlord: {
        id: LANDLORD_ID,
        accountStatus: 'ACTIVE',
      },
    },
    ...overrides,
  };
}

function makeUpdateInput(overrides: Record<string, unknown> = {}) {
  return {
    roomCode: 'P.301',
    areaM2: 28,
    maxOccupants: 3,
    monthlyRent: 4500000,
    depositRequired: 4500000,
    electricityRate: 3800,
    waterRate: 25000,
    ...overrides,
  };
}

function makeAppointment(overrides: Record<string, unknown> = {}) {
  const startAt = new Date(futureIso(48));
  const roomOverrides = (overrides.room ?? {}) as Record<string, unknown>;
  const propertyOverrides = (roomOverrides.property ?? {}) as Record<string, unknown>;
  const landlordOverrides = (propertyOverrides.landlord ?? {}) as Record<string, unknown>;

  return {
    id: APPT_ID,
    roomId: ROOM_ID,
    tenantId: TENANT_ID,
    source: 'INTERNAL',
    guestName: null,
    contactPhone: '0901234567',
    status: 'PENDING',
    note: null,
    rejectionReason: null,
    cancellationReason: null,
    createdAt: new Date(),
    timeOptions: [{ id: SLOT_ID, startAt, isSelected: false }],
    selectedSlot: null,
    ...overrides,
    room: {
      id: ROOM_ID,
      roomCode: 'P.301',
      adminLocked: false,
      isArchived: false,
      occupancyStatus: 'VACANT',
      ...roomOverrides,
      property: {
        id: PROPERTY_ID,
        name: 'Nhà trọ An Bình',
        address: '123 Đường A',
        status: 'ACTIVE',
        landlordId: LANDLORD_ID,
        ...propertyOverrides,
        landlord: {
          accountStatus: 'ACTIVE',
          ...landlordOverrides,
        },
      },
    },
  };
}

const EXPECTED_BLOCKING_CONTRACT_OR = [
  { status: { in: [...LIVE_CONTRACT_STATUSES] } },
  { status: CONTRACT_STATUS.EXPIRED, pendingMoveout: true },
];

describe('BE-179 Task 1 Edge Guards — H3 Rooms Operational Status', () => {
  test('checkActiveContractsOrRequests uses LIVE_CONTRACT_STATUSES + EXPIRED(pendingMoveout:true) and PENDING-only rental requests', async () => {
    let contractWhere: any;
    let requestWhere: any;

    stub(prisma.contract, 'count', async ({ where }: any) => {
      contractWhere = where;
      return 0;
    });
    stub(prisma.rentalRequest, 'count', async ({ where }: any) => {
      requestWhere = where;
      return 0;
    });

    const hasBlocker = await RoomManagementRepository.checkActiveContractsOrRequests(ROOM_ID);
    assert.equal(hasBlocker, false);
    assert.equal(contractWhere.roomId, ROOM_ID);
    assert.equal(contractWhere.status, undefined);
    assert.deepEqual(contractWhere.OR, EXPECTED_BLOCKING_CONTRACT_OR);
    assert.deepEqual(requestWhere, { roomId: ROOM_ID, status: 'PENDING' });
  });

  test('transitionToMaintenanceTransaction uses LIVE_CONTRACT_STATUSES + EXPIRED(pendingMoveout:true), PENDING-only requests, and guards archived/adminLocked', async () => {
    let contractWhere: any;
    let requestWhere: any;
    let updateManyWhere: any;

    const mockTx = {
      contract: {
        count: async ({ where }: any) => {
          contractWhere = where;
          return 0;
        },
      },
      rentalRequest: {
        count: async ({ where }: any) => {
          requestWhere = where;
          return 0;
        },
      },
      room: {
        updateMany: async ({ where }: any) => {
          updateManyWhere = where;
          return { count: 1 };
        },
        findUniqueOrThrow: async () => makeRoom({ occupancyStatus: 'MAINTENANCE', visibilityStatus: 'HIDDEN' }),
      },
    };
    stub(prisma, '$transaction', async (fn: any) => fn(mockTx));

    await RoomManagementRepository.transitionToMaintenanceTransaction(ROOM_ID);

    assert.equal(contractWhere.roomId, ROOM_ID);
    assert.equal(contractWhere.status, undefined);
    assert.deepEqual(contractWhere.OR, EXPECTED_BLOCKING_CONTRACT_OR);
    assert.deepEqual(requestWhere, { roomId: ROOM_ID, status: 'PENDING' });
    assert.deepEqual(updateManyWhere, {
      id: ROOM_ID,
      occupancyStatus: 'VACANT',
      isArchived: false,
      adminLocked: false,
    });
  });

  test('transitionToVacantTransaction guards isArchived: false and adminLocked: false atomically', async () => {
    let updateManyWhere: any;

    const mockTx = {
      room: {
        updateMany: async ({ where }: any) => {
          updateManyWhere = where;
          return { count: 1 };
        },
        findUniqueOrThrow: async () => makeRoom({ occupancyStatus: 'VACANT' }),
      },
    };
    stub(prisma, '$transaction', async (fn: any) => fn(mockTx));

    await RoomManagementRepository.transitionToVacantTransaction(ROOM_ID);

    assert.deepEqual(updateManyWhere, {
      id: ROOM_ID,
      occupancyStatus: 'MAINTENANCE',
      isArchived: false,
      adminLocked: false,
    });
  });

  test('transitionToMaintenanceTransaction maps count === 0 to ROOM_ARCHIVED, ROOM_ADMIN_LOCKED, or INVALID_STATUS_TRANSITION', async () => {
    const cases: Array<{
      name: string;
      room: { isArchived: boolean; adminLocked: boolean } | null;
      expectedCode: string;
    }> = [
      { name: 'archived room', room: { isArchived: true, adminLocked: false }, expectedCode: 'ROOM_ARCHIVED' },
      { name: 'adminLocked room', room: { isArchived: false, adminLocked: true }, expectedCode: 'ROOM_ADMIN_LOCKED' },
      { name: 'status changed', room: { isArchived: false, adminLocked: false }, expectedCode: 'INVALID_STATUS_TRANSITION' },
      { name: 'room missing', room: null, expectedCode: 'INVALID_STATUS_TRANSITION' },
    ];

    for (const tc of cases) {
      let findUniqueArgs: any;
      const mockTx = {
        contract: { count: async () => 0 },
        rentalRequest: { count: async () => 0 },
        room: {
          updateMany: async () => ({ count: 0 }),
          findUnique: async (args: any) => {
            findUniqueArgs = args;
            return tc.room;
          },
        },
      };
      stub(prisma, '$transaction', async (fn: any) => fn(mockTx));

      await assert.rejects(
        () => RoomManagementRepository.transitionToMaintenanceTransaction(ROOM_ID),
        (err: unknown) =>
          err instanceof ApiError && err.statusCode === 409 && err.code === tc.expectedCode,
        `Expected ${tc.name} to throw ${tc.expectedCode}`,
      );
      assert.deepEqual(findUniqueArgs, {
        where: { id: ROOM_ID },
        select: { isArchived: true, adminLocked: true },
      });
    }
  });

  test('transitionToVacantTransaction maps count === 0 to ROOM_ARCHIVED, ROOM_ADMIN_LOCKED, or INVALID_STATUS_TRANSITION', async () => {
    const cases: Array<{
      name: string;
      room: { isArchived: boolean; adminLocked: boolean } | null;
      expectedCode: string;
    }> = [
      { name: 'archived room', room: { isArchived: true, adminLocked: false }, expectedCode: 'ROOM_ARCHIVED' },
      { name: 'adminLocked room', room: { isArchived: false, adminLocked: true }, expectedCode: 'ROOM_ADMIN_LOCKED' },
      { name: 'status changed', room: { isArchived: false, adminLocked: false }, expectedCode: 'INVALID_STATUS_TRANSITION' },
      { name: 'room missing', room: null, expectedCode: 'INVALID_STATUS_TRANSITION' },
    ];

    for (const tc of cases) {
      let findUniqueArgs: any;
      const mockTx = {
        room: {
          updateMany: async () => ({ count: 0 }),
          findUnique: async (args: any) => {
            findUniqueArgs = args;
            return tc.room;
          },
        },
      };
      stub(prisma, '$transaction', async (fn: any) => fn(mockTx));

      await assert.rejects(
        () => RoomManagementRepository.transitionToVacantTransaction(ROOM_ID),
        (err: unknown) =>
          err instanceof ApiError && err.statusCode === 409 && err.code === tc.expectedCode,
        `Expected ${tc.name} to throw ${tc.expectedCode}`,
      );
      assert.deepEqual(findUniqueArgs, {
        where: { id: ROOM_ID },
        select: { isArchived: true, adminLocked: true },
      });
    }
  });

  test('updateOperationalStatus rejects isArchived room with 409 ROOM_ARCHIVED (including same-status request)', async () => {
    stub(RoomManagementRepository, 'findLandlordRoomById', async () =>
      makeRoom({ isArchived: true, occupancyStatus: 'VACANT' }),
    );

    for (const target of ['MAINTENANCE', 'VACANT'] as const) {
      await assert.rejects(
        () => RoomManagementService.updateOperationalStatus(LANDLORD_ID, ROOM_ID, { occupancyStatus: target }),
        (err: unknown) =>
          err instanceof ApiError && err.statusCode === 409 && err.code === 'ROOM_ARCHIVED',
      );
    }
  });

  test('updateOperationalStatus rejects adminLocked room with 409 ROOM_ADMIN_LOCKED for both directions', async () => {
    stub(RoomManagementRepository, 'findLandlordRoomById', async () =>
      makeRoom({ adminLocked: true, occupancyStatus: 'VACANT' }),
    );
    await assert.rejects(
      () => RoomManagementService.updateOperationalStatus(LANDLORD_ID, ROOM_ID, { occupancyStatus: 'MAINTENANCE' }),
      (err: unknown) =>
        err instanceof ApiError && err.statusCode === 409 && err.code === 'ROOM_ADMIN_LOCKED',
    );

    stub(RoomManagementRepository, 'findLandlordRoomById', async () =>
      makeRoom({ adminLocked: true, occupancyStatus: 'MAINTENANCE' }),
    );
    await assert.rejects(
      () => RoomManagementService.updateOperationalStatus(LANDLORD_ID, ROOM_ID, { occupancyStatus: 'VACANT' }),
      (err: unknown) =>
        err instanceof ApiError && err.statusCode === 409 && err.code === 'ROOM_ADMIN_LOCKED',
    );
  });
});

describe('BE-179 Task 1 Edge Guards — M9 Room Update', () => {
  test('countCurrentRoomOccupants filters ACTIVE, LIQUIDATING, EXPIRED+pendingMoveout:true and deduplicates tenant + co-residents', async () => {
    let capturedArgs: any;
    stub(prisma.contract, 'findMany', async (args: any) => {
      capturedArgs = args;
      return [
        {
          tenantId: TENANT_ID,
          contractResidents: [
            { userId: TENANT_ID }, // duplicate of tenantId
            { userId: RESIDENT_A_ID },
          ],
        },
        {
          tenantId: RESIDENT_B_ID,
          contractResidents: [
            { userId: RESIDENT_A_ID }, // duplicate across contracts
          ],
        },
      ];
    });

    const count = await RoomManagementRepository.countCurrentRoomOccupants(ROOM_ID);
    assert.equal(count, 3);
    assert.deepEqual(capturedArgs.where, {
      roomId: ROOM_ID,
      OR: [
        { status: { in: [CONTRACT_STATUS.ACTIVE, CONTRACT_STATUS.LIQUIDATING] } },
        { status: CONTRACT_STATUS.EXPIRED, pendingMoveout: true },
      ],
    });
    assert.deepEqual(capturedArgs.select, {
      tenantId: true,
      contractResidents: {
        where: { leftAt: null },
        select: { userId: true },
      },
    });
  });

  test('updateRoom rejects isArchived room with 409 ROOM_ARCHIVED', async () => {
    let updated = false;
    stub(RoomManagementRepository, 'findLandlordRoomById', async () =>
      makeRoom({ isArchived: true }),
    );
    stub(RoomManagementRepository, 'updateRoomTransaction', async () => {
      updated = true;
      return makeRoom();
    });

    await assert.rejects(
      () => RoomManagementService.updateRoom(LANDLORD_ID, ROOM_ID, makeUpdateInput()),
      (err: unknown) =>
        err instanceof ApiError && err.statusCode === 409 && err.code === 'ROOM_ARCHIVED',
    );
    assert.equal(updated, false);
  });

  test('updateRoom stays allowed when adminLocked is true (non-archived, valid capacity)', async () => {
    stub(RoomManagementRepository, 'findLandlordRoomById', async () =>
      makeRoom({ adminLocked: true, isArchived: false }),
    );
    stub(RoomManagementRepository, 'checkDuplicateRoomCode', async () => false);
    stub(RoomManagementRepository, 'countCurrentRoomOccupants', async () => 2);
    stub(RoomManagementRepository, 'updateRoomTransaction', async () =>
      makeRoom({ adminLocked: true, maxOccupants: 2 }),
    );

    const updated = await RoomManagementService.updateRoom(
      LANDLORD_ID,
      ROOM_ID,
      makeUpdateInput({ maxOccupants: 2 }),
    );
    assert.equal(updated.maxOccupants, 2);
  });

  test('updateRoom rejects maxOccupants below current occupant count with 409 MAX_OCCUPANTS_BELOW_CURRENT', async () => {
    let txCalled = false;
    stub(RoomManagementRepository, 'findLandlordRoomById', async () => makeRoom());
    stub(RoomManagementRepository, 'checkDuplicateRoomCode', async () => false);
    stub(RoomManagementRepository, 'countCurrentRoomOccupants', async () => 3);
    stub(RoomManagementRepository, 'updateRoomTransaction', async () => {
      txCalled = true;
      return makeRoom();
    });

    await assert.rejects(
      () =>
        RoomManagementService.updateRoom(
          LANDLORD_ID,
          ROOM_ID,
          makeUpdateInput({ maxOccupants: 2 }),
        ),
      (err: unknown) =>
        err instanceof ApiError &&
        err.statusCode === 409 &&
        err.code === 'MAX_OCCUPANTS_BELOW_CURRENT',
    );
    assert.equal(txCalled, false);
  });

  test('countCurrentRoomOccupants accepts and queries through passed transaction client', async () => {
    let txQueried = false;
    stub(prisma.contract, 'findMany', async () => {
      throw new Error('Must not query global prisma client when tx is provided');
    });

    const mockTx: any = {
      contract: {
        findMany: async () => {
          txQueried = true;
          return [{ tenantId: TENANT_ID, contractResidents: [{ userId: RESIDENT_A_ID }] }];
        },
      },
    };

    const count = await RoomManagementRepository.countCurrentRoomOccupants(ROOM_ID, mockTx);
    assert.equal(txQueried, true);
    assert.equal(count, 2);
  });

  test('updateRoomTransaction re-checks isArchived inside Serializable tx before mutating relations or room', async () => {
    let mutated = false;
    const mockTx: any = {
      room: {
        findUnique: async ({ select }: any) => {
          assert.equal(select.isArchived, true);
          return { propertyId: PROPERTY_ID, isArchived: true };
        },
        update: async () => {
          mutated = true;
          return makeRoom();
        },
      },
      roomAmenity: { deleteMany: async () => { mutated = true; return { count: 0 }; } },
      roomServiceFee: { deleteMany: async () => { mutated = true; return { count: 0 }; } },
    };
    stub(prisma, '$transaction', async (fn: any) => fn(mockTx));

    await assert.rejects(
      () => RoomManagementRepository.updateRoomTransaction(ROOM_ID, makeUpdateInput()),
      (err: unknown) =>
        err instanceof ApiError && err.statusCode === 409 && err.code === 'ROOM_ARCHIVED',
    );
    assert.equal(mutated, false);
  });

  test('updateRoomTransaction re-checks occupant count inside Serializable tx before mutating relations or room', async () => {
    let mutated = false;
    let txContractQueried = false;
    const mockTx: any = {
      room: {
        findUnique: async () => ({ propertyId: PROPERTY_ID, isArchived: false }),
        count: async () => 0,
        update: async () => {
          mutated = true;
          return makeRoom();
        },
      },
      contract: {
        findMany: async () => {
          txContractQueried = true;
          return [
            {
              tenantId: TENANT_ID,
              contractResidents: [{ userId: RESIDENT_A_ID }, { userId: RESIDENT_B_ID }],
            },
          ];
        },
      },
      roomAmenity: { deleteMany: async () => { mutated = true; return { count: 0 }; } },
      roomServiceFee: { deleteMany: async () => { mutated = true; return { count: 0 }; } },
    };
    stub(prisma, '$transaction', async (fn: any) => fn(mockTx));

    await assert.rejects(
      () =>
        RoomManagementRepository.updateRoomTransaction(
          ROOM_ID,
          makeUpdateInput({ maxOccupants: 2 }),
        ),
      (err: unknown) =>
        err instanceof ApiError &&
        err.statusCode === 409 &&
        err.code === 'MAX_OCCUPANTS_BELOW_CURRENT',
    );
    assert.equal(txContractQueried, true);
    assert.equal(mutated, false);
  });
});

describe('BE-179 Task 1 Edge Guards — H7 CT01 Residence Reports pendingMoveout', () => {
  test('findActiveContractsWithResidents includes EXPIRED only when pendingMoveout is true and excludes bare EXPIRED', async () => {
    let capturedWhere: any;
    stub(prisma.contract, 'findMany', async ({ where }: any) => {
      capturedWhere = where;
      return [];
    });

    await ResidenceReportRepository.findActiveContractsWithResidents(PROPERTY_ID, [ROOM_ID]);

    assert.equal(capturedWhere.status, undefined);
    assert.deepEqual(capturedWhere.OR, [
      { status: { in: [...RESIDENCE_REPORT_CONTRACT_STATUSES] } },
      { status: CONTRACT_STATUS.EXPIRED, pendingMoveout: true },
    ]);
    assert.deepEqual(capturedWhere.room, { propertyId: PROPERTY_ID, id: { in: [ROOM_ID] } });
  });

  test('getResidenceReport includes EXPIRED+pendingMoveout:true residents and preserves RESIDENCE_REPORT_VIEWED audit log', async () => {
    let auditPayload: any = null;
    stub(ResidenceReportRepository, 'findOwnedProperty', async () => ({
      id: PROPERTY_ID,
      name: 'Nhà trọ An Bình',
      address: '123 Đường A',
    }));
    stub(ResidenceReportRepository, 'findActiveContractsWithResidents', async () => [
      {
        id: 'c-expired-pending',
        status: CONTRACT_STATUS.EXPIRED,
        startDate: new Date('2026-01-01T00:00:00.000Z'),
        activatedAt: new Date('2026-01-01T02:00:00.000Z'),
        room: { id: ROOM_ID, roomCode: 'P.301' },
        tenant: {
          id: TENANT_ID,
          fullName: 'Người thuê chờ rời đi',
          phone: '0901234567',
          dateOfBirth: new Date('2000-01-01T00:00:00.000Z'),
          address: '123 Lê Lợi',
          idCardNumber: '079200001234',
          idCardIssuedDate: new Date('2021-01-01T00:00:00.000Z'),
          idCardIssuedPlace: 'Cục CS QLHC',
        },
        contractResidents: [
          {
            userId: RESIDENT_A_ID,
            joinedAt: new Date('2026-01-02T02:00:00.000Z'),
            user: {
              id: RESIDENT_A_ID,
              fullName: 'Bạn ở cùng chờ rời đi',
              phone: '0907654321',
              dateOfBirth: new Date('2001-02-02T00:00:00.000Z'),
              address: '456 Nguyễn Huệ',
              idCardNumber: null,
              idCardIssuedDate: null,
              idCardIssuedPlace: null,
            },
          },
        ],
      },
    ]);
    stub(ResidenceReportRepository, 'recordViewAuditLog', async (params: any) => {
      auditPayload = params;
    });

    const report = await ResidenceReportService.getResidenceReport(
      PROPERTY_ID,
      { onlyMissingData: false },
      { id: LANDLORD_ID, role: 'LANDLORD', accountStatus: 'ACTIVE', fullName: 'Chủ trọ' },
    );

    const expiredStatus: ResidenceContractStatus = CONTRACT_STATUS.EXPIRED;
    assert.equal(report.residents.length, 2);
    assert.equal(report.residents[0].contractStatus, expiredStatus);
    assert.deepEqual([...RESIDENCE_REPORT_CONTRACT_STATUSES], [
      CONTRACT_STATUS.ACTIVE,
      CONTRACT_STATUS.LIQUIDATING,
    ]);
    assert.equal(auditPayload?.rowCount, 2);
    assert.equal(auditPayload?.missingCount, 1);
  });
});

describe('BE-179 Task 1 Edge Guards — H8 Viewing Appointments Eligibility', () => {
  test('validateRoomPublicEligibility requires adminLocked: false alongside existing public predicates', async () => {
    let capturedWhere: any;
    stub(prisma.room, 'findFirst', async ({ where }: any) => {
      capturedWhere = where;
      return null;
    });

    await ViewingAppointmentRepository.validateRoomPublicEligibility(ROOM_ID);
    assert.deepEqual(capturedWhere, {
      id: ROOM_ID,
      occupancyStatus: 'VACANT',
      visibilityStatus: 'VISIBLE',
      isArchived: false,
      adminLocked: false,
      property: {
        status: 'ACTIVE',
        landlord: { accountStatus: 'ACTIVE' },
      },
    });
  });

  test('findRoomOwnedByLandlord filters by roomId+landlordId and selects adminLocked, isArchived, occupancyStatus, property.status', async () => {
    let capturedArgs: any;
    stub(prisma.room, 'findFirst', async (args: any) => {
      capturedArgs = args;
      return null;
    });

    await ViewingAppointmentRepository.findRoomOwnedByLandlord(ROOM_ID, LANDLORD_ID);
    assert.deepEqual(capturedArgs.where, {
      id: ROOM_ID,
      property: { landlordId: LANDLORD_ID },
    });
    assert.equal(capturedArgs.select.adminLocked, true);
    assert.equal(capturedArgs.select.isArchived, true);
    assert.equal(capturedArgs.select.occupancyStatus, true);
    assert.equal(capturedArgs.select.property.select.status, true);
    assert.equal(capturedArgs.select.property.select.landlordId, true);
  });

  test('findAppointmentById selects room eligibility fields and landlord accountStatus', async () => {
    let capturedArgs: any;
    stub(prisma.viewingAppointment, 'findUnique', async (args: any) => {
      capturedArgs = args;
      return null;
    });

    await ViewingAppointmentRepository.findAppointmentById(APPT_ID);
    assert.equal(capturedArgs.include.room.select.adminLocked, true);
    assert.equal(capturedArgs.include.room.select.isArchived, true);
    assert.equal(capturedArgs.include.room.select.occupancyStatus, true);
    assert.equal(capturedArgs.include.room.select.property.select.status, true);
    assert.equal(capturedArgs.include.room.select.property.select.landlord.select.accountStatus, true);
  });

  test('createAppointment rejects adminLocked public room with 404 ROOM_NOT_FOUND', async () => {
    stub(prisma.user, 'findUnique', async () => ({ id: TENANT_ID, phone: '0901234567' }));
    stub(ViewingAppointmentRepository, 'validateRoomPublicEligibility', async () => null);

    await assert.rejects(
      () =>
        ViewingAppointmentService.createAppointment(TENANT_ID, {
          roomId: ROOM_ID,
          proposedSlots: [futureIso(24)],
        }),
      (err: unknown) =>
        err instanceof ApiError && err.statusCode === 404 && err.code === 'ROOM_NOT_FOUND',
    );
  });

  test('createExternalAppointment rejects adminLocked, isArchived, inactive property, and RENTED/HELD/MAINTENANCE rooms with 409 ROOM_UNAVAILABLE_FOR_VIEWING', async () => {
    stub(prisma, '$transaction', async (fn: any) => fn({}));

    const blockedRooms = [
      { adminLocked: true, isArchived: false, occupancyStatus: 'VACANT', property: { id: PROPERTY_ID, name: 'A', status: 'ACTIVE', landlordId: LANDLORD_ID } },
      { adminLocked: false, isArchived: true, occupancyStatus: 'VACANT', property: { id: PROPERTY_ID, name: 'A', status: 'ACTIVE', landlordId: LANDLORD_ID } },
      { adminLocked: false, isArchived: false, occupancyStatus: 'VACANT', property: { id: PROPERTY_ID, name: 'A', status: 'INACTIVE', landlordId: LANDLORD_ID } },
      { adminLocked: false, isArchived: false, occupancyStatus: 'RENTED', property: { id: PROPERTY_ID, name: 'A', status: 'ACTIVE', landlordId: LANDLORD_ID } },
      { adminLocked: false, isArchived: false, occupancyStatus: 'HELD', property: { id: PROPERTY_ID, name: 'A', status: 'ACTIVE', landlordId: LANDLORD_ID } },
      { adminLocked: false, isArchived: false, occupancyStatus: 'MAINTENANCE', property: { id: PROPERTY_ID, name: 'A', status: 'ACTIVE', landlordId: LANDLORD_ID } },
    ];

    for (const room of blockedRooms) {
      stub(ViewingAppointmentRepository, 'findRoomOwnedByLandlord', async () => ({
        id: ROOM_ID,
        roomCode: 'P.301',
        ...room,
      }));
      await assert.rejects(
        () =>
          ViewingAppointmentService.createExternalAppointment(LANDLORD_ID, {
            roomId: ROOM_ID,
            guestName: 'Khách vãng lai',
            contactPhone: '0912345678',
            slotStartAt: futureIso(48),
          }),
        (err: unknown) =>
          err instanceof ApiError &&
          err.statusCode === 409 &&
          err.code === 'ROOM_UNAVAILABLE_FOR_VIEWING',
      );
    }
  });

  test('createExternalAppointment allows HIDDEN + VACANT room when unlocked, unarchived, and property is ACTIVE', async () => {
    const slotStart = futureIso(48);
    stub(prisma, '$transaction', async (fn: any) => fn({}));
    stub(ViewingAppointmentRepository, 'findRoomOwnedByLandlord', async () => ({
      id: ROOM_ID,
      roomCode: 'P.301',
      adminLocked: false,
      isArchived: false,
      occupancyStatus: 'VACANT',
      visibilityStatus: 'HIDDEN',
      property: { id: PROPERTY_ID, name: 'A', status: 'ACTIVE', landlordId: LANDLORD_ID },
    }));
    stub(ViewingAppointmentRepository, 'findConflictingConfirmedAppointment', async () => null);
    stub(ViewingAppointmentRepository, 'createExternalAppointmentWithSlot', async () => ({
      id: APPT_ID,
      status: 'CONFIRMED',
      source: 'EXTERNAL',
      guestName: 'Khách vãng lai',
      contactPhone: '0912345678',
      selectedSlot: { id: SLOT_ID, startAt: new Date(slotStart) },
    }));

    const created = await ViewingAppointmentService.createExternalAppointment(LANDLORD_ID, {
      roomId: ROOM_ID,
      guestName: 'Khách vãng lai',
      contactPhone: '0912345678',
      slotStartAt: slotStart,
    });
    assert.equal(created.status, 'CONFIRMED');
    assert.equal(created.source, 'EXTERNAL');
  });

  test('confirmAppointment rejects with 409 ROOM_UNAVAILABLE_FOR_VIEWING when room becomes unavailable or landlord account locked', async () => {
    stub(prisma, '$transaction', async (fn: any) => fn({}));

    const unavailableCases = [
      { room: { adminLocked: true } },
      { room: { occupancyStatus: 'RENTED' } },
      { room: { isArchived: true } },
      { room: { property: { status: 'INACTIVE' } } },
      { room: { property: { landlord: { accountStatus: 'LOCKED' } } } },
    ];

    for (const override of unavailableCases) {
      stub(ViewingAppointmentRepository, 'findAppointmentById', async (_id: string, tx?: any) =>
        tx ? makeAppointment(override) : makeAppointment(),
      );
      await assert.rejects(
        () =>
          ViewingAppointmentService.confirmAppointment(LANDLORD_ID, APPT_ID, {
            selectedSlotId: SLOT_ID,
          }),
        (err: unknown) =>
          err instanceof ApiError &&
          err.statusCode === 409 &&
          err.code === 'ROOM_UNAVAILABLE_FOR_VIEWING',
      );
    }
  });

  test('confirmAppointment skips landlord accountStatus check for external appointment (tenantId: null)', async () => {
    const startAt = new Date(futureIso(48));
    stub(prisma, '$transaction', async (fn: any) => fn({}));
    stub(ViewingAppointmentRepository, 'findAppointmentById', async () =>
      makeAppointment({
        tenantId: null,
        source: 'EXTERNAL',
        status: 'PENDING',
        timeOptions: [{ id: SLOT_ID, startAt, isSelected: false }],
        room: { property: { landlord: { accountStatus: 'LOCKED' } } },
      }),
    );
    stub(ViewingAppointmentRepository, 'findConflictingConfirmedAppointment', async () => null);
    stub(ViewingAppointmentRepository, 'confirmAppointmentSelection', async () => ({
      id: APPT_ID,
      status: 'CONFIRMED',
      selectedSlot: { id: SLOT_ID, startAt },
    }));

    const confirmed = await ViewingAppointmentService.confirmAppointment(LANDLORD_ID, APPT_ID, {
      selectedSlotId: SLOT_ID,
    });
    assert.equal(confirmed.status, 'CONFIRMED');
    assert.equal(confirmed.selectedSlot.id, SLOT_ID);
  });

  test('rescheduleAppointment rejects with 409 ROOM_UNAVAILABLE_FOR_VIEWING when room becomes unavailable or internal landlord locked, but skips landlord account check for external appointment', async () => {
    const slotStart = futureIso(72);
    stub(prisma, '$transaction', async (fn: any) => fn({}));

    const unavailableCases = [
      { room: { adminLocked: true } },
      { room: { occupancyStatus: 'RENTED' } },
      { room: { isArchived: true } },
      { room: { property: { status: 'INACTIVE' } } },
      { room: { property: { landlord: { accountStatus: 'LOCKED' } } } },
    ];

    for (const override of unavailableCases) {
      stub(ViewingAppointmentRepository, 'findAppointmentById', async () =>
        makeAppointment({ status: 'CONFIRMED', ...override }),
      );
      await assert.rejects(
        () =>
          ViewingAppointmentService.rescheduleAppointment(LANDLORD_ID, APPT_ID, {
            slotStartAt: slotStart,
          }),
        (err: unknown) =>
          err instanceof ApiError &&
          err.statusCode === 409 &&
          err.code === 'ROOM_UNAVAILABLE_FOR_VIEWING',
      );
    }

    // External appointment (tenantId: null) bypasses landlord accountStatus check
    stub(ViewingAppointmentRepository, 'findAppointmentById', async () =>
      makeAppointment({
        tenantId: null,
        source: 'EXTERNAL',
        status: 'CONFIRMED',
        room: { property: { landlord: { accountStatus: 'LOCKED' } } },
      }),
    );
    stub(ViewingAppointmentRepository, 'findConflictingConfirmedAppointment', async () => null);
    stub(ViewingAppointmentRepository, 'rescheduleAppointmentSlot', async () => ({
      id: APPT_ID,
      status: 'CONFIRMED',
      note: null,
      selectedSlot: { id: SLOT_ID, startAt: new Date(slotStart) },
    }));

    const rescheduled = await ViewingAppointmentService.rescheduleAppointment(LANDLORD_ID, APPT_ID, {
      slotStartAt: slotStart,
    });
    assert.equal(rescheduled.status, 'CONFIRMED');
  });
});
