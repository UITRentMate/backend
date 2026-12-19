import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import {
  AUDIT_ENTITY_TYPE,
  COMPLAINT_STATUS,
  OPEN_COMPLAINT_STATUSES,
} from '../../src/common/constants/admin-complaint.constants';
import {
  CONTRACT_STATUS,
  LANDLORD_APPLICATION_STATUS,
} from '../../src/common/constants/phase3-status';
import { INVOICE_STATUS } from '../../src/common/constants/billing.constants';
import { createAssistantRepository } from '../../src/modules/ai/assistant.repository';
import { PUBLIC_ROOM_VISIBILITY_WHERE } from '../../src/modules/rooms/room.repository';

const FORBIDDEN_PII_FIELDS = new Set([
  'passwordHash',
  'password_hash',
  'idCardNumber',
  'idCardIssuedDate',
  'idCardIssuedPlace',
  'cccdFrontUrl',
  'cccdBackUrl',
  'ownershipProofUrl',
  'phone',
  'contactPhone',
  'email',
  'dateOfBirth',
  'proofUrl',
  'inspectionUrl',
  'refundProofUrl',
  'disputeEvidenceUrl',
  'evidenceUrl',
  'extraEvidenceUrl',
]);

function assertSelectContainsNoPii(selectObj: unknown, path = 'select'): void {
  if (!selectObj || typeof selectObj !== 'object') {
    return;
  }
  for (const [key, val] of Object.entries(selectObj as Record<string, unknown>)) {
    assert.equal(
      FORBIDDEN_PII_FIELDS.has(key),
      false,
      `Phát hiện trường PII bị cấm "${key}" tại ${path}`,
    );
    if (key === 'user' && val && typeof val === 'object' && 'select' in val) {
      const userSelect = (val as { select: Record<string, unknown> }).select;
      assert.equal('address' in userSelect, false, `Không được select User.address tại ${path}.user`);
    }
    if (val && typeof val === 'object') {
      assertSelectContainsNoPii(val, `${path}.${key}`);
    }
  }
}

function createMockPrisma(overrides: Record<string, Record<string, (...args: any[]) => any>> = {}) {
  const calls: Array<{ model: string; method: string; args: any }> = [];

  const recordCall = (model: string, method: string, args: any, fallback: any) => {
    calls.push({ model, method, args });
    if (args?.select) {
      assertSelectContainsNoPii(args.select, `${model}.${method}.select`);
    }
    const impl = overrides[model]?.[method];
    return impl ? impl(args) : fallback;
  };

  const makeModel = (model: string, defaultFindMany: any[] = []) => ({
    findMany: async (args: any) => recordCall(model, 'findMany', args, defaultFindMany),
    count: async (args: any) => recordCall(model, 'count', args, 0),
  });

  const db = {
    contract: makeModel('contract'),
    invoice: makeModel('invoice'),
    invoicePaymentProof: makeModel('invoicePaymentProof'),
    renewalRequest: makeModel('renewalRequest'),
    terminationNotice: makeModel('terminationNotice'),
    liquidation: makeModel('liquidation'),
    repairTicket: makeModel('repairTicket'),
    complaint: makeModel('complaint'),
    viewingAppointment: makeModel('viewingAppointment'),
    rentalRequest: makeModel('rentalRequest'),
    property: makeModel('property'),
    room: makeModel('room'),
    landlordApplication: makeModel('landlordApplication'),
    auditLog: makeModel('auditLog'),
    user: makeModel('user'),
  };

  return { db, calls };
}

