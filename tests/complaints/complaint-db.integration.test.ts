import '../../src/config/env';
import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, afterEach, before, describe, test } from 'node:test';
import type { PrismaClient } from '@prisma/client';
import type { Express } from 'express';
import {
  AUDIT_ACTION,
  AUDIT_ENTITY_TYPE,
  COMPLAINT_REASON_CODE,
  COMPLAINT_STATUS,
} from '../../src/common/constants/admin-complaint.constants';
import { LIQUIDATION_STATUS } from '../../src/common/constants/contract-lifecycle.constants';
import {
  CONTRACT_STATUS,
  NOTIFICATION_EVENT_TYPE,
  REPAIR_TICKET_PRIORITY,
  REPAIR_TICKET_STATUS,
} from '../../src/common/constants/phase3-status';
import { signAccessToken } from '../../src/modules/auth/auth.security';
import type { ComplaintRepository as ComplaintRepositoryClass } from '../../src/modules/complaints/complaint.repository';
import type { hasOpenComplaintForContract as hasOpenComplaintFn } from '../../src/modules/complaints/index';
import type { mediaService as mediaServiceInstance } from '../../src/modules/media/media.service';

process.env.JWT_SECRET = 'test-secret-must-have-at-least-thirty-two-bytes';

const VALID_PNG_BYTES = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00,
]);
const TEST_DB_ENV_KEY = 'RENTMATE_COMPLAINT_TEST_DATABASE_URL';
const TEST_DB_NAME_PATTERN = /(?:_test|-test|^test)/i;

function normalizeDatabaseUrl(rawUrl: string | undefined): string {
  const trimmed = rawUrl?.trim() ?? '';
  if (!trimmed) {
    return '';
  }
  try {
    return new URL(trimmed).toString();
  } catch {
    return trimmed;
  }
}

function parsePostgresDatabaseName(rawUrl: string | undefined): string | null {
  const trimmed = rawUrl?.trim() ?? '';
  if (!trimmed) {
    return null;
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'postgres:' && parsed.protocol !== 'postgresql:') {
      return null;
    }
    const dbName = parsed.pathname.replace(/^\/+/, '').split('/')[0]?.trim() ?? '';
    return dbName || null;
  } catch {
    return null;
  }
}

