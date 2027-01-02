import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, describe, test } from 'node:test';
import ExcelJS from 'exceljs';
import { app } from '../../src/app';
import {
  CONTRACT_STATUS,
  NOTIFICATION_EVENT_TYPE,
} from '../../src/common/constants/phase3-status';
import { prisma } from '../../src/infrastructure/database/prisma';
import { signAccessToken } from '../../src/modules/auth/auth.security';
import type {
  RemindResidenceInfoResponseDTO,
  ResidenceReportResponseDTO,
} from '../../src/modules/residence-reports/residence-report.types';
import { checkIsolatedTestDatabase } from '../helpers/db-test-guard';

process.env.JWT_SECRET = 'test-secret-must-have-at-least-thirty-two-bytes';

const testDbCheck = checkIsolatedTestDatabase();

describe(
  'Residence Report PostgreSQL Live DB Integration Tests',
  { skip: testDbCheck.ok ? false : testDbCheck.reason },
  () => {
  let dbReady = false;
  let server: http.Server | undefined;
  let baseUrl = '';

  const createdUserIds: string[] = [];
  const createdPropertyIds: string[] = [];
  const createdRoomIds: string[] = [];
  const createdContractIds: string[] = [];

  const uniqueBase = Date.now() % 10_000_000;
  let phoneSeq = 0;

  function nextPhone(): string {
    phoneSeq += 1;
    return `09${String(uniqueBase).padStart(7, '0').slice(-6)}${String(phoneSeq).padStart(2, '0')}`;
  }

  async function createTestUser(params: {
    role: 'TENANT' | 'LANDLORD';
    fullName: string;
    dateOfBirth?: Date | null;
    address?: string | null;
    idCardNumber?: string | null;
    idCardIssuedDate?: Date | null;
    idCardIssuedPlace?: string | null;
  }) {
    const idx = createdUserIds.length + 1;
    const user = await prisma.user.create({
      data: {
        fullName: params.fullName,
        email: `rep-int-${uniqueBase}-${idx}-${Math.random().toString(36).slice(2, 7)}@rentmate.test`,
        phone: nextPhone(),
        passwordHash: 'test-only-hash',
        role: params.role,
        accountStatus: 'ACTIVE',
        dateOfBirth: params.dateOfBirth ?? null,
        address: params.address ?? null,
        idCardNumber: params.idCardNumber ?? null,
        idCardIssuedDate: params.idCardIssuedDate ?? null,
        idCardIssuedPlace: params.idCardIssuedPlace ?? null,
      },
    });
    createdUserIds.push(user.id);
    return user;
  }

  async function createPropertyWithRooms(
    landlordId: string,
    name: string,
    roomCodes: string[],
  ) {
    const property = await prisma.property.create({
      data: {
        landlordId,
        name,
        address: 'Số 123 Đường D1, TP. Thủ Đức, TP.HCM',
        status: 'ACTIVE',
      },
    });
    createdPropertyIds.push(property.id);

    const rooms = [];
    for (const roomCode of roomCodes) {
      const room = await prisma.room.create({
        data: {
          propertyId: property.id,
          roomCode,
          areaM2: 24,
          maxOccupants: 4,
          monthlyRent: 3500000,
          depositRequired: 3500000,
          electricityRate: 3500,
          waterRate: 20000,
          occupancyStatus: 'OCCUPIED',
          visibilityStatus: 'VISIBLE',
        },
      });
      createdRoomIds.push(room.id);
      rooms.push(room);
    }

    return { property, rooms };
  }

  async function createContract(params: {
    roomId: string;
    tenantId: string;
    status: string;
    startDate: Date;
    activatedAt?: Date | null;
  }) {
    const contract = await prisma.contract.create({
      data: {
        roomId: params.roomId,
        tenantId: params.tenantId,
        startDate: params.startDate,
        endDate: new Date('2027-12-31'),
        status: params.status,
        rentSnapshot: 3500000,
        depositSnapshot: 3500000,
        electricityRate: 3500,
        waterRate: 20000,
        activatedAt: params.activatedAt ?? null,
      },
    });
    createdContractIds.push(contract.id);
    return contract;
  }

  let landlordAId = '';
  let landlordBId = '';
  let propertyAId = '';
  let propertyBId = '';
  let roomP101Id = '';
  let holder1Id = '';
  let coResident1Id = '';
  let coResident2LeftId = '';
  let coResident3Id = '';
  let tenantBId = '';
  let terminatedTenantId = '';
  let draftTenantId = '';

  before(async () => {
    if (!testDbCheck.ok) return;
    await prisma.$connect();
    dbReady = true;

    server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${address.port}`;

    const landlordA = await createTestUser({ role: 'LANDLORD', fullName: 'Chủ Trọ A' });
    const landlordB = await createTestUser({ role: 'LANDLORD', fullName: 'Chủ Trọ B' });
    landlordAId = landlordA.id;
    landlordBId = landlordB.id;

    // Chủ HĐ 1: Đủ 5 trường + chứa ký tự dễ gây formula injection ở address để kiểm chứng guard
    const holder1 = await createTestUser({
      role: 'TENANT',
      fullName: 'Nguyễn Văn An',
      dateOfBirth: new Date('2000-05-15T00:00:00.000Z'),
      idCardNumber: '079201012345',
      idCardIssuedDate: new Date('2022-08-10T00:00:00.000Z'),
      idCardIssuedPlace: 'Cục Cảnh sát QLHC về TTXH',
      address: '+84 Lê Lợi, Phường Bến Thành, Q.1, TP.HCM',
    });
    holder1Id = holder1.id;

    // Co-Resident 1: Ở đồng thời P.101 (CO_RESIDENT) và P.102 (CONTRACT_HOLDER), thiếu 3 trường CCCD
    const coResident1 = await createTestUser({
      role: 'TENANT',
      fullName: 'Trần Thị Bình',
      dateOfBirth: new Date('2001-09-20T00:00:00.000Z'),
      address: '45 Nguyễn Huệ, TP. Huế',
      idCardNumber: null,
      idCardIssuedDate: null,
      idCardIssuedPlace: null,
    });
    coResident1Id = coResident1.id;

    // Co-Resident 2: Đã rời phòng (leftAt != null) -> phải bị loại
    const coResident2 = await createTestUser({
      role: 'TENANT',
      fullName: 'Phạm Đã Rời',
    });
    coResident2LeftId = coResident2.id;

    // Co-Resident 3: Mới vào 2 ngày trước tại P.102, thiếu address & dateOfBirth
    const coResident3 = await createTestUser({
      role: 'TENANT',
      fullName: 'Lê Hoàng Cường',
      idCardNumber: '079202099999',
      idCardIssuedDate: new Date('2023-01-12T00:00:00.000Z'),
      idCardIssuedPlace: 'Cục Cảnh sát QLHC về TTXH',
      dateOfBirth: null,
      address: null,
    });
    coResident3Id = coResident3.id;

    // Tenant khu trọ khác (Property B) & Tenant hợp đồng TERMINATED/DRAFT
    const tenantB = await createTestUser({ role: 'TENANT', fullName: 'Khách Khu B' });
    tenantBId = tenantB.id;
    const terminatedTenant = await createTestUser({ role: 'TENANT', fullName: 'Khách Đã Thanh Lý' });
    terminatedTenantId = terminatedTenant.id;
    const draftTenant = await createTestUser({ role: 'TENANT', fullName: 'Khách Nháp' });
    draftTenantId = draftTenant.id;

    const propA = await createPropertyWithRooms(landlordAId, 'Nhà Trọ Đặng Văn Bi', [
      'P.101',
      'P.102',
      'P.103',
    ]);
    propertyAId = propA.property.id;
    const [p101, p102, p103] = propA.rooms;
    roomP101Id = p101.id;

    const propB = await createPropertyWithRooms(landlordBId, 'Nhà Trọ Khu B', ['P.201']);
    propertyBId = propB.property.id;

    const nowMs = Date.now();
    const dayMs = 24 * 60 * 60 * 1000;

    const c101 = await createContract({
      roomId: p101.id,
      tenantId: holder1Id,
      status: CONTRACT_STATUS.ACTIVE,
      startDate: new Date('2026-11-01'),
      activatedAt: new Date(nowMs - 20 * dayMs),
    });

    await prisma.contractResident.createMany({
      data: [
        {
          contractId: c101.id,
          userId: coResident1Id,
          joinedAt: new Date(nowMs - 15 * dayMs),
          leftAt: null,
        },
        {
          contractId: c101.id,
          userId: coResident2LeftId,
          joinedAt: new Date(nowMs - 15 * dayMs),
          leftAt: new Date(nowMs - 2 * dayMs),
        },
      ],
    });

    const c102 = await createContract({
      roomId: p102.id,
      tenantId: coResident1Id,
      status: CONTRACT_STATUS.LIQUIDATING,
      startDate: new Date('2026-11-10'),
      activatedAt: new Date(nowMs - 10 * dayMs),
    });

    await prisma.contractResident.create({
      data: {
        contractId: c102.id,
        userId: coResident3Id,
        joinedAt: new Date(nowMs - 2 * dayMs),
        leftAt: null,
      },
    });

    await createContract({
      roomId: p103.id,
      tenantId: terminatedTenant.id,
      status: CONTRACT_STATUS.TERMINATED,
      startDate: new Date('2026-10-01'),
      activatedAt: new Date(nowMs - 30 * dayMs),
    });

    await createContract({
      roomId: p103.id,
      tenantId: draftTenant.id,
      status: CONTRACT_STATUS.DRAFT,
      startDate: new Date('2026-12-01'),
    });

    await createContract({
      roomId: propB.rooms[0].id,
      tenantId: tenantBId,
      status: CONTRACT_STATUS.ACTIVE,
      startDate: new Date('2026-11-01'),
      activatedAt: new Date(nowMs - 10 * dayMs),
    });
  });

  after(async () => {
    if (!dbReady) return;
    try {
      if (createdPropertyIds.length > 0) {
        await prisma.auditLog.deleteMany({
          where: { entityType: 'PROPERTY', entityId: { in: createdPropertyIds } },
        });
      }
      if (createdUserIds.length > 0) {
        await prisma.notification.deleteMany({
          where: { recipientId: { in: createdUserIds } },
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
        await prisma.room.deleteMany({ where: { id: { in: createdRoomIds } } });
      }
      if (createdPropertyIds.length > 0) {
        await prisma.property.deleteMany({ where: { id: { in: createdPropertyIds } } });
      }
      if (createdUserIds.length > 0) {
        await prisma.user.deleteMany({ where: { id: { in: createdUserIds } } });
      }
    } finally {
      if (server) {
        await new Promise<void>((resolve, reject) =>
          server!.close((error) => (error ? reject(error) : resolve())),
        );
      }
      await prisma.$disconnect();
    }
  });

  test('GET /residence-report tổng hợp chính xác ACTIVE/LIQUIDATING, loại trừ leftAt/DRAFT/TERMINATED và khử trùng lặp 2 tầng Q3', async () => {
    const token = signAccessToken(landlordAId);
    const res = await fetch(`${baseUrl}/api/v1/properties/${propertyAId}/residence-report`, {
      headers: { Authorization: `Bearer ${token}` },
    });

    assert.equal(res.status, 200);
    assert.equal(res.headers.get('cache-control'), 'no-store');
    const body = (await res.json()) as ResidenceReportResponseDTO;

    assert.equal(body.residents.length, 4);
    assert.deepEqual(
      body.residents.map((r) => `${r.roomCode}:${r.residentRole}:${r.userId}`),
      [
        `P.101:CONTRACT_HOLDER:${holder1Id}`,
        `P.101:CO_RESIDENT:${coResident1Id}`,
        `P.102:CONTRACT_HOLDER:${coResident1Id}`,
        `P.102:CO_RESIDENT:${coResident3Id}`,
      ],
    );

    assert.equal(body.summary.totalRecords, 4);
    assert.equal(body.summary.totalResidents, 3);
    assert.equal(body.summary.completeCount, 1);
    assert.equal(body.summary.missingCount, 2);
    assert.equal(body.missingRequiredData.missingCount, 2);
    assert.equal(body.missingRequiredData.incompleteResidents.length, 2);

    const co1Missing = body.missingRequiredData.incompleteResidents.find(
      (r) => r.userId === coResident1Id,
    );
    assert.ok(co1Missing);
    assert.deepEqual(co1Missing.roomCodes, ['P.101', 'P.102']);
    assert.equal(co1Missing.residentRole, 'CONTRACT_HOLDER');

    const byRoomRes = await fetch(
      `${baseUrl}/api/v1/properties/${propertyAId}/residence-report?roomIds=${roomP101Id}`,
      { headers: { Authorization: `Bearer ${token}` } },
    );
    assert.equal(byRoomRes.status, 200);
    const byRoomBody = (await byRoomRes.json()) as ResidenceReportResponseDTO;
    assert.equal(byRoomBody.residents.length, 2);

    const recentRes = await fetch(
      `${baseUrl}/api/v1/properties/${propertyAId}/residence-report?newResidentsWithinDays=5`,
      { headers: { Authorization: `Bearer ${token}` } },
    );
    assert.equal(recentRes.status, 200);
    const recentBody = (await recentRes.json()) as ResidenceReportResponseDTO;
    assert.deepEqual(
      recentBody.residents.map((r) => r.userId),
      [coResident3Id],
    );

    const missingFilteredRes = await fetch(
      `${baseUrl}/api/v1/properties/${propertyAId}/residence-report?onlyMissingData=true&residentUserIds=${holder1Id},${coResident1Id}`,
      { headers: { Authorization: `Bearer ${token}` } },
    );
    assert.equal(missingFilteredRes.status, 200);
    const missingFilteredBody = (await missingFilteredRes.json()) as ResidenceReportResponseDTO;
    assert.equal(missingFilteredBody.filters.onlyMissingData, true);
    assert.deepEqual(missingFilteredBody.filters.residentUserIds, [holder1Id, coResident1Id]);
    assert.equal(missingFilteredBody.residents.length, 2);
    assert.ok(missingFilteredBody.residents.every((r) => r.userId === coResident1Id));
    assert.equal(missingFilteredBody.summary.totalRecords, 2);
    assert.equal(missingFilteredBody.summary.totalResidents, 1);
    assert.equal(missingFilteredBody.summary.completeCount, 0);
    assert.equal(missingFilteredBody.summary.missingCount, 1);
    assert.equal(missingFilteredBody.missingRequiredData.incompleteResidents.length, 1);
    assert.equal(missingFilteredBody.missingRequiredData.incompleteResidents[0].userId, coResident1Id);
  });

  test('POST /export xuất CSV & XLSX (ExcelJS round-trip) thực tế từ DB và ghi AuditLog không lộ CCCD', async () => {
    const token = signAccessToken(landlordAId);

    const csvRes = await fetch(
      `${baseUrl}/api/v1/properties/${propertyAId}/residence-report/export`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ format: 'CSV' }),
      },
    );

    assert.equal(csvRes.status, 200);
    assert.equal(csvRes.headers.get('x-export-row-count'), '4');
    assert.equal(csvRes.headers.get('x-export-missing-count'), '2');
    const csvBuf = Buffer.from(await csvRes.arrayBuffer());
    assert.deepEqual([...csvBuf.subarray(0, 3)], [0xef, 0xbb, 0xbf]);

    const csvText = csvBuf.subarray(3).toString('utf8');
    assert.ok(csvText.includes('15/05/2000'));
    assert.ok(csvText.includes("'+84 Lê Lợi, Phường Bến Thành, Q.1, TP.HCM"));

    const xlsxRes = await fetch(
      `${baseUrl}/api/v1/properties/${propertyAId}/residence-report/export`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ format: 'XLSX', roomIds: [roomP101Id] }),
      },
    );

    assert.equal(xlsxRes.status, 200);
    assert.equal(xlsxRes.headers.get('x-export-row-count'), '2');
    assert.equal(xlsxRes.headers.get('x-export-missing-count'), '1');
    const xlsxBuf = Buffer.from(await xlsxRes.arrayBuffer());

    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(xlsxBuf as unknown as Parameters<typeof workbook.xlsx.load>[0]);
    const sheet = workbook.getWorksheet('Danh sách tạm trú');
    assert.ok(sheet);
    const row2 = sheet.getRow(2);
    assert.equal(row2.getCell(5).value, '15/05/2000');
    assert.equal(row2.getCell(6).value, '079201012345');
    assert.equal(row2.getCell(6).numFmt, '@');
    assert.equal(row2.getCell(9).value, "'+84 Lê Lợi, Phường Bến Thành, Q.1, TP.HCM");

    const exportLogs = await prisma.auditLog.findMany({
      where: {
        entityType: 'PROPERTY',
        entityId: propertyAId,
        action: 'RESIDENCE_REPORT_EXPORTED',
      },
    });
    assert.equal(exportLogs.length, 2);
    assert.equal(JSON.stringify(exportLogs).includes('079201012345'), false);
  });

  test('POST /remind gửi 1 Notification/người, chặn user ngoài khu/leftAt và bỏ qua người đủ hồ sơ', async () => {
    const token = signAccessToken(landlordAId);

    const allRes = await fetch(
      `${baseUrl}/api/v1/properties/${propertyAId}/residence-report/remind`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({}),
      },
    );

    assert.equal(allRes.status, 200);
    const allBody = (await allRes.json()) as RemindResidenceInfoResponseDTO;
    assert.equal(allBody.sentCount, 2);
    assert.equal(allBody.skippedCompleteCount, 0);

    const dbNotifications = await prisma.notification.findMany({
      where: {
        recipientId: { in: [coResident1Id, coResident3Id] },
        eventType: NOTIFICATION_EVENT_TYPE.RESIDENCE_INFO_REMINDER,
      },
    });
    assert.equal(dbNotifications.length, 2);

    const co1Notif = dbNotifications.find((n) => n.recipientId === coResident1Id);
    assert.ok(co1Notif);
    const co1Payload = co1Notif.payload as { metadata: { roomCodes: string[] } };
    assert.deepEqual(co1Payload.metadata.roomCodes, ['P.101', 'P.102']);

    const remindLogs = await prisma.auditLog.findMany({
      where: {
        entityType: 'PROPERTY',
        entityId: propertyAId,
        action: 'RESIDENCE_REMINDER_SENT',
      },
    });
    assert.equal(remindLogs.length, 1);

    // Chặn user ngoài khu trọ, người đã rời phòng, và user chỉ có hợp đồng TERMINATED/DRAFT cùng khu trọ
    for (const invalidId of [tenantBId, coResident2LeftId, terminatedTenantId, draftTenantId]) {
      const badRes = await fetch(
        `${baseUrl}/api/v1/properties/${propertyAId}/residence-report/remind`,
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ residentUserIds: [coResident1Id, invalidId] }),
        },
      );
      assert.equal(badRes.status, 400);
      const badBody = (await badRes.json()) as { code: string };
      assert.equal(badBody.code, 'INVALID_RESIDENT_RECIPIENTS');
    }

    const afterInvalidCount = await prisma.notification.count({
      where: {
        recipientId: {
          in: [
            coResident1Id,
            coResident3Id,
            tenantBId,
            coResident2LeftId,
            terminatedTenantId,
            draftTenantId,
          ],
        },
      },
    });
    assert.equal(afterInvalidCount, 2);

    // Tự động bỏ qua người đã đủ hồ sơ
    const mixedRes = await fetch(
      `${baseUrl}/api/v1/properties/${propertyAId}/residence-report/remind`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ residentUserIds: [holder1Id, coResident1Id] }),
      },
    );
    assert.equal(mixedRes.status, 200);
    const mixedBody = (await mixedRes.json()) as RemindResidenceInfoResponseDTO;
    assert.equal(mixedBody.sentCount, 1);
    assert.equal(mixedBody.skippedCompleteCount, 1);
    assert.deepEqual(mixedBody.skippedCompleteUserIds, [holder1Id]);
  });

  test('Anti-IDOR: Chủ trọ B và UUID không tồn tại đều trả 404 PROPERTY_NOT_FOUND trên cả 3 endpoints', async () => {
    const tokenB = signAccessToken(landlordBId);
    const tokenA = signAccessToken(landlordAId);
    const missingPropertyId = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';

    const calls: Array<{ token: string; propertyId: string; method: string; path: string; body?: string }> = [
      { token: tokenB, propertyId: propertyAId, method: 'GET', path: '' },
      { token: tokenB, propertyId: propertyAId, method: 'POST', path: '/export', body: '{}' },
      { token: tokenB, propertyId: propertyAId, method: 'POST', path: '/remind', body: '{}' },
      { token: tokenA, propertyId: missingPropertyId, method: 'GET', path: '' },
      { token: tokenA, propertyId: propertyBId, method: 'GET', path: '' },
    ];

    for (const c of calls) {
      const res = await fetch(
        `${baseUrl}/api/v1/properties/${c.propertyId}/residence-report${c.path}`,
        {
          method: c.method,
          headers: {
            Authorization: `Bearer ${c.token}`,
            'Content-Type': 'application/json',
          },
          body: c.body,
        },
      );
      assert.equal(res.status, 404);
      const json = (await res.json()) as { code: string };
      assert.equal(json.code, 'PROPERTY_NOT_FOUND');
    }
  });
});