describe('assistant.repository.ts — Scope Isolation, Explicit Select & Schema Alignment', () => {
  test('TENANT Contract dùng OR (tenantId | contractResidents leftAt: null) và sort activatedAt/startDate (không dùng createdAt)', async () => {
    const { db, calls } = createMockPrisma({
      contract: {
        findMany: () => [
          {
            id: 'contract-1',
            roomId: 'room-active-1',
            tenantId: 'tenant-1',
            startDate: new Date('2026-01-01'),
            endDate: new Date('2026-12-31'),
            status: CONTRACT_STATUS.ACTIVE,
            pendingMoveout: false,
            rentSnapshot: 3500000,
            depositSnapshot: 3500000,
            electricityRate: 3500,
            waterRate: 15000,
            depositCarried: 0,
            holdExpiresAt: null,
            depositDeadlineAt: null,
            activatedAt: new Date('2026-01-01'),
            room: {
              id: 'room-active-1',
              roomCode: 'P101',
              property: { id: 'prop-1', name: 'Nhà trọ Xanh', address: '123 Thủ Đức' },
            },
            contractResidents: [],
          },
        ],
      },
    });

    const repo = createAssistantRepository(db as any);
    const records = await repo.fetchTenantContext('tenant-1', 'CONTRACT_LIFECYCLE', {
      CONTRACT_LIFECYCLE: 10,
    });

    assert.ok(records.some((r) => r.type === 'CONTRACT' && r.id === 'contract-1'));

    const contractCall = calls.find((c) => c.model === 'contract' && c.method === 'findMany');
    assert.ok(contractCall);
    assert.deepEqual(contractCall.args.where, {
      OR: [
        { tenantId: 'tenant-1' },
        { contractResidents: { some: { userId: 'tenant-1', leftAt: null } } },
      ],
    });
    assert.deepEqual(contractCall.args.orderBy, [
      { activatedAt: { sort: 'desc', nulls: 'last' } },
      { startDate: 'desc' },
    ]);
    assert.equal(JSON.stringify(contractCall.args.orderBy).includes('createdAt'), false);
  });

  test('TENANT RepairTicket chỉ lấy createdById hoặc roomId / common-area (roomId: null) của hợp đồng ACTIVE | LIQUIDATING (chặn TERMINATED/EXPIRED)', async () => {
    const { db, calls } = createMockPrisma({
      contract: {
        findMany: () => [
          {
            id: 'c-active',
            roomId: 'room-active',
            tenantId: 'resident-1',
            startDate: new Date('2026-01-01'),
            endDate: new Date('2026-12-31'),
            status: CONTRACT_STATUS.ACTIVE,
            pendingMoveout: false,
            rentSnapshot: 3000000,
            depositSnapshot: 3000000,
            electricityRate: 3500,
            waterRate: 15000,
            depositCarried: 0,
            holdExpiresAt: null,
            depositDeadlineAt: null,
            activatedAt: new Date('2026-01-01'),
            room: {
              id: 'room-active',
              roomCode: 'P101',
              property: { id: 'prop-active', name: 'Trọ A', address: '1 Võ Văn Ngân' },
            },
            contractResidents: [{ userId: 'resident-1', joinedAt: new Date(), user: { id: 'resident-1', fullName: 'Resident' } }],
          },
          {
            id: 'c-liq',
            roomId: 'room-liq',
            tenantId: 'other-tenant',
            startDate: new Date('2025-12-01'),
            endDate: new Date('2026-11-30'),
            status: CONTRACT_STATUS.LIQUIDATING,
            pendingMoveout: true,
            rentSnapshot: 3000000,
            depositSnapshot: 3000000,
            electricityRate: 3500,
            waterRate: 15000,
            depositCarried: 0,
            holdExpiresAt: null,
            depositDeadlineAt: null,
            activatedAt: new Date('2025-12-01'),
            room: {
              id: 'room-liq',
              roomCode: 'P102',
              property: { id: 'prop-liq', name: 'Trọ B', address: '2 Võ Văn Ngân' },
            },
            contractResidents: [],
          },
          {
            id: 'c-term',
            roomId: 'room-terminated',
            tenantId: 'resident-1',
            startDate: new Date('2024-01-01'),
            endDate: new Date('2024-12-31'),
            status: CONTRACT_STATUS.TERMINATED,
            pendingMoveout: false,
            rentSnapshot: 2500000,
            depositSnapshot: 2500000,
            electricityRate: 3500,
            waterRate: 15000,
            depositCarried: 0,
            holdExpiresAt: null,
            depositDeadlineAt: null,
            activatedAt: new Date('2024-01-01'),
            room: {
              id: 'room-terminated',
              roomCode: 'P999',
              property: { id: 'prop-terminated', name: 'Trọ Cũ', address: '3 Võ Văn Ngân' },
            },
            contractResidents: [],
          },
          {
            id: 'c-exp',
            roomId: 'room-expired',
            tenantId: 'resident-1',
            startDate: new Date('2023-01-01'),
            endDate: new Date('2023-12-31'),
            status: CONTRACT_STATUS.EXPIRED,
            pendingMoveout: false,
            rentSnapshot: 2500000,
            depositSnapshot: 2500000,
            electricityRate: 3500,
            waterRate: 15000,
            depositCarried: 0,
            holdExpiresAt: null,
            depositDeadlineAt: null,
            activatedAt: new Date('2023-01-01'),
            room: {
              id: 'room-expired',
              roomCode: 'P888',
              property: { id: 'prop-expired', name: 'Trọ Hết Hạn', address: '4 Võ Văn Ngân' },
            },
            contractResidents: [],
          },
        ],
      },
    });

    const repo = createAssistantRepository(db as any);
    await repo.fetchTenantContext('resident-1', 'REPAIR_COMPLAINT', { REPAIR_COMPLAINT: 10 });

    const repairCall = calls.find((c) => c.model === 'repairTicket' && c.method === 'findMany');
    assert.ok(repairCall);
    assert.deepEqual(repairCall.args.where, {
      OR: [
        { createdById: 'resident-1' },
        { roomId: { in: ['room-active', 'room-liq'] } },
        { roomId: null, propertyId: { in: ['prop-active', 'prop-liq'] } },
      ],
    });
    assert.equal(calls.some((c) => c.model === 'auditLog'), false);
    assert.equal(calls.some((c) => c.model === 'room'), false);
  });

  test('TENANT chỉ query Room với PUBLIC_ROOM_VISIBILITY_WHERE khi intent hoặc secondaryIntents có ROOM_SEARCH', async () => {
    const { db, calls } = createMockPrisma();
    const repo = createAssistantRepository(db as any);

    await repo.fetchTenantContext('tenant-1', 'ROOM_SEARCH', { ROOM_SEARCH: 8 });
    const roomCall = calls.find((c) => c.model === 'room' && c.method === 'findMany');
    assert.ok(roomCall);
    assert.deepEqual(roomCall.args.where, PUBLIC_ROOM_VISIBILITY_WHERE);

    const { db: db2, calls: calls2 } = createMockPrisma();
    const repo2 = createAssistantRepository(db2 as any);
    await repo2.fetchTenantContext(
      'tenant-1',
      'BILLING_INVOICE',
      { BILLING_INVOICE: 10, ROOM_SEARCH: 3 },
      ['ROOM_SEARCH'],
    );
    assert.ok(calls2.some((c) => c.model === 'room' && c.method === 'findMany'));
  });

  test('LANDLORD khóa mọi bảng theo landlordId === userId và không query AuditLog', async () => {
    const { db, calls } = createMockPrisma();
    const repo = createAssistantRepository(db as any);

    await repo.fetchLandlordContext(
      'landlord-1',
      'GENERAL',
      { GENERAL: 15 },
    );

    const propCall = calls.find((c) => c.model === 'property' && c.method === 'findMany');
    const roomCall = calls.find((c) => c.model === 'room' && c.method === 'findMany');
    const proofCall = calls.find((c) => c.model === 'invoicePaymentProof' && c.method === 'findMany');
    const invoiceCall = calls.find((c) => c.model === 'invoice' && c.method === 'findMany');
    const contractCall = calls.find((c) => c.model === 'contract' && c.method === 'findMany');
    const repairCall = calls.find((c) => c.model === 'repairTicket' && c.method === 'findMany');

    assert.deepEqual(propCall?.args.where, { landlordId: 'landlord-1' });
    assert.deepEqual(roomCall?.args.where, { property: { landlordId: 'landlord-1' } });
    assert.deepEqual(proofCall?.args.where?.invoice?.contract?.room?.property, { landlordId: 'landlord-1' });
    assert.deepEqual(invoiceCall?.args.where, { contract: { room: { property: { landlordId: 'landlord-1' } } } });
    assert.deepEqual(contractCall?.args.where, { room: { property: { landlordId: 'landlord-1' } } });
    assert.deepEqual(contractCall?.args.orderBy, [
      { activatedAt: { sort: 'desc', nulls: 'last' } },
      { startDate: 'desc' },
    ]);
    assert.deepEqual(repairCall?.args.where, { property: { landlordId: 'landlord-1' } });
    assert.equal(calls.some((c) => c.model === 'auditLog'), false);
  });

  test('ADMIN lọc LandlordApplication PENDING, Complaint OPEN_COMPLAINT_STATUSES và chỉ query AuditLog khi openComplaintIds khác rỗng', async () => {
    // Trường hợp không có complaint mở -> KHÔNG query AuditLog
    const { db: emptyDb, calls: emptyCalls } = createMockPrisma();
    const emptyRepo = createAssistantRepository(emptyDb as any);
    await emptyRepo.fetchAdminContext('COMPLAINT_AUDIT', { COMPLAINT_AUDIT: 10 });
    assert.equal(emptyCalls.some((c) => c.model === 'auditLog'), false);

    // Trường hợp có complaint mở -> query AuditLog với entityType COMPLAINT & entityId IN openComplaintIds
    const { db, calls } = createMockPrisma({
      complaint: {
        findMany: () => [
          {
            id: 'cmp-open-1',
            reporterId: 'u-1',
            targetUserId: 'u-2',
            targetRoomId: null,
            originTicketId: null,
            contractId: null,
            subject: 'Khiếu nại giá điện',
            reason: 'ILLEGAL_PRICE_CHANGE',
            description: 'Gọi 0912345678',
            evidenceRequestMessage: null,
            evidenceNote: null,
            status: COMPLAINT_STATUS.SUBMITTED,
            resolution: null,
            createdAt: new Date(),
            updatedAt: new Date(),
            targetRoom: null,
          },
        ],
      },
      auditLog: {
        findMany: () => [
          {
            id: 'audit-1',
            actorId: 'admin-1',
            entityType: AUDIT_ENTITY_TYPE.COMPLAINT,
            entityId: 'cmp-open-1',
            action: 'COMPLAINT_SUBMITTED',
            oldData: { phone: '0901234567', address: '10 Đường A' },
            newData: { status: 'SUBMITTED', note: 'Mail admin@test.vn' },
            createdAt: new Date(),
            actor: { id: 'admin-1', fullName: 'Admin One', role: 'ADMIN' },
          },
        ],
      },
    });

    const repo = createAssistantRepository(db as any);
    const records = await repo.fetchAdminContext(
      'COMPLAINT_AUDIT',
      { COMPLAINT_AUDIT: 10, LANDLORD_APPROVAL: 3 },
      ['LANDLORD_APPROVAL'],
    );

    const appCall = calls.find((c) => c.model === 'landlordApplication' && c.method === 'findMany');
    const complaintCall = calls.find((c) => c.model === 'complaint' && c.method === 'findMany');
    const auditCall = calls.find((c) => c.model === 'auditLog' && c.method === 'findMany');

    assert.deepEqual(appCall?.args.where, { status: LANDLORD_APPLICATION_STATUS.PENDING });
    assert.deepEqual(complaintCall?.args.where, { status: { in: [...OPEN_COMPLAINT_STATUSES] } });
    assert.deepEqual(auditCall?.args.where, {
      entityType: AUDIT_ENTITY_TYPE.COMPLAINT,
      entityId: { in: ['cmp-open-1'] },
    });

    const auditRecord = records.find((r) => r.type === 'AUDIT_LOG');
    assert.ok(auditRecord);
    assert.equal('phone' in (auditRecord.data.oldData as Record<string, unknown>), false);
    assert.equal((auditRecord.data.oldData as Record<string, unknown>).address, '10 Đường A');
  });

  test('ADMIN PLATFORM_STATS không nạp doanh thu phòng riêng chủ trọ', async () => {
    const { db } = createMockPrisma({
      user: { count: async () => 5 },
      property: { count: async () => 2 },
      room: { count: async () => 10 },
      landlordApplication: { count: async () => 1 },
      complaint: { count: async () => 3 },
      repairTicket: { count: async () => 4 },
    });
    const repo = createAssistantRepository(db as any);
    const records = await repo.fetchAdminContext('PLATFORM_STATS', { PLATFORM_STATS: 5 });

    const stats = records.find((r) => r.type === 'PLATFORM_STATS');
    assert.ok(stats);
    assert.equal(stats.id, 'platform-overview');
    const serialized = JSON.stringify(stats.data).toLowerCase();
    assert.equal(serialized.includes('revenue'), false);
    assert.equal(serialized.includes('income'), false);
    assert.equal(serialized.includes('monthlyrent'), false);
    assert.equal(serialized.includes('totalamount'), false);
    assert.deepEqual(Object.keys(stats.data).sort(), [
      'activeTenants',
      'approvedLandlords',
      'lockedUsers',
      'openComplaints',
      'openRepairTickets',
      'pendingLandlordVerifications',
      'rentedRooms',
      'totalProperties',
      'totalRooms',
      'totalUsers',
      'vacantRooms',
    ]);
  });

  test('TENANT Invoice luôn loại trừ hóa đơn DRAFT ở cả BILLING_INVOICE và GENERAL', async () => {
    const { db, calls } = createMockPrisma({
      contract: {
        findMany: () => [
          {
            id: 'contract-1',
            roomId: 'room-1',
            tenantId: 'tenant-1',
            startDate: new Date('2026-01-01'),
            endDate: new Date('2026-12-31'),
            status: CONTRACT_STATUS.ACTIVE,
            pendingMoveout: false,
            rentSnapshot: 3500000,
            depositSnapshot: 3500000,
            electricityRate: 3500,
            waterRate: 15000,
            depositCarried: 0,
            holdExpiresAt: null,
            depositDeadlineAt: null,
            activatedAt: new Date('2026-01-01'),
            room: {
              id: 'room-1',
              roomCode: 'P101',
              property: { id: 'prop-1', name: 'Nhà trọ Xanh', address: '123 Thủ Đức' },
            },
            contractResidents: [],
          },
        ],
      },
    });

    const repo = createAssistantRepository(db as any);
    await repo.fetchTenantContext('tenant-1', 'BILLING_INVOICE', { BILLING_INVOICE: 10 });
    await repo.fetchTenantContext('tenant-1', 'GENERAL', { GENERAL: 10 });

    const invoiceCalls = calls.filter((c) => c.model === 'invoice' && c.method === 'findMany');
    assert.equal(invoiceCalls.length, 2);
    for (const call of invoiceCalls) {
      assert.deepEqual(call.args.where, {
        contractId: { in: ['contract-1'] },
        status: { not: INVOICE_STATUS.DRAFT },
      });
    }
  });
});
