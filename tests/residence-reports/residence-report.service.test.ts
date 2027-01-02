import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, test } from 'node:test';
import { Prisma } from '@prisma/client';
import ExcelJS from 'exceljs';
import { prisma } from '../../src/infrastructure/database/prisma';
import { CONTRACT_STATUS, NOTIFICATION_EVENT_TYPE } from '../../src/common/constants/phase3-status';
import { ApiError } from '../../src/common/errors/api-error';
import type { CurrentUser } from '../../src/common/middleware/require-role';
import { ResidenceReportRepository } from '../../src/modules/residence-reports/residence-report.repository';
import {
  detectMissingRequiredFields,
  ResidenceReportService,
  toVietnamCalendarDate,
} from '../../src/modules/residence-reports/residence-report.service';
import type {
  OwnedPropertyRow,
  ResidenceContractRow,
  ResidenceUserRow,
} from '../../src/modules/residence-reports/residence-report.types';

const PROPERTY_ID = '11111111-2222-4333-8444-555555555555';
const LANDLORD_ID = '22222222-3333-4444-8555-666666666666';
const ROOM_101_ID = '33333333-4444-4555-8666-777777777771';
const ROOM_102_ID = '33333333-4444-4555-8666-777777777772';
const ROOM_2_ID = '33333333-4444-4555-8666-777777777773';
const ROOM_10_ID = '33333333-4444-4555-8666-777777777774';

const USER_1_ID = '44444444-5555-4666-8777-888888888881';
const USER_2_ID = '44444444-5555-4666-8777-888888888882';
const USER_3_ID = '44444444-5555-4666-8777-888888888883';
const OUTSIDER_USER_ID = '99999999-aaaa-4bbb-8ccc-dddddddddddd';

const currentLandlord: CurrentUser = {
  id: LANDLORD_ID,
  role: 'LANDLORD',
  accountStatus: 'ACTIVE',
  fullName: 'Chủ trọ A',
};

const ownedProperty: OwnedPropertyRow = {
  id: PROPERTY_ID,
  name: 'Nhà trọ Hoa Mai',
  address: '123 Đường D1, TP. Thủ Đức',
};

function makeUser(overrides: Partial<ResidenceUserRow> = {}): ResidenceUserRow {
  return {
    id: USER_1_ID,
    fullName: 'Nguyễn Văn An',
    phone: '0901234567',
    dateOfBirth: new Date('2001-05-15T00:00:00.000Z'),
    address: '123 Lê Lợi, Q.1, TP.HCM',
    idCardNumber: '079201012345',
    idCardIssuedDate: new Date('2022-08-10T00:00:00.000Z'),
    idCardIssuedPlace: 'Cục Cảnh sát QLHC về TTXH',
    ...overrides,
  };
}

const undoList: Array<() => void> = [];
afterEach(() => {
  while (undoList.length > 0) {
    undoList.pop()!();
  }
});

function stubRepo<K extends keyof typeof ResidenceReportRepository>(
  method: K,
  impl: (typeof ResidenceReportRepository)[K],
) {
  const original = ResidenceReportRepository[method];
  ResidenceReportRepository[method] = impl;
  undoList.push(() => {
    ResidenceReportRepository[method] = original;
  });
}