describe('Complaints PostgreSQL Live DB Integration Tests', () => {
  let dbReady = true;
  let skipReason = 'PostgreSQL is not available';
  let expectedTestDbName = '';
  let previousDatabaseUrl: string | undefined;
  let server: http.Server;
  let baseUrl = '';

  let app: Express;
  let prisma: PrismaClient;
  let mediaService: typeof mediaServiceInstance;
  let ComplaintRepository: typeof ComplaintRepositoryClass;
  let hasOpenComplaintForContract: typeof hasOpenComplaintFn;
  let originalUploadStream: (typeof mediaServiceInstance)['uploadStream'] | undefined;
  let originalDeleteResource: (typeof mediaServiceInstance)['deleteResource'] | undefined;

  const createdUserIds: string[] = [];
  const createdPropertyIds: string[] = [];
  const createdRoomIds: string[] = [];
  const createdContractIds: string[] = [];
  const createdInvoiceIds: string[] = [];
  const createdLiquidationIds: string[] = [];
  const createdTicketIds: string[] = [];
  const createdComplaintIds: string[] = [];

  const uploadedPublicIds: string[] = [];
  const deletedPublicIds: string[] = [];

  const uniqueBase = Date.now() % 10_000_000;
  let phoneSeq = 0;
  function nextPhone(): string {
    phoneSeq += 1;
    return `08${String(uniqueBase).padStart(7, '0').slice(-6)}${String(phoneSeq).padStart(2, '0')}`;
  }

  async function createTestUser(
    role: 'TENANT' | 'LANDLORD' | 'ADMIN',
    label: string,
    accountStatus: 'ACTIVE' | 'LOCKED' = 'ACTIVE',
  ) {
    const idx = createdUserIds.length + 1;
    const user = await prisma.user.create({
      data: {
        fullName: `${label} ${idx}`,
        email: `cmp-int-${uniqueBase}-${idx}-${Math.random().toString(36).slice(2, 7)}@rentmate.test`,
        phone: nextPhone(),
        passwordHash: 'test-only-hash',
        role,
        accountStatus,
      },
    });
    createdUserIds.push(user.id);
    return user;
  }

  async function createTestPropertyRoomContract(params: {
    landlordId: string;
    tenantId: string;
    contractStatus?: string;
    activatedAt?: Date;
    startDate?: Date;
  }) {
    const property = await prisma.property.create({
      data: {
        landlordId: params.landlordId,
        name: `Complaint Test Property ${uniqueBase}-${createdPropertyIds.length + 1}`,
        address: '456 Complaint Test Street, Thu Duc',
        status: 'ACTIVE',
      },
    });
    createdPropertyIds.push(property.id);

    const room = await prisma.room.create({
      data: {
        propertyId: property.id,
        roomCode: `C.${createdRoomIds.length + 101}`,
        areaM2: 24,
        maxOccupants: 3,
        monthlyRent: 3500000,
        depositRequired: 3500000,
        electricityRate: 3500,
        waterRate: 20000,
        occupancyStatus: 'OCCUPIED',
        visibilityStatus: 'VISIBLE',
      },
    });
    createdRoomIds.push(room.id);

    const contract = await prisma.contract.create({
      data: {
        roomId: room.id,
        tenantId: params.tenantId,
        startDate: params.startDate ?? new Date('2026-10-01'),
        endDate: new Date('2027-10-01'),
        status: params.contractStatus ?? CONTRACT_STATUS.ACTIVE,
        rentSnapshot: 3500000,
        depositSnapshot: 3500000,
        electricityRate: 3500,
        waterRate: 20000,
        activatedAt: params.activatedAt ?? new Date('2026-10-01T08:00:00.000Z'),
      },
    });
    createdContractIds.push(contract.id);

    return { property, room, contract };
  }

  async function apiJson(
    method: string,
    urlPath: string,
    userId: string,
    body?: Record<string, unknown>,
  ) {
    const res = await fetch(`${baseUrl}${urlPath}`, {
      method,
      headers: {
        Authorization: `Bearer ${signAccessToken(userId)}`,
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    const json = (await res.json()) as Record<string, any>;
    return { status: res.status, body: json };
  }

  async function apiForm(
    method: string,
    urlPath: string,
    userId: string,
    fields: Record<string, string>,
    withImage: boolean,
  ) {
    const form = new FormData();
    for (const [key, val] of Object.entries(fields)) {
      form.append(key, val);
    }
    if (withImage) {
      form.append(
        'evidence',
        new Blob([VALID_PNG_BYTES], { type: 'image/png' }),
        'evidence.png',
      );
    }
    const res = await fetch(`${baseUrl}${urlPath}`, {
      method,
      headers: {
        Authorization: `Bearer ${signAccessToken(userId)}`,
      },
      body: form,
    });
    const json = (await res.json()) as Record<string, any>;
    return { status: res.status, body: json };
  }

  before(async () => {
    const rawTestDbUrl = process.env[TEST_DB_ENV_KEY]?.trim() ?? '';
    if (!rawTestDbUrl) {
      dbReady = false;
      skipReason = `${TEST_DB_ENV_KEY} is not set; skipping Complaints live DB integration tests`;
      return;
    }

    const testDbName = parsePostgresDatabaseName(rawTestDbUrl);
    if (!testDbName || !TEST_DB_NAME_PATTERN.test(testDbName)) {
      dbReady = false;
      skipReason = `${TEST_DB_ENV_KEY} must point to a dedicated test database (matching /(_test|-test|^test)/i)`;
      return;
    }

    const rawAppDbUrl = process.env.DATABASE_URL?.trim() ?? '';
    const appDbName = parsePostgresDatabaseName(rawAppDbUrl);
    if (
      (appDbName && appDbName.toLowerCase() === testDbName.toLowerCase()) ||
      (rawAppDbUrl && normalizeDatabaseUrl(rawTestDbUrl) === normalizeDatabaseUrl(rawAppDbUrl))
    ) {
      dbReady = false;
      skipReason = `${TEST_DB_ENV_KEY} (${testDbName}) must target a separate database from DATABASE_URL (${appDbName ?? 'configured'})`;
      return;
    }

    previousDatabaseUrl = process.env.DATABASE_URL;
    process.env.DATABASE_URL = rawTestDbUrl;

    try {
      const [appMod, prismaMod, mediaMod, repoMod, complaintsMod] = await Promise.all([
        import('../../src/app'),
        import('../../src/infrastructure/database/prisma'),
        import('../../src/modules/media/media.service'),
        import('../../src/modules/complaints/complaint.repository'),
        import('../../src/modules/complaints/index'),
      ]);
      app = appMod.app;
      prisma = prismaMod.prisma;
      mediaService = mediaMod.mediaService;
      ComplaintRepository = repoMod.ComplaintRepository;
      hasOpenComplaintForContract = complaintsMod.hasOpenComplaintForContract;
      originalUploadStream = mediaService.uploadStream.bind(mediaService);
      originalDeleteResource = mediaService.deleteResource.bind(mediaService);

      await prisma.$queryRaw`SELECT 1`;
      const dbRows = await prisma.$queryRaw<Array<{ db_name: string }>>`
        SELECT current_database() AS db_name
      `;
      const currentDbName = dbRows[0]?.db_name ?? '';
      if (currentDbName.toLowerCase() !== testDbName.toLowerCase()) {
        dbReady = false;
        skipReason = `Connected database "${currentDbName}" does not match expected test database "${testDbName}"`;
        return;
      }
      expectedTestDbName = currentDbName;
    } catch {
      dbReady = false;
      skipReason = 'PostgreSQL test database is not available';
      return;
    }

    mediaService.uploadStream = async (_buf, options) => {
      const publicId = options.publicId ?? `test-cmp-${uploadedPublicIds.length + 1}`;
      uploadedPublicIds.push(publicId);
      return {
        secureUrl: `https://res.cloudinary.com/demo/image/upload/v1/${publicId}.webp`,
        publicId,
      };
    };
    mediaService.deleteResource = async (publicId) => {
      deletedPublicIds.push(publicId);
      return true;
    };

    server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterEach(() => {
    uploadedPublicIds.length = 0;
    deletedPublicIds.length = 0;
  });

  after(async () => {
    try {
      if (mediaService && originalUploadStream) {
        mediaService.uploadStream = originalUploadStream;
      }
      if (mediaService && originalDeleteResource) {
        mediaService.deleteResource = originalDeleteResource;
      }

      if (server) {
        await new Promise<void>((resolve, reject) =>
          server.close((error) => (error ? reject(error) : resolve())),
        );
      }

      if (!dbReady || !prisma) return;

      const dbComplaintIds =
        createdUserIds.length > 0
          ? (
              await prisma.complaint.findMany({
                where: {
                  OR: [
                    { reporterId: { in: createdUserIds } },
                    { targetUserId: { in: createdUserIds } },
                  ],
                },
                select: { id: true },
              })
            ).map((c) => c.id)
          : [];
      const allComplaintIds = Array.from(new Set([...createdComplaintIds, ...dbComplaintIds]));

      if (createdUserIds.length > 0 || allComplaintIds.length > 0) {
        await prisma.notification.deleteMany({
          where: {
            OR: [
              ...(createdUserIds.length > 0 ? [{ recipientId: { in: createdUserIds } }] : []),
              ...allComplaintIds.map((complaintId) => ({
                payload: {
                  path: ['relatedEntityId'],
                  equals: complaintId,
                },
              })),
            ],
          },
        });
      }
      if (allComplaintIds.length > 0) {
        await prisma.auditLog.deleteMany({
          where: { entityType: AUDIT_ENTITY_TYPE.COMPLAINT, entityId: { in: allComplaintIds } },
        });
        await prisma.complaint.deleteMany({
          where: { id: { in: allComplaintIds } },
        });
      }
      if (createdLiquidationIds.length > 0) {
        await prisma.liquidation.deleteMany({
          where: { id: { in: createdLiquidationIds } },
        });
      }
      if (createdInvoiceIds.length > 0) {
        await prisma.invoice.deleteMany({
          where: { id: { in: createdInvoiceIds } },
        });
      }
      if (createdTicketIds.length > 0) {
        await prisma.repairTicket.deleteMany({
          where: { id: { in: createdTicketIds } },
        });
      }
      if (createdContractIds.length > 0) {
        await prisma.contractResident.deleteMany({
          where: { contractId: { in: createdContractIds } },
        });
        await prisma.contract.deleteMany({
          where: { id: { in: createdContractIds } },
        });
      }
      if (createdRoomIds.length > 0) {
        await prisma.room.deleteMany({
          where: { id: { in: createdRoomIds } },
        });
      }
      if (createdPropertyIds.length > 0) {
        await prisma.property.deleteMany({
          where: { id: { in: createdPropertyIds } },
        });
      }
      if (createdUserIds.length > 0) {
        await prisma.user.deleteMany({
          where: { id: { in: createdUserIds } },
        });
      }
    } finally {
      if (prisma) {
        await prisma.$disconnect();
      }
      if (previousDatabaseUrl === undefined) {
        delete process.env.DATABASE_URL;
      } else {
        process.env.DATABASE_URL = previousDatabaseUrl;
      }
    }
  });

  test('1. 72h Repair Escalation (originTicketId): <72h blocked, >=72h private & common area, concurrent FOR UPDATE duplicate guard', async (t) => {
    if (!dbReady) return t.skip(skipReason);
    assert.ok(TEST_DB_NAME_PATTERN.test(expectedTestDbName));

    const tenant = await createTestUser('TENANT', 'Escalate Tenant');
    const landlord = await createTestUser('LANDLORD', 'Escalate Landlord');
    const admin = await createTestUser('ADMIN', 'Escalate Admin');
    const { property, room, contract } = await createTestPropertyRoomContract({
      landlordId: landlord.id,
      tenantId: tenant.id,
    });

    const ticket24h = await prisma.repairTicket.create({
      data: {
        propertyId: property.id,
        roomId: room.id,
        createdById: tenant.id,
        title: 'Sự cố mới 24h',
        description: 'Sự cố mới tạo cách đây 24 giờ chưa đủ 72h.',
        priority: REPAIR_TICKET_PRIORITY.MEDIUM,
        status: REPAIR_TICKET_STATUS.OPEN,
        createdAt: new Date(Date.now() - 24 * 60 * 60 * 1000),
      },
    });
    createdTicketIds.push(ticket24h.id);

    const earlyRes = await apiForm(
      'POST',
      '/api/v1/complaints',
      tenant.id,
      {
        originTicketId: ticket24h.id,
        reason: COMPLAINT_REASON_CODE.UNRESOLVED_REPAIR_72H,
        subject: 'Leo thang sớm hơn 72h',
        description: 'Kiểm tra từ chối khiếu nại khi chưa đủ 72 giờ.',
      },
      true,
    );
    assert.equal(earlyRes.status, 422);
    assert.equal(earlyRes.body.code, 'REPAIR_ESCALATION_TOO_EARLY');
    assert.equal(uploadedPublicIds.length, 0);

    // Ticket > 72h private room + concurrent Promise.all
    const ticket73h = await prisma.repairTicket.create({
      data: {
        propertyId: property.id,
        roomId: room.id,
        createdById: tenant.id,
        title: 'Sự cố phòng riêng quá 72h',
        description: 'Sự cố tạo hơn 73 giờ chưa có phản hồi từ chủ trọ.',
        priority: REPAIR_TICKET_PRIORITY.HIGH,
        status: REPAIR_TICKET_STATUS.OPEN,
        createdAt: new Date(Date.now() - 73 * 60 * 60 * 1000),
      },
    });
    createdTicketIds.push(ticket73h.id);

    const payload73h = {
      originTicketId: ticket73h.id,
      reason: COMPLAINT_REASON_CODE.UNRESOLVED_REPAIR_72H,
      subject: 'Sự cố quá 72 giờ chưa được xử lý',
      description: 'Phiếu báo hỏng phòng riêng đã mở hơn 72 giờ nhưng chủ trọ chưa tiếp nhận.',
    };

    const [r1, r2] = await Promise.all([
      apiJson('POST', '/api/v1/complaints', tenant.id, payload73h),
      apiJson('POST', '/api/v1/complaints', tenant.id, payload73h),
    ]);
    const statuses = [r1.status, r2.status].sort((a, b) => a - b);
    assert.deepEqual(statuses, [201, 409]);

    const winner = r1.status === 201 ? r1 : r2;
    const loser = r1.status === 409 ? r1 : r2;
    assert.equal(loser.body.code, 'DUPLICATE_OPEN_COMPLAINT');
    createdComplaintIds.push(winner.body.id);

    assert.equal(winner.body.targetRoom?.id, room.id);
    assert.equal(winner.body.targetUser?.id, landlord.id);
    assert.equal(winner.body.contract?.id, contract.id);

    const audit = await prisma.auditLog.findFirst({
      where: {
        entityType: AUDIT_ENTITY_TYPE.COMPLAINT,
        entityId: winner.body.id,
        action: AUDIT_ACTION.COMPLAINT_SUBMITTED,
      },
    });
    assert.ok(audit);

    const notifs = await prisma.notification.findMany({
      where: {
        eventType: NOTIFICATION_EVENT_TYPE.COMPLAINT_SUBMITTED,
        recipientId: { in: [landlord.id, admin.id] },
      },
    });
    assert.ok(notifs.some((n) => n.recipientId === landlord.id));
    assert.ok(notifs.some((n) => n.recipientId === admin.id));

    // Common area ticket (roomId = null) > 72h
    const commonTicket = await prisma.repairTicket.create({
      data: {
        propertyId: property.id,
        roomId: null,
        createdById: tenant.id,
        title: 'Hỏng đèn hành lang tầng 2',
        description: 'Đèn khu vực chung hỏng hơn 73 giờ.',
        priority: REPAIR_TICKET_PRIORITY.LOW,
        status: REPAIR_TICKET_STATUS.OPEN,
        createdAt: new Date(Date.now() - 73 * 60 * 60 * 1000),
      },
    });
    createdTicketIds.push(commonTicket.id);

    const commonRes = await apiJson('POST', '/api/v1/complaints', tenant.id, {
      originTicketId: commonTicket.id,
      reason: COMPLAINT_REASON_CODE.UNRESOLVED_REPAIR_72H,
      subject: 'Sự cố khu vực chung quá 72 giờ',
      description: 'Khu vực chung bị hỏng đèn hành lang quá 72 giờ chưa sửa.',
    });
    assert.equal(commonRes.status, 201);
    createdComplaintIds.push(commonRes.body.id);
    assert.equal(commonRes.body.targetRoom, null);
    assert.equal(commonRes.body.contract, null);
    assert.equal(commonRes.body.targetUser?.id, landlord.id);
  });

  test('2. Contract disputes, CO_RESIDENT/outsider Anti-IDOR 404, BP-05 LOCKED target, and Privacy-by-Default', async (t) => {
    if (!dbReady) return t.skip(skipReason);

    const tenant = await createTestUser('TENANT', 'Primary Tenant');
    const coResident = await createTestUser('TENANT', 'Co-Resident');
    const outsider = await createTestUser('TENANT', 'Outsider');
    const lockedLandlord = await createTestUser('LANDLORD', 'Locked Landlord', 'LOCKED');

    const { contract } = await createTestPropertyRoomContract({
      landlordId: lockedLandlord.id,
      tenantId: tenant.id,
      contractStatus: CONTRACT_STATUS.LIQUIDATING,
    });
    await prisma.contractResident.create({
      data: { contractId: contract.id, userId: coResident.id },
    });

    // CO_RESIDENT cannot create contract-branch complaint -> 404 CONTRACT_NOT_FOUND
    const coRes = await apiJson('POST', '/api/v1/complaints', coResident.id, {
      contractId: contract.id,
      reason: COMPLAINT_REASON_CODE.LIQUIDATION_DISPUTE,
      subject: 'Người ở cùng gửi qua contractId',
      description: 'Chỉ người đứng tên hợp đồng hoặc chủ trọ mới được tạo.',
    });
    assert.equal(coRes.status, 404);
    assert.equal(coRes.body.code, 'CONTRACT_NOT_FOUND');

    // Active tenant CAN complain against LOCKED landlord (BP-05)
    const createdRes = await apiJson('POST', '/api/v1/complaints', tenant.id, {
      contractId: contract.id,
      reason: COMPLAINT_REASON_CODE.LIQUIDATION_DISPUTE,
      subject: 'Khiếu nại chủ trọ đã bị khóa',
      description: 'Người thuê vẫn gửi được khiếu nại khi chủ trọ đang bị khóa.',
    });
    assert.equal(createdRes.status, 201);
    createdComplaintIds.push(createdRes.body.id);
    assert.equal(createdRes.body.targetUser?.id, lockedLandlord.id);

    const rawSerialized = JSON.stringify(createdRes.body);
    for (const sensitive of ['passwordHash', 'password_hash', '@rentmate.test', lockedLandlord.phone]) {
      assert.equal(rawSerialized.includes(sensitive), false, `Response leaked ${sensitive}`);
    }

    // LOCKED landlord calling GET /complaints -> 403 ACCOUNT_LOCKED
    const lockedCall = await apiJson('GET', '/api/v1/complaints', lockedLandlord.id);
    assert.equal(lockedCall.status, 403);
    assert.equal(lockedCall.body.code, 'ACCOUNT_LOCKED');

    // Outsider GET detail & POST evidence -> 404 COMPLAINT_NOT_FOUND
    const outsiderGet = await apiJson(
      'GET',
      `/api/v1/complaints/${createdRes.body.id}`,
      outsider.id,
    );
    assert.equal(outsiderGet.status, 404);
    assert.equal(outsiderGet.body.code, 'COMPLAINT_NOT_FOUND');

    const outsiderEv = await apiJson(
      'POST',
      `/api/v1/complaints/${createdRes.body.id}/evidence`,
      outsider.id,
      { evidenceNote: 'Người ngoài cố nộp bằng chứng' },
    );
    assert.equal(outsiderEv.status, 404);
    assert.equal(outsiderEv.body.code, 'COMPLAINT_NOT_FOUND');
  });

  test('3. Full multi-round evidence & Admin workflow + Liquidation DISPUTED context', async (t) => {
    if (!dbReady) return t.skip(skipReason);

    const tenant = await createTestUser('TENANT', 'Workflow Tenant');
    const landlord = await createTestUser('LANDLORD', 'Workflow Landlord');
    const admin = await createTestUser('ADMIN', 'Workflow Admin');
    const outsider = await createTestUser('TENANT', 'Workflow Outsider');

    const { contract } = await createTestPropertyRoomContract({
      landlordId: landlord.id,
      tenantId: tenant.id,
      contractStatus: CONTRACT_STATUS.LIQUIDATING,
    });

    const invoice = await prisma.invoice.create({
      data: {
        contractId: contract.id,
        invoiceType: 'LIQUIDATION',
        status: 'UNPAID',
        baseAmount: 1000000,
        totalAmount: 1000000,
      },
    });
    createdInvoiceIds.push(invoice.id);

    const liquidation = await prisma.liquidation.create({
      data: {
        contractId: contract.id,
        invoiceId: invoice.id,
        depositCredit: 3500000,
        finalBalance: -500000,
        status: LIQUIDATION_STATUS.DISPUTED,
      },
    });
    createdLiquidationIds.push(liquidation.id);

    // Create with initial evidence image
    const createRes = await apiForm(
      'POST',
      '/api/v1/complaints',
      tenant.id,
      {
        contractId: contract.id,
        reason: COMPLAINT_REASON_CODE.LIQUIDATION_DISPUTE,
        subject: 'Tranh chấp khấu trừ bảng thanh lý',
        description: 'Chủ trọ khấu trừ sơn tường không đúng hiện trạng bàn giao.',
      },
      true,
    );
    assert.equal(createRes.status, 201);
    const complaintId = createRes.body.id as string;
    createdComplaintIds.push(complaintId);
    const initialEvidenceUrl = createRes.body.evidenceUrl as string;
    assert.ok(initialEvidenceUrl.includes('/initial_'));

    // Investigate
    const invRes = await apiJson(
      'PATCH',
      `/api/v1/admin/complaints/${complaintId}/investigate`,
      admin.id,
    );
    assert.equal(invRes.status, 200);
    assert.equal(invRes.body.status, COMPLAINT_STATUS.INVESTIGATING);

    // Evidence request with invalid recipient -> 422
    const badReqEv = await apiJson(
      'POST',
      `/api/v1/admin/complaints/${complaintId}/evidence-requests`,
      admin.id,
      {
        recipientUserId: outsider.id,
        message: 'Yêu cầu gửi cho người ngoài phải bị từ chối.',
      },
    );
    assert.equal(badReqEv.status, 422);
    assert.equal(badReqEv.body.code, 'INVALID_EVIDENCE_RECIPIENT');

    // Valid evidence request to reporter -> NEED_MORE_INFO
    const reqEv = await apiJson(
      'POST',
      `/api/v1/admin/complaints/${complaintId}/evidence-requests`,
      admin.id,
      {
        recipientUserId: tenant.id,
        message: 'Vui lòng tải lên ảnh chụp biên bản bàn giao phòng ban đầu.',
      },
    );
    assert.equal(reqEv.status, 200);
    assert.equal(reqEv.body.status, COMPLAINT_STATUS.NEED_MORE_INFO);

    // Round 1 evidence from tenant -> NEED_MORE_INFO -> INVESTIGATING
    const ev1 = await apiForm(
      'POST',
      `/api/v1/complaints/${complaintId}/evidence`,
      tenant.id,
      { evidenceNote: 'Ảnh biên bản bàn giao ngày nhận phòng.' },
      true,
    );
    assert.equal(ev1.status, 200);
    assert.equal(ev1.body.status, COMPLAINT_STATUS.INVESTIGATING);
    assert.equal(ev1.body.evidenceUrl, initialEvidenceUrl);
    const extraUrl1 = ev1.body.extraEvidenceUrl as string;
    assert.ok(extraUrl1.includes('/extra_'));

    // Round 2 evidence from landlord -> extraUrl1 NOT deleted, initial evidenceUrl untouched
    const ev2 = await apiForm(
      'POST',
      `/api/v1/complaints/${complaintId}/evidence`,
      landlord.id,
      { evidenceNote: 'Ảnh chụp vết ố mới phát sinh lúc trả phòng.' },
      true,
    );
    assert.equal(ev2.status, 200);
    assert.equal(ev2.body.evidenceUrl, initialEvidenceUrl);
    assert.equal(deletedPublicIds.length, 0);

    // Verify evidenceHistory ascending with 3 items
    const detailRes = await apiJson('GET', `/api/v1/complaints/${complaintId}`, tenant.id);
    assert.equal(detailRes.status, 200);
    assert.equal(detailRes.body.evidenceHistory.length, 3);
    assert.equal(detailRes.body.evidenceHistory[0].type, 'EVIDENCE_REQUESTED');
    assert.equal(detailRes.body.evidenceHistory[1].type, 'EVIDENCE_SUBMITTED');
    assert.equal(detailRes.body.evidenceHistory[1].evidenceUrl, extraUrl1);
    assert.equal(detailRes.body.evidenceHistory[2].type, 'EVIDENCE_SUBMITTED');

    // Admin resolve -> RESOLVED, DISPUTED metadata attached, Liquidation.status unchanged
    const resolveRes = await apiJson(
      'PATCH',
      `/api/v1/admin/complaints/${complaintId}/resolution`,
      admin.id,
      {
        status: COMPLAINT_STATUS.RESOLVED,
        resolution: 'Vết ố đã tồn tại khi bàn giao, chấp thuận hoàn tiền cọc cho người thuê.',
      },
    );
    assert.equal(resolveRes.status, 200);
    assert.equal(resolveRes.body.status, COMPLAINT_STATUS.RESOLVED);

    const dbLiquidation = await prisma.liquidation.findUnique({ where: { id: liquidation.id } });
    assert.equal(dbLiquidation?.status, LIQUIDATION_STATUS.DISPUTED);

    const resolvedNotifs = await prisma.notification.findMany({
      where: {
        eventType: NOTIFICATION_EVENT_TYPE.COMPLAINT_RESOLVED,
        recipientId: { in: [tenant.id, landlord.id] },
      },
    });
    assert.equal(resolvedNotifs.length, 2);
    for (const notif of resolvedNotifs) {
      const payload = notif.payload as Record<string, any>;
      assert.equal(payload.metadata?.liquidationId, liquidation.id);
      assert.equal(payload.metadata?.liquidationStatus, LIQUIDATION_STATUS.DISPUTED);
      assert.equal(payload.metadata?.liquidationFollowUpRequired, true);
    }

    // Subsequent evidence or resolution -> 409 COMPLAINT_ALREADY_CLOSED
    const closedEv = await apiJson(
      'POST',
      `/api/v1/complaints/${complaintId}/evidence`,
      tenant.id,
      { evidenceNote: 'Nộp sau khi đã đóng' },
    );
    assert.equal(closedEv.status, 409);
    assert.equal(closedEv.body.code, 'COMPLAINT_ALREADY_CLOSED');

    const closedResolve = await apiJson(
      'PATCH',
      `/api/v1/admin/complaints/${complaintId}/resolution`,
      admin.id,
      {
        status: COMPLAINT_STATUS.REJECTED,
        resolution: 'Thử sửa lại kết luận đã đóng.',
      },
    );
    assert.equal(closedResolve.status, 409);
    assert.equal(closedResolve.body.code, 'COMPLAINT_ALREADY_CLOSED');
  });

  test('4. Cloudinary rollback on DB transaction failure deletes uploaded image', async (t) => {
    if (!dbReady) return t.skip(skipReason);

    const tenant = await createTestUser('TENANT', 'Rollback Tenant');
    const landlord = await createTestUser('LANDLORD', 'Rollback Landlord');
    await createTestPropertyRoomContract({
      landlordId: landlord.id,
      tenantId: tenant.id,
    });

    const originalRecordAudit = ComplaintRepository.recordComplaintAudit;
    ComplaintRepository.recordComplaintAudit = async () => {
      throw new Error('Simulated DB failure inside transaction');
    };

    try {
      const res = await apiForm(
        'POST',
        '/api/v1/complaints',
        tenant.id,
        {
          targetUserId: landlord.id,
          reason: COMPLAINT_REASON_CODE.FRAUD,
          subject: 'Test rollback ảnh Cloudinary',
          description: 'Khi transaction DB lỗi, ảnh đã upload phải bị xóa.',
        },
        true,
      );
      assert.equal(res.status, 500);
      assert.equal(uploadedPublicIds.length, 1);
      assert.deepEqual(deletedPublicIds, uploadedPublicIds);
    } finally {
      ComplaintRepository.recordComplaintAudit = originalRecordAudit;
    }
  });

  test('5. hasOpenComplaintForContract(contractId, db?) accurately isolates C1/outsider vs C2 and supports tx', async (t) => {
    if (!dbReady) return t.skip(skipReason);

    const landlord = await createTestUser('LANDLORD', 'Shared Helper Landlord');
    const tenantC1 = await createTestUser('TENANT', 'Old Tenant C1');
    const tenantC2 = await createTestUser('TENANT', 'New Tenant C2');
    const coResidentC2 = await createTestUser('TENANT', 'CoResident C2');
    const outsider = await createTestUser('TENANT', 'Outsider');
    const admin = await createTestUser('ADMIN', 'Shared Helper Admin');

    // Old terminated contract C1 on room
    const { room, contract: c1 } = await createTestPropertyRoomContract({
      landlordId: landlord.id,
      tenantId: tenantC1.id,
      contractStatus: CONTRACT_STATUS.TERMINATED,
      startDate: new Date('2026-01-01'),
      activatedAt: new Date('2026-01-01T08:00:00.000Z'),
    });

    // New contract C2 on the SAME room
    const c2 = await prisma.contract.create({
      data: {
        roomId: room.id,
        tenantId: tenantC2.id,
        startDate: new Date('2026-11-01'),
        endDate: new Date('2027-11-01'),
        status: CONTRACT_STATUS.LIQUIDATING,
        rentSnapshot: 3500000,
        depositSnapshot: 3500000,
        electricityRate: 3500,
        waterRate: 20000,
        activatedAt: new Date('2026-11-01T08:00:00.000Z'),
      },
    });
    createdContractIds.push(c2.id);

    await prisma.contractResident.create({
      data: { contractId: c2.id, userId: coResidentC2.id },
    });

    // Initially false
    assert.equal(await hasOpenComplaintForContract(c2.id), false);

    // Unlinked room complaint by outsider -> must NOT block C2
    const outsiderRoomComplaint = await apiJson('POST', '/api/v1/complaints', outsider.id, {
      targetRoomId: room.id,
      reason: COMPLAINT_REASON_CODE.PROPERTY_MISREPRESENTATION,
      subject: 'Người lạ báo cáo tin đăng phòng',
      description: 'Người ngoài báo cáo phòng không liên quan đến hợp đồng C2.',
    });
    assert.equal(outsiderRoomComplaint.status, 201);
    createdComplaintIds.push(outsiderRoomComplaint.body.id);
    assert.equal(await hasOpenComplaintForContract(c2.id), false);

    // Unlinked room complaint by old tenant C1 -> must NOT block C2 (though it does belong to C1)
    const c1RoomComplaint = await apiJson('POST', '/api/v1/complaints', tenantC1.id, {
      targetRoomId: room.id,
      reason: COMPLAINT_REASON_CODE.OTHER,
      subject: 'Người thuê cũ C1 khiếu nại phòng',
      description: 'Người thuê của hợp đồng cũ không thể chặn thanh lý hợp đồng mới.',
    });
    assert.equal(c1RoomComplaint.status, 201);
    createdComplaintIds.push(c1RoomComplaint.body.id);
    assert.equal(await hasOpenComplaintForContract(c2.id), false);
    assert.equal(await hasOpenComplaintForContract(c1.id), true);

    // Resolve C1's complaint -> C1 returns false
    const resolveC1 = await apiJson(
      'PATCH',
      `/api/v1/admin/complaints/${c1RoomComplaint.body.id}/resolution`,
      admin.id,
      {
        status: COMPLAINT_STATUS.RESOLVED,
        resolution: 'Đã xử lý xong khiếu nại cũ của hợp đồng C1.',
      },
    );
    assert.equal(resolveC1.status, 200);
    assert.equal(await hasOpenComplaintForContract(c1.id), false);

    // Unlinked room complaint by C2's co-resident (after C2.activatedAt) -> MUST block C2!
    const coResidentRoomComplaint = await apiJson('POST', '/api/v1/complaints', coResidentC2.id, {
      targetRoomId: room.id,
      reason: COMPLAINT_REASON_CODE.ILLEGAL_PRICE_CHANGE,
      subject: 'Người ở cùng C2 khiếu nại phòng',
      description: 'Chủ trọ thu sai đơn giá điện nước trong thời gian hợp đồng C2.',
    });
    assert.equal(coResidentRoomComplaint.status, 201);
    createdComplaintIds.push(coResidentRoomComplaint.body.id);
    assert.equal(await hasOpenComplaintForContract(c2.id), true);

    // Resolve coResident complaint -> back to false
    const resolveCoRes = await apiJson(
      'PATCH',
      `/api/v1/admin/complaints/${coResidentRoomComplaint.body.id}/resolution`,
      admin.id,
      {
        status: COMPLAINT_STATUS.REJECTED,
        resolution: 'Đơn giá đúng theo phụ lục hợp đồng đã ký.',
      },
    );
    assert.equal(resolveCoRes.status, 200);
    assert.equal(await hasOpenComplaintForContract(c2.id), false);

    // Direct contract-linked complaint on C2 -> true even inside prisma.$transaction(tx => ...)
    const c2ContractComplaint = await apiJson('POST', '/api/v1/complaints', tenantC2.id, {
      contractId: c2.id,
      reason: COMPLAINT_REASON_CODE.LIQUIDATION_DISPUTE,
      subject: 'Tranh chấp thanh lý trực tiếp trên C2',
      description: 'Người thuê C2 khiếu nại bảng thanh lý hợp đồng.',
    });
    assert.equal(c2ContractComplaint.status, 201);
    createdComplaintIds.push(c2ContractComplaint.body.id);

    const insideTxResult = await prisma.$transaction((tx) =>
      hasOpenComplaintForContract(c2.id, tx),
    );
    assert.equal(insideTxResult, true);

    // After RESOLVED -> false
    const resolveC2 = await apiJson(
      'PATCH',
      `/api/v1/admin/complaints/${c2ContractComplaint.body.id}/resolution`,
      admin.id,
      {
        status: COMPLAINT_STATUS.RESOLVED,
        resolution: 'Đã thống nhất lại số liệu thanh lý cuối cùng.',
      },
    );
    assert.equal(resolveC2.status, 200);
    assert.equal(await hasOpenComplaintForContract(c2.id), false);
    assert.equal(await hasOpenComplaintForContract(c1.id), false);
  });
});