describe('Residence Report Service & Architecture Guard', () => {
  test('Static architecture guard: residence-report.service.ts không import prisma hoặc gọi prisma.', () => {
    const servicePath = path.resolve(
      __dirname,
      '../../src/modules/residence-reports/residence-report.service.ts',
    );
    const source = fs.readFileSync(servicePath, 'utf8');
    assert.equal(source.includes('infrastructure/database/prisma'), false);
    assert.equal(/\bprisma\./.test(source), false);
  });

  test('detectMissingRequiredFields phát hiện chính xác 5 trường và chuỗi toàn khoảng trắng', () => {
    const allNull = makeUser({
      idCardNumber: null,
      idCardIssuedDate: null,
      idCardIssuedPlace: null,
      dateOfBirth: null,
      address: null,
    });
    assert.deepEqual(detectMissingRequiredFields(allNull), [
      'idCardNumber',
      'idCardIssuedDate',
      'idCardIssuedPlace',
      'dateOfBirth',
      'address',
    ]);

    const whitespaceOnly = makeUser({
      idCardNumber: '   ',
      idCardIssuedPlace: '',
      address: '\t  ',
    });
    assert.deepEqual(detectMissingRequiredFields(whitespaceOnly), [
      'idCardNumber',
      'idCardIssuedPlace',
      'address',
    ]);

    assert.deepEqual(detectMissingRequiredFields(makeUser()), []);
  });

  test('toVietnamCalendarDate và lọc newResidentsWithinDays chính xác tại biên UTC+7', async () => {
    assert.deepEqual(toVietnamCalendarDate(new Date('2026-11-27T00:00:00.000Z'), true).isoDate, '2026-11-27');
    assert.deepEqual(toVietnamCalendarDate(new Date('2026-11-26T17:00:00.000Z'), false).isoDate, '2026-11-27');
    assert.deepEqual(toVietnamCalendarDate(new Date('2026-11-26T16:59:59.999Z'), false).isoDate, '2026-11-26');

    const now = new Date('2026-12-03T17:00:00.000Z'); // 2026-12-04 00:00 +07:00
    const userKeepCo = makeUser({ id: USER_1_ID, fullName: 'Cư dân Đúng Biên' });
    const userDropCo = makeUser({ id: USER_2_ID, fullName: 'Cư dân Ngoài Biên' });
    const userKeepDateOnly = makeUser({ id: USER_3_ID, fullName: 'Chủ HĐ DateOnly' });
    const userKeepActivatedHolder = makeUser({
      id: '44444444-5555-4666-8777-888888888884',
      fullName: 'Chủ HĐ ActivatedAt Đúng Biên',
    });
    const userDropActivatedHolder = makeUser({
      id: '44444444-5555-4666-8777-888888888885',
      fullName: 'Chủ HĐ ActivatedAt Ngoài Biên',
    });

    const contracts: ResidenceContractRow[] = [
      {
        id: 'c1',
        status: CONTRACT_STATUS.ACTIVE,
        startDate: new Date('2026-11-27T00:00:00.000Z'),
        activatedAt: null,
        room: { id: ROOM_101_ID, roomCode: 'P.101' },
        tenant: userKeepDateOnly,
        contractResidents: [
          {
            userId: USER_1_ID,
            joinedAt: new Date('2026-11-26T17:00:00.000Z'), // 2026-11-27 00:00 +07:00 -> giữ
            user: userKeepCo,
          },
          {
            userId: USER_2_ID,
            joinedAt: new Date('2026-11-26T16:59:59.999Z'), // 2026-11-26 23:59:59 +07:00 -> loại
            user: userDropCo,
          },
        ],
      },
      {
        id: 'c2-activated-keep',
        status: CONTRACT_STATUS.ACTIVE,
        // startDate cũ hơn cutoff nhưng activatedAt nằm đúng biên 00:00+07:00 -> ưu tiên activatedAt và GIỮ
        startDate: new Date('2026-11-20T00:00:00.000Z'),
        activatedAt: new Date('2026-11-26T17:00:00.000Z'), // 2026-11-27 00:00 +07:00 -> giữ
        room: { id: ROOM_102_ID, roomCode: 'P.102' },
        tenant: userKeepActivatedHolder,
        contractResidents: [],
      },
      {
        id: 'c3-activated-drop',
        status: CONTRACT_STATUS.ACTIVE,
        // startDate nằm trong cutoff nhưng activatedAt ở 23:59:59.999+07:00 hôm trước -> ưu tiên activatedAt và LOẠI
        startDate: new Date('2026-11-27T00:00:00.000Z'),
        activatedAt: new Date('2026-11-26T16:59:59.999Z'), // 2026-11-26 23:59:59.999 +07:00 -> loại
        room: { id: ROOM_2_ID, roomCode: 'P.2' },
        tenant: userDropActivatedHolder,
        contractResidents: [],
      },
    ];

    stubRepo('findOwnedProperty', async () => ownedProperty);
    stubRepo('findActiveContractsWithResidents', async () => contracts);
    stubRepo('recordViewAuditLog', async () => {});

    const report = await ResidenceReportService.getResidenceReport(
      PROPERTY_ID,
      { newResidentsWithinDays: 7, onlyMissingData: false },
      currentLandlord,
      now,
    );

    assert.equal(report.residents.length, 3);
    assert.deepEqual(
      report.residents.map((r) => ({ userId: r.userId, moveInDate: r.moveInDate })),
      [
        { userId: USER_3_ID, moveInDate: '2026-11-27' },
        { userId: USER_1_ID, moveInDate: '2026-11-27' },
        { userId: userKeepActivatedHolder.id, moveInDate: '2026-11-27' },
      ],
    );
  });

  test('Khử trùng lặp 2 tầng (Q3) giữa nhiều phòng và trong cùng 1 phòng + sắp xếp xác định', async () => {
    const multiRoomUser = makeUser({
      id: USER_1_ID,
      fullName: 'Trần Thị Bình',
      idCardNumber: null,
      idCardIssuedDate: null,
      idCardIssuedPlace: null,
    });
    const holderP101 = makeUser({
      id: USER_2_ID,
      fullName: 'Nguyễn Văn An',
    });
    const coRoom10 = makeUser({
      id: USER_3_ID,
      fullName: 'Lê Hoàng Cường',
    });

    const contracts: ResidenceContractRow[] = [
      {
        id: 'c-10',
        status: CONTRACT_STATUS.ACTIVE,
        startDate: new Date('2026-11-01T00:00:00.000Z'),
        activatedAt: new Date('2026-11-01T02:00:00.000Z'),
        room: { id: ROOM_10_ID, roomCode: 'P.10' },
        tenant: coRoom10,
        contractResidents: [
          // Defensive guard: tenant vô tình có trong contractResidents cùng phòng
          {
            userId: USER_3_ID,
            joinedAt: new Date('2026-11-01T03:00:00.000Z'),
            user: coRoom10,
          },
        ],
      },
      {
        id: 'c-102',
        status: CONTRACT_STATUS.LIQUIDATING,
        startDate: new Date('2026-11-05T00:00:00.000Z'),
        activatedAt: new Date('2026-11-05T02:00:00.000Z'),
        room: { id: ROOM_102_ID, roomCode: 'P.102' },
        tenant: multiRoomUser,
        contractResidents: [],
      },
      {
        id: 'c-101',
        status: CONTRACT_STATUS.ACTIVE,
        startDate: new Date('2026-11-02T00:00:00.000Z'),
        activatedAt: new Date('2026-11-02T02:00:00.000Z'),
        room: { id: ROOM_101_ID, roomCode: 'P.101' },
        tenant: holderP101,
        contractResidents: [
          {
            userId: USER_1_ID,
            joinedAt: new Date('2026-11-03T02:00:00.000Z'),
            user: multiRoomUser,
          },
        ],
      },
      {
        id: 'c-2',
        status: CONTRACT_STATUS.ACTIVE,
        startDate: new Date('2026-11-01T00:00:00.000Z'),
        activatedAt: new Date('2026-11-01T02:00:00.000Z'),
        room: { id: ROOM_2_ID, roomCode: 'P.2' },
        tenant: holderP101,
        contractResidents: [],
      },
    ];

    stubRepo('findOwnedProperty', async () => ownedProperty);
    stubRepo('findActiveContractsWithResidents', async () => contracts);

    const fakeTx = { __txMarker: true } as unknown as Parameters<
      Parameters<typeof ResidenceReportRepository.withTransaction>[0]
    >[0];
    let capturedNotifications: unknown[] = [];
    let capturedAudit: unknown = null;
    stubRepo('withTransaction', async (fn) => fn(fakeTx));
    stubRepo('createReminderNotificationsInTx', async (tx, notifications) => {
      assert.equal(tx, fakeTx);
      capturedNotifications = [...notifications];
      return notifications.length;
    });
    stubRepo('recordReminderAuditInTx', async (tx, params) => {
      assert.equal(tx, fakeTx);
      capturedAudit = params;
    });
    stubRepo('recordViewAuditLog', async () => {});

    const report = await ResidenceReportService.getResidenceReport(
      PROPERTY_ID,
      { onlyMissingData: false },
      currentLandlord,
    );

    // P.2 -> P.10 -> P.101 (CONTRACT_HOLDER -> CO_RESIDENT) -> P.102 (CONTRACT_HOLDER)
    assert.deepEqual(
      report.residents.map((r) => `${r.roomCode}:${r.residentRole}:${r.userId}`),
      [
        `P.2:CONTRACT_HOLDER:${USER_2_ID}`,
        `P.10:CONTRACT_HOLDER:${USER_3_ID}`,
        `P.101:CONTRACT_HOLDER:${USER_2_ID}`,
        `P.101:CO_RESIDENT:${USER_1_ID}`,
        `P.102:CONTRACT_HOLDER:${USER_1_ID}`,
      ],
    );

    assert.equal(report.summary.totalRecords, 5);
    assert.equal(report.summary.totalResidents, 3);
    assert.equal(report.summary.completeCount, 2);
    assert.equal(report.summary.missingCount, 1);
    assert.equal(report.summary.missingFieldBreakdown.idCardNumber, 1);
    assert.equal(report.summary.missingFieldBreakdown.dateOfBirth, 0);

    assert.equal(report.missingRequiredData.missingCount, 1);
    assert.equal(report.missingRequiredData.incompleteResidents.length, 1);
    assert.deepEqual(report.missingRequiredData.incompleteResidents[0], {
      userId: USER_1_ID,
      roomId: ROOM_101_ID,
      roomCode: 'P.101',
      roomCodes: ['P.101', 'P.102'],
      residentRole: 'CONTRACT_HOLDER',
      fullName: 'Trần Thị Bình',
      phone: '0901234567',
      missingFields: ['idCardNumber', 'idCardIssuedDate', 'idCardIssuedPlace'],
    });

    const remindRes = await ResidenceReportService.remindMissingResidenceInfo(
      PROPERTY_ID,
      {},
      currentLandlord,
    );
    assert.equal(remindRes.sentCount, 1);
    assert.equal(capturedNotifications.length, 1);
    assert.deepEqual(capturedAudit, {
      actorId: LANDLORD_ID,
      propertyId: PROPERTY_ID,
      sentCount: 1,
      recipientIds: [USER_1_ID],
      skippedCompleteCount: 0,
    });
    assert.deepEqual(remindRes.notifiedResidents[0].roomCodes, ['P.101', 'P.102']);
    const firstNotif = capturedNotifications[0] as {
      eventType: string;
      payload: { content: string; actionUrl: string; metadata: { roomCodes: string[]; updateEndpoint: string } };
    };
    assert.equal(firstNotif.eventType, NOTIFICATION_EVENT_TYPE.RESIDENCE_INFO_REMINDER);
    assert.equal(firstNotif.payload.actionUrl, '/profile');
    assert.equal(firstNotif.payload.metadata.updateEndpoint, 'PUT /api/v1/users/me');
    assert.deepEqual(firstNotif.payload.metadata.roomCodes, ['P.101', 'P.102']);
    assert.ok(firstNotif.payload.content.includes('P.101, P.102'));
  });

  test('getResidenceReport Anti-IDOR 404 PROPERTY_NOT_FOUND và onlyMissingData = true', async () => {
    stubRepo('findOwnedProperty', async () => null);
    await assert.rejects(
      () =>
        ResidenceReportService.getResidenceReport(
          PROPERTY_ID,
          { onlyMissingData: false },
          currentLandlord,
        ),
      (error: unknown) =>
        error instanceof ApiError && error.statusCode === 404 && error.code === 'PROPERTY_NOT_FOUND',
    );

    const completeUser = makeUser({ id: USER_1_ID });
    const incompleteUser = makeUser({ id: USER_2_ID, address: null });
    stubRepo('findOwnedProperty', async () => ownedProperty);
    stubRepo('findActiveContractsWithResidents', async () => [
      {
        id: 'c-1',
        status: CONTRACT_STATUS.ACTIVE,
        startDate: new Date('2026-11-01T00:00:00.000Z'),
        activatedAt: null,
        room: { id: ROOM_101_ID, roomCode: 'P.101' },
        tenant: completeUser,
        contractResidents: [
          { userId: USER_2_ID, joinedAt: new Date('2026-11-02T00:00:00.000Z'), user: incompleteUser },
        ],
      },
    ]);
    stubRepo('recordViewAuditLog', async () => {});

    const onlyMissing = await ResidenceReportService.getResidenceReport(
      PROPERTY_ID,
      { onlyMissingData: true },
      currentLandlord,
    );
    assert.equal(onlyMissing.residents.length, 1);
    assert.equal(onlyMissing.residents[0].userId, USER_2_ID);
    assert.equal(onlyMissing.summary.totalRecords, 1);
    assert.equal(onlyMissing.summary.missingCount, 1);
  });

  test('exportResidenceReport xuất CSV & XLSX và ghi AuditLog không chứa PII CCCD', async () => {
    const holder = makeUser({ id: USER_1_ID, idCardNumber: '079201012345' });
    const coRes = makeUser({ id: USER_2_ID, idCardNumber: null });

    stubRepo('findOwnedProperty', async () => ownedProperty);
    stubRepo('findActiveContractsWithResidents', async () => [
      {
        id: 'c-1',
        status: CONTRACT_STATUS.ACTIVE,
        startDate: new Date('2026-11-01T00:00:00.000Z'),
        activatedAt: null,
        room: { id: ROOM_101_ID, roomCode: 'P.101' },
        tenant: holder,
        contractResidents: [
          { userId: USER_2_ID, joinedAt: new Date('2026-11-02T00:00:00.000Z'), user: coRes },
        ],
      },
    ]);

    const auditCalls: unknown[] = [];
    stubRepo('recordExportAuditLog', async (params) => {
      auditCalls.push(params);
    });

    const csvResult = await ResidenceReportService.exportResidenceReport(
      PROPERTY_ID,
      { format: 'CSV' },
      currentLandlord,
      new Date('2026-12-03T10:00:00.000Z'),
    );
    assert.equal(csvResult.contentType, 'text/csv; charset=utf-8');
    assert.equal(csvResult.rowCount, 2);
    assert.equal(csvResult.missingCount, 1);
    assert.deepEqual([...csvResult.buffer.subarray(0, 3)], [0xef, 0xbb, 0xbf]);

    const xlsxResult = await ResidenceReportService.exportResidenceReport(
      PROPERTY_ID,
      { format: 'XLSX' },
      currentLandlord,
      new Date('2026-12-03T10:00:00.000Z'),
    );
    assert.equal(
      xlsxResult.contentType,
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    );
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(xlsxResult.buffer as unknown as Parameters<typeof wb.xlsx.load>[0]);
    assert.ok(wb.getWorksheet('Danh sách tạm trú'));

    assert.equal(auditCalls.length, 2);
    assert.equal(JSON.stringify(auditCalls).includes('079201012345'), false);
  });

  test('remindMissingResidenceInfo chặn user ngoài khu trọ, bỏ qua người đủ hồ sơ và xử lý khi 0 người thiếu', async () => {
    const completeUser = makeUser({ id: USER_1_ID });
    const incompleteUser = makeUser({ id: USER_2_ID, dateOfBirth: null });

    stubRepo('findOwnedProperty', async () => ownedProperty);
    stubRepo('findActiveContractsWithResidents', async () => [
      {
        id: 'c-1',
        status: CONTRACT_STATUS.ACTIVE,
        startDate: new Date('2026-11-01T00:00:00.000Z'),
        activatedAt: null,
        room: { id: ROOM_101_ID, roomCode: 'P.101' },
        tenant: completeUser,
        contractResidents: [
          { userId: USER_2_ID, joinedAt: new Date('2026-11-02T00:00:00.000Z'), user: incompleteUser },
        ],
      },
    ]);

    const fakeTx = { __txMarker: true } as unknown as Parameters<
      Parameters<typeof ResidenceReportRepository.withTransaction>[0]
    >[0];
    let txCalls = 0;
    let notifCalls = 0;
    let auditCalls = 0;
    stubRepo('withTransaction', async (fn) => {
      txCalls += 1;
      return fn(fakeTx);
    });
    stubRepo('createReminderNotificationsInTx', async (tx, notifications) => {
      assert.equal(tx, fakeTx);
      notifCalls += 1;
      return notifications.length;
    });
    stubRepo('recordReminderAuditInTx', async (tx) => {
      assert.equal(tx, fakeTx);
      auditCalls += 1;
    });

    await assert.rejects(
      () =>
        ResidenceReportService.remindMissingResidenceInfo(
          PROPERTY_ID,
          { residentUserIds: [USER_2_ID, OUTSIDER_USER_ID] },
          currentLandlord,
        ),
      (error: unknown) =>
        error instanceof ApiError &&
        error.statusCode === 400 &&
        error.code === 'INVALID_RESIDENT_RECIPIENTS',
    );
    assert.equal(txCalls, 0);
    assert.equal(notifCalls, 0);
    assert.equal(auditCalls, 0);

    const mixedResult = await ResidenceReportService.remindMissingResidenceInfo(
      PROPERTY_ID,
      { residentUserIds: [USER_1_ID, USER_2_ID], customMessage: 'Cập nhật sớm nhé' },
      currentLandlord,
    );
    assert.equal(mixedResult.sentCount, 1);
    assert.equal(mixedResult.skippedCompleteCount, 1);
    assert.deepEqual(mixedResult.skippedCompleteUserIds, [USER_1_ID]);
    assert.equal(txCalls, 1);
    assert.equal(notifCalls, 1);
    assert.equal(auditCalls, 1);

    const onlyCompleteResult = await ResidenceReportService.remindMissingResidenceInfo(
      PROPERTY_ID,
      { residentUserIds: [USER_1_ID] },
      currentLandlord,
    );
    assert.equal(onlyCompleteResult.sentCount, 0);
    assert.equal(onlyCompleteResult.skippedCompleteCount, 1);
    assert.equal(txCalls, 1);
    assert.equal(notifCalls, 1);
    assert.equal(auditCalls, 1);
  });

  test('getResidenceReport ghi AuditLog RESIDENCE_REPORT_VIEWED mỗi lần gọi (không dedupe) và không chứa PII', async () => {
    const holder = makeUser({ id: USER_1_ID, idCardNumber: '079201012345' });
    const coRes = makeUser({ id: USER_2_ID, idCardNumber: null });

    stubRepo('findOwnedProperty', async () => ownedProperty);
    stubRepo('findActiveContractsWithResidents', async () => [
      {
        id: 'c-1',
        status: CONTRACT_STATUS.ACTIVE,
        startDate: new Date('2026-11-20T00:00:00.000Z'),
        activatedAt: null,
        room: { id: ROOM_101_ID, roomCode: 'P.101' },
        tenant: holder,
        contractResidents: [
          { userId: USER_2_ID, joinedAt: new Date('2026-11-21T00:00:00.000Z'), user: coRes },
        ],
      },
    ]);

    const auditCreateCalls: Array<{ data: Record<string, unknown> }> = [];
    const originalCreate = prisma.auditLog.create;
    prisma.auditLog.create = (async (args: { data: Record<string, unknown> }) => {
      auditCreateCalls.push(args);
      return args as unknown;
    }) as unknown as typeof prisma.auditLog.create;
    undoList.push(() => {
      prisma.auditLog.create = originalCreate;
    });

    const query = {
      roomIds: [ROOM_101_ID],
      residentUserIds: undefined,
      newResidentsWithinDays: 30,
      onlyMissingData: false,
    };
    const now = new Date('2026-12-03T10:00:00.000Z');

    await ResidenceReportService.getResidenceReport(PROPERTY_ID, query, currentLandlord, now);
    await ResidenceReportService.getResidenceReport(PROPERTY_ID, query, currentLandlord, now);

    assert.equal(auditCreateCalls.length, 2);
    const forbiddenPiiKeys = [
      'idCardNumber',
      'idCardIssuedDate',
      'idCardIssuedPlace',
      'dateOfBirth',
      'phone',
      'fullName',
      'address',
    ];
    for (const call of auditCreateCalls) {
      assert.equal(call.data.actorId, LANDLORD_ID);
      assert.equal(call.data.entityType, 'PROPERTY');
      assert.equal(call.data.entityId, PROPERTY_ID);
      assert.equal(call.data.action, 'RESIDENCE_REPORT_VIEWED');
      assert.equal(call.data.oldData, Prisma.JsonNull);
      assert.deepEqual(call.data.newData, {
        propertyId: PROPERTY_ID,
        rowCount: 2,
        missingCount: 1,
        filters: {
          roomIds: [ROOM_101_ID],
          residentUserIds: null,
          newResidentsWithinDays: 30,
        },
      });
      const serialized = JSON.stringify(call.data.newData);
      for (const piiKey of forbiddenPiiKeys) {
        assert.equal(
          serialized.includes(`"${piiKey}"`),
          false,
          `AuditLog newData must not include PII key ${piiKey}`,
        );
      }
      assert.equal(serialized.includes('079201012345'), false);
    }
  });

  test('getResidenceReport rejects fail-closed when audit log persistence (recordViewAuditLog -> prisma.auditLog.create) fails', async () => {
    const holder = makeUser({ id: USER_1_ID });
    stubRepo('findOwnedProperty', async () => ownedProperty);
    stubRepo('findActiveContractsWithResidents', async () => [
      {
        id: 'c-1',
        status: CONTRACT_STATUS.ACTIVE,
        startDate: new Date('2026-11-01T00:00:00.000Z'),
        activatedAt: null,
        room: { id: ROOM_101_ID, roomCode: 'P.101' },
        tenant: holder,
        contractResidents: [],
      },
    ]);

    const auditError = new Error('AUDIT_DB_UNAVAILABLE');
    const originalCreate = prisma.auditLog.create;
    prisma.auditLog.create = (async () => {
      throw auditError;
    }) as unknown as typeof prisma.auditLog.create;
    undoList.push(() => {
      prisma.auditLog.create = originalCreate;
    });

    await assert.rejects(
      () =>
        ResidenceReportService.getResidenceReport(
          PROPERTY_ID,
          { onlyMissingData: false },
          currentLandlord,
          new Date('2026-12-03T10:00:00.000Z'),
        ),
      (err: unknown) => err === auditError,
    );
  });
});
