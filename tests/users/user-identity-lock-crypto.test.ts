import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, test } from 'node:test';
import { app } from '../../src/app';
import {
  CONTRACT_STATUS,
  LANDLORD_APPLICATION_STATUS,
} from '../../src/common/constants/phase3-status';
import { ApiError } from '../../src/common/errors/api-error';
import type { CurrentUser } from '../../src/common/middleware/require-role';
import {
  computeIdCardBlindIndex,
  decryptIdCardNumber,
  encryptIdCardNumber,
} from '../../src/common/utils/pii-crypto.util';
import { prisma } from '../../src/infrastructure/database/prisma';
import { AdminRepository } from '../../src/modules/admin/admin.repository';
import { AdminService } from '../../src/modules/admin/admin.service';
import type { AdminUserRow } from '../../src/modules/admin/admin.types';
import { signAccessToken } from '../../src/modules/auth/auth.security';
import { ResidenceReportRepository } from '../../src/modules/residence-reports/residence-report.repository';
import { ResidenceReportService } from '../../src/modules/residence-reports/residence-report.service';
import type {
  OwnedPropertyRow,
  ResidenceContractRow,
} from '../../src/modules/residence-reports/residence-report.types';
import { UsersRepository } from '../../src/modules/users/users.repository';
import { getCurrentUser, updateCurrentUser } from '../../src/modules/users/users.service';

process.env.JWT_SECRET = 'test-secret-must-have-at-least-thirty-two-bytes';

const USER_ID = '550e8400-e29b-41d4-a716-446655440000';
const LANDLORD_ID = '22222222-3333-4444-8555-666666666666';
const PROPERTY_ID = '11111111-2222-4333-8444-555555555555';
const ROOM_ID = '33333333-4444-4555-8666-777777777771';
const TEST_ID_CARD = '079204001234';
const TEST_ID_CARD_ALT = '079204009876';

const undo: Array<() => void> = [];
let prevEncKey: string | undefined;
let prevHmacKey: string | undefined;

beforeEach(() => {
  prevEncKey = process.env.PII_ENCRYPTION_KEY;
  prevHmacKey = process.env.PII_HMAC_KEY;
  process.env.PII_ENCRYPTION_KEY = crypto.randomBytes(32).toString('hex');
  process.env.PII_HMAC_KEY = crypto.randomBytes(32).toString('hex');
});

afterEach(() => {
  while (undo.length > 0) {
    undo.pop()!();
  }
  if (prevEncKey === undefined) {
    delete process.env.PII_ENCRYPTION_KEY;
  } else {
    process.env.PII_ENCRYPTION_KEY = prevEncKey;
  }
  if (prevHmacKey === undefined) {
    delete process.env.PII_HMAC_KEY;
  } else {
    process.env.PII_HMAC_KEY = prevHmacKey;
  }
});

function stub(delegate: any, name: string, implementation: (...args: any[]) => any) {
  const original = delegate[name];
  delegate[name] = implementation;
  undo.push(() => {
    delegate[name] = original;
  });
}

interface SnapshotOptions {
  fullName?: string;
  dateOfBirth?: Date | string | null;
  idCardNumber?: string | null;
  idCardNumberHash?: string | null;
  idCardIssuedDate?: Date | string | null;
  idCardIssuedPlace?: string | null;
  accountStatus?: string;
  landlordAppCount?: number;
  contractCount?: number;
  residentCount?: number;
}

function makeTxHarness(options: SnapshotOptions = {}) {
  const state = {
    fullName: options.fullName ?? 'Nguyễn Văn An',
    dateOfBirth:
      options.dateOfBirth !== undefined
        ? options.dateOfBirth
        : new Date('2000-05-15T00:00:00.000Z'),
    idCardNumber: options.idCardNumber ?? null,
    idCardNumberHash: options.idCardNumberHash ?? null,
    idCardIssuedDate:
      options.idCardIssuedDate !== undefined
        ? options.idCardIssuedDate
        : new Date('2021-05-10T00:00:00.000Z'),
    idCardIssuedPlace:
      options.idCardIssuedPlace !== undefined
        ? options.idCardIssuedPlace
        : 'Cục CSQLHC về TTXH',
    accountStatus: options.accountStatus ?? 'ACTIVE',
  };

  let capturedUpdateData: Record<string, unknown> | undefined;
  let capturedAuditEntries: Array<Record<string, unknown>> = [];
  let lockChecks = {
    landlordArgs: [] as Array<unknown>,
    contractArgs: [] as Array<unknown>,
    residentArgs: [] as Array<unknown>,
  };

  const txClient = {
    $queryRaw: async () => [
      {
        id: USER_ID,
        account_status: state.accountStatus,
        full_name: state.fullName,
        date_of_birth: state.dateOfBirth,
        id_card_number: state.idCardNumber,
        id_card_number_hash: state.idCardNumberHash,
        id_card_issued_date: state.idCardIssuedDate,
        id_card_issued_place: state.idCardIssuedPlace,
      },
    ],
    landlordApplication: {
      count: async (args: unknown) => {
        lockChecks.landlordArgs.push(args);
        return options.landlordAppCount ?? 0;
      },
    },
    contract: {
      count: async (args: unknown) => {
        lockChecks.contractArgs.push(args);
        return options.contractCount ?? 0;
      },
    },
    contractResident: {
      count: async (args: unknown) => {
        lockChecks.residentArgs.push(args);
        return options.residentCount ?? 0;
      },
    },
    user: {
      update: async (args: { data: Record<string, unknown>; select?: Record<string, unknown> }) => {
        capturedUpdateData = { ...args.data };
        if (args.select) {
          assert.equal('idCardNumberHash' in args.select, false);
          assert.equal('passwordHash' in args.select, false);
        }
        return {
          id: USER_ID,
          fullName: (args.data.fullName as string | undefined) ?? state.fullName,
          email: 'an@example.com',
          phone: (args.data.phone as string | undefined) ?? '0901234567',
          role: 'TENANT',
          accountStatus: state.accountStatus,
          avatarUrl: null,
          dateOfBirth:
            'dateOfBirth' in args.data ? args.data.dateOfBirth : state.dateOfBirth,
          address: ('address' in args.data ? args.data.address : 'TP.HCM') as string | null,
          idCardNumber:
            'idCardNumber' in args.data ? args.data.idCardNumber : state.idCardNumber,
          idCardIssuedDate:
            'idCardIssuedDate' in args.data
              ? args.data.idCardIssuedDate
              : state.idCardIssuedDate,
          idCardIssuedPlace:
            'idCardIssuedPlace' in args.data
              ? args.data.idCardIssuedPlace
              : state.idCardIssuedPlace,
        };
      },
    },
    auditLog: {
      create: async (args: { data: Record<string, unknown> }) => {
        capturedAuditEntries.push(args.data);
        return { id: 'audit-1', ...args.data };
      },
    },
  };

  return {
    txClient,
    getCapturedUpdateData: () => capturedUpdateData,
    getCapturedAuditEntries: () => capturedAuditEntries,
    lockChecks,
  };
}

async function request(path: string, init: RequestInit = {}) {
  const server = app.listen(0);
  try {
    const port = (server.address() as AddressInfo).port;
    const response = await fetch(`http://127.0.0.1:${port}${path}`, init);
    const text = await response.text();
    const body = response.headers.get('content-type')?.includes('application/json')
      ? JSON.parse(text)
      : {};
    return { response, body };
  } finally {
    server.close();
  }
}

describe('Task 3 — Users identity lock, encryption, blind index & masked AuditLog', () => {
  test('1. unlocked user updating idCardNumber encrypts DB value, sets 64-char blind index, returns plaintext, and records masked AuditLog', async () => {
    const harness = makeTxHarness({ idCardNumber: null, idCardNumberHash: null });
    stub(prisma, '$transaction', async (cb: any) => cb(harness.txClient));

    const result = await updateCurrentUser(USER_ID, { idCardNumber: ` ${TEST_ID_CARD} ` });

    const updateData = harness.getCapturedUpdateData()!;
    assert.equal(typeof updateData.idCardNumber, 'string');
    assert.ok((updateData.idCardNumber as string).startsWith('v1:'));
    assert.equal(decryptIdCardNumber(updateData.idCardNumber as string), TEST_ID_CARD);

    const expectedHash = computeIdCardBlindIndex(TEST_ID_CARD);
    assert.equal(updateData.idCardNumberHash, expectedHash);
    assert.match(updateData.idCardNumberHash as string, /^[0-9a-f]{64}$/);

    // DTO returns plaintext
    assert.equal(result.idCardNumber, TEST_ID_CARD);

    // AuditLog has masked CCCD only — never raw, ciphertext, or hash
    const audits = harness.getCapturedAuditEntries();
    assert.equal(audits.length, 1);
    assert.equal(audits[0].actorId, USER_ID);
    assert.equal(audits[0].entityType, 'USER');
    assert.equal(audits[0].entityId, USER_ID);
    assert.equal(audits[0].action, 'USER_PROFILE_IDENTITY_UPDATED');
    assert.deepEqual(audits[0].oldData, { idCardNumber: null });
    assert.deepEqual(audits[0].newData, { idCardNumber: '********1234' });

    const serializedAudit = JSON.stringify(audits[0]);
    assert.equal(serializedAudit.includes(TEST_ID_CARD), false);
    assert.equal(serializedAudit.includes(updateData.idCardNumber as string), false);
    assert.equal(serializedAudit.includes(expectedHash), false);
  });

  test('1b. getCurrentUser decrypts v1 ciphertext stored in idCardNumber', async () => {
    const ciphertext = encryptIdCardNumber(TEST_ID_CARD);
    stub(UsersRepository, 'findProfileById', async () => ({
      id: USER_ID,
      fullName: 'Nguyễn Văn An',
      email: 'an@example.com',
      phone: '0901234567',
      role: 'TENANT',
      accountStatus: 'ACTIVE',
      avatarUrl: null,
      dateOfBirth: new Date('2000-05-15T00:00:00.000Z'),
      address: 'TP.HCM',
      idCardNumber: ciphertext,
      idCardIssuedDate: new Date('2021-05-10T00:00:00.000Z'),
      idCardIssuedPlace: 'Cục CSQLHC về TTXH',
    }));

    const profile = await getCurrentUser(USER_ID);
    assert.equal(profile.idCardNumber, TEST_ID_CARD);
  });

  test('2. locked user submitting identical identity values with updated address/phone succeeds idempotently without re-encrypting or writing AuditLog', async () => {
    const existingCiphertext = encryptIdCardNumber(TEST_ID_CARD);
    const existingHash = computeIdCardBlindIndex(TEST_ID_CARD);
    const harness = makeTxHarness({
      idCardNumber: existingCiphertext,
      idCardNumberHash: existingHash,
      contractCount: 1,
    });
    stub(prisma, '$transaction', async (cb: any) => cb(harness.txClient));

    const result = await updateCurrentUser(USER_ID, {
      fullName: '  Nguyễn Văn An  ',
      dateOfBirth: new Date('2000-05-15T00:00:00.000Z'),
      idCardNumber: TEST_ID_CARD,
      idCardIssuedDate: new Date('2021-05-10T00:00:00.000Z'),
      idCardIssuedPlace: ' Cục CSQLHC về TTXH ',
      address: '456 Võ Văn Ngân, TP. Thủ Đức',
      phone: '0987654321',
    });

    const updateData = harness.getCapturedUpdateData()!;
    assert.equal(updateData.address, '456 Võ Văn Ngân, TP. Thủ Đức');
    assert.equal(updateData.phone, '0987654321');
    assert.equal('idCardNumber' in updateData, false);
    assert.equal('idCardNumberHash' in updateData, false);
    assert.equal('fullName' in updateData, false);
    assert.equal('dateOfBirth' in updateData, false);
    assert.equal('idCardIssuedDate' in updateData, false);
    assert.equal('idCardIssuedPlace' in updateData, false);
    assert.equal(harness.getCapturedAuditEntries().length, 0);
    assert.equal(result.idCardNumber, TEST_ID_CARD);
    assert.equal(result.address, '456 Võ Văn Ngân, TP. Thủ Đức');
    assert.equal(result.phone, '0987654321');
  });

  test('2b. legacy plaintext unchanged idCardNumber is left untouched (no re-encryption, no AuditLog)', async () => {
    const harness = makeTxHarness({
      idCardNumber: TEST_ID_CARD,
      idCardNumberHash: null,
      landlordAppCount: 1,
    });
    stub(prisma, '$transaction', async (cb: any) => cb(harness.txClient));

    const result = await updateCurrentUser(USER_ID, {
      idCardNumber: TEST_ID_CARD,
      address: 'Địa chỉ mới',
    });

    const updateData = harness.getCapturedUpdateData()!;
    assert.equal('idCardNumber' in updateData, false);
    assert.equal('idCardNumberHash' in updateData, false);
    assert.equal(harness.getCapturedAuditEntries().length, 0);
    assert.equal(result.idCardNumber, TEST_ID_CARD);
  });

  test('3. locked user with null idCardNumber (CT01 incomplete) can fill it for the first time with encryption, hash, and masked AuditLog', async () => {
    const harness = makeTxHarness({
      idCardNumber: null,
      idCardNumberHash: null,
      idCardIssuedDate: null,
      idCardIssuedPlace: '   ',
      residentCount: 1,
    });
    stub(prisma, '$transaction', async (cb: any) => cb(harness.txClient));

    const result = await updateCurrentUser(USER_ID, {
      idCardNumber: TEST_ID_CARD,
      idCardIssuedDate: new Date('2022-01-15T00:00:00.000Z'),
      idCardIssuedPlace: 'Cục CSQLHC về TTXH',
    });

    const updateData = harness.getCapturedUpdateData()!;
    assert.ok((updateData.idCardNumber as string).startsWith('v1:'));
    assert.equal(updateData.idCardNumberHash, computeIdCardBlindIndex(TEST_ID_CARD));
    assert.equal(result.idCardNumber, TEST_ID_CARD);

    const audits = harness.getCapturedAuditEntries();
    assert.equal(audits.length, 1);
    assert.equal(audits[0].action, 'USER_PROFILE_IDENTITY_UPDATED');
    assert.deepEqual(audits[0].oldData, {
      idCardNumber: null,
      idCardIssuedDate: null,
      idCardIssuedPlace: null,
    });
    assert.deepEqual(audits[0].newData, {
      idCardNumber: '********1234',
      idCardIssuedDate: '2022-01-15',
      idCardIssuedPlace: 'Cục CSQLHC về TTXH',
    });
  });

  test('4. locked user modifying or clearing any populated identity field throws 403 IDENTITY_FIELDS_LOCKED across all 3 lock triggers', async () => {
    const existingCipher = encryptIdCardNumber(TEST_ID_CARD);
    const triggers = [
      { name: 'landlordApplication', opts: { landlordAppCount: 1 } },
      { name: 'contract', opts: { contractCount: 1 } },
      { name: 'contractResident', opts: { residentCount: 1 } },
    ] as const;

    const mutations: Array<{ label: string; payload: Record<string, unknown>; vnLabel: string }> = [
      { label: 'modify fullName', payload: { fullName: 'Trần Văn Khác' }, vnLabel: 'Họ và tên' },
      {
        label: 'modify dateOfBirth',
        payload: { dateOfBirth: new Date('1999-01-01T00:00:00.000Z') },
        vnLabel: 'Ngày sinh',
      },
      { label: 'clear dateOfBirth', payload: { dateOfBirth: null }, vnLabel: 'Ngày sinh' },
      { label: 'modify idCardNumber', payload: { idCardNumber: TEST_ID_CARD_ALT }, vnLabel: 'Số CCCD/CMND' },
      { label: 'clear idCardNumber', payload: { idCardNumber: null }, vnLabel: 'Số CCCD/CMND' },
      {
        label: 'modify idCardIssuedDate',
        payload: { idCardIssuedDate: new Date('2023-06-01T00:00:00.000Z') },
        vnLabel: 'Ngày cấp CCCD',
      },
      { label: 'clear idCardIssuedDate', payload: { idCardIssuedDate: null }, vnLabel: 'Ngày cấp CCCD' },
      {
        label: 'modify idCardIssuedPlace',
        payload: { idCardIssuedPlace: 'Công an TP.HCM' },
        vnLabel: 'Nơi cấp CCCD',
      },
      { label: 'clear idCardIssuedPlace', payload: { idCardIssuedPlace: null }, vnLabel: 'Nơi cấp CCCD' },
    ];

    for (const trigger of triggers) {
      for (const mutation of mutations) {
        const harness = makeTxHarness({
          idCardNumber: existingCipher,
          idCardNumberHash: computeIdCardBlindIndex(TEST_ID_CARD),
          ...trigger.opts,
        });
        stub(prisma, '$transaction', async (cb: any) => cb(harness.txClient));

        await assert.rejects(
          () => updateCurrentUser(USER_ID, mutation.payload as any),
          (err: unknown) => {
            assert.ok(err instanceof ApiError);
            assert.equal(err.statusCode, 403);
            assert.equal(err.code, 'IDENTITY_FIELDS_LOCKED');
            assert.ok(
              err.message.includes(mutation.vnLabel),
              `Expected "${mutation.vnLabel}" in message "${err.message}" for ${trigger.name}:${mutation.label}`,
            );
            return true;
          },
        );
        assert.equal(harness.getCapturedUpdateData(), undefined);
        assert.equal(harness.getCapturedAuditEntries().length, 0);
        undo.pop()!();
      }
    }
  });

  test('4b. hasIdentityLock queries exact phase3 status constants', async () => {
    const harness = makeTxHarness({
      landlordAppCount: 0,
      contractCount: 0,
      residentCount: 0,
    });

    const locked = await UsersRepository.hasIdentityLock(harness.txClient as any, USER_ID);
    assert.equal(locked, false);
    assert.deepEqual(harness.lockChecks.landlordArgs[0], {
      where: {
        userId: USER_ID,
        status: {
          in: [
            LANDLORD_APPLICATION_STATUS.PENDING,
            LANDLORD_APPLICATION_STATUS.APPROVED,
          ],
        },
      },
    });
    assert.deepEqual(harness.lockChecks.contractArgs[0], {
      where: {
        tenantId: USER_ID,
        status: {
          in: [CONTRACT_STATUS.ACTIVE, CONTRACT_STATUS.LIQUIDATING],
        },
      },
    });
    assert.deepEqual(harness.lockChecks.residentArgs[0], {
      where: {
        userId: USER_ID,
        leftAt: null,
        contract: {
          status: {
            in: [CONTRACT_STATUS.ACTIVE, CONTRACT_STATUS.LIQUIDATING],
          },
        },
      },
    });
  });

  test('5. P2002 on id_card_number_hash or uq_users_id_card_number_hash maps to 409 ID_CARD_ALREADY_EXISTS; phone P2002 remains 409 PHONE_ALREADY_EXISTS', async () => {
    for (const target of [['id_card_number_hash'], 'uq_users_id_card_number_hash']) {
      const harness = makeTxHarness({ idCardNumber: null });
      harness.txClient.user.update = async () => {
        throw { code: 'P2002', meta: { target } };
      };
      stub(prisma, '$transaction', async (cb: any) => cb(harness.txClient));

      await assert.rejects(
        () => updateCurrentUser(USER_ID, { idCardNumber: TEST_ID_CARD }),
        (err: unknown) =>
          err instanceof ApiError &&
          err.statusCode === 409 &&
          err.code === 'ID_CARD_ALREADY_EXISTS' &&
          err.message === 'Số CCCD/CMND đã được sử dụng cho một tài khoản khác',
      );
      undo.pop()!();
    }

    const phoneHarness = makeTxHarness();
    phoneHarness.txClient.user.update = async () => {
      throw { code: 'P2002', meta: { target: ['phone'] } };
    };
    stub(prisma, '$transaction', async (cb: any) => cb(phoneHarness.txClient));

    await assert.rejects(
      () => updateCurrentUser(USER_ID, { phone: '0911222333' }),
      (err: unknown) =>
        err instanceof ApiError &&
        err.statusCode === 409 &&
        err.code === 'PHONE_ALREADY_EXISTS',
    );
  });

  test('5b. HTTP PUT /api/v1/users/me returns 403 IDENTITY_FIELDS_LOCKED when locked user modifies idCardNumber', async () => {
    stub(prisma.user, 'findUnique', async () => ({
      id: USER_ID,
      fullName: 'Nguyễn Văn An',
      email: 'an@example.com',
      phone: '0901234567',
      role: 'TENANT',
      accountStatus: 'ACTIVE',
    }));

    const harness = makeTxHarness({
      idCardNumber: encryptIdCardNumber(TEST_ID_CARD),
      idCardNumberHash: computeIdCardBlindIndex(TEST_ID_CARD),
      contractCount: 1,
    });
    stub(prisma, '$transaction', async (cb: any) => cb(harness.txClient));

    const { response, body } = await request('/api/v1/users/me', {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${signAccessToken(USER_ID)}`,
      },
      body: JSON.stringify({ idCardNumber: TEST_ID_CARD_ALT }),
    });

    assert.equal(response.status, 403);
    assert.equal(body.code, 'IDENTITY_FIELDS_LOCKED');
    assert.ok(String(body.message).includes('Số CCCD/CMND'));
  });
});

describe('Task 3 — Read boundaries decrypt v1 ciphertext', () => {
  test('6. AdminService.getUserDetail decrypts v1 ciphertext before masking', async () => {
    const encrypted = encryptIdCardNumber(TEST_ID_CARD);
    const adminRow: AdminUserRow = {
      id: USER_ID,
      fullName: 'Nguyễn Văn An',
      email: 'an@example.com',
      phone: '0901234567',
      role: 'TENANT',
      accountStatus: 'ACTIVE',
      avatarUrl: null,
      dateOfBirth: new Date('2000-05-15T00:00:00.000Z'),
      address: 'TP.HCM',
      idCardNumber: encrypted,
      idCardIssuedDate: new Date('2021-05-10T00:00:00.000Z'),
      idCardIssuedPlace: 'Cục CSQLHC về TTXH',
      hasBadDebt: false,
      createdAt: new Date('2026-01-01T10:00:00.000Z'),
      updatedAt: new Date('2026-01-02T10:00:00.000Z'),
    };

    stub(AdminRepository, 'findUserById', async () => adminRow);
    stub(AdminRepository, 'getUserOverviewStats', async () => ({
      propertiesCount: 0,
      roomsCount: 0,
      contractsCount: 0,
      activeContractsCount: 0,
      complaintsReportedCount: 0,
      complaintsTargetedCount: 0,
    }));
    stub(AdminRepository, 'findLatestLandlordApplicationId', async () => null);

    const detail = await AdminService.getUserDetail(USER_ID);
    assert.equal(detail.user.idCardNumber, '********1234');
  });

  test('7. ResidenceReportService decrypts v1 ciphertext for CT01 missing-field checks, DTO, and CSV export', async () => {
    const encryptedTenant = encryptIdCardNumber(TEST_ID_CARD);
    const encryptedResident = encryptIdCardNumber(TEST_ID_CARD_ALT);

    const property: OwnedPropertyRow = {
      id: PROPERTY_ID,
      name: 'Nhà trọ Hoa Mai',
      address: '123 Đường D1, TP. Thủ Đức',
    };
    const landlord: CurrentUser = {
      id: LANDLORD_ID,
      role: 'LANDLORD',
      accountStatus: 'ACTIVE',
      fullName: 'Chủ trọ A',
    };
    const contracts: ResidenceContractRow[] = [
      {
        id: 'contract-1',
        status: CONTRACT_STATUS.ACTIVE,
        startDate: new Date('2026-01-01T00:00:00.000Z'),
        activatedAt: new Date('2026-01-01T02:00:00.000Z'),
        room: { id: ROOM_ID, roomCode: 'P.101' },
        tenant: {
          id: USER_ID,
          fullName: 'Nguyễn Văn An',
          phone: '0901234567',
          dateOfBirth: new Date('2000-05-15T00:00:00.000Z'),
          address: 'TP.HCM',
          idCardNumber: encryptedTenant,
          idCardIssuedDate: new Date('2021-05-10T00:00:00.000Z'),
          idCardIssuedPlace: 'Cục CSQLHC về TTXH',
        },
        contractResidents: [
          {
            userId: '66666666-7777-4888-8999-000000000000',
            joinedAt: new Date('2026-01-02T02:00:00.000Z'),
            user: {
              id: '66666666-7777-4888-8999-000000000000',
              fullName: 'Trần Thị Bình',
              phone: '0912345678',
              dateOfBirth: new Date('2001-08-20T00:00:00.000Z'),
              address: 'Bình Dương',
              idCardNumber: encryptedResident,
              idCardIssuedDate: new Date('2022-03-10T00:00:00.000Z'),
              idCardIssuedPlace: 'Cục CSQLHC về TTXH',
            },
          },
        ],
      },
    ];

    stub(ResidenceReportRepository, 'findOwnedProperty', async () => property);
    stub(ResidenceReportRepository, 'findActiveContractsWithResidents', async () => contracts);
    stub(ResidenceReportRepository, 'recordViewAuditLog', async () => {});
    stub(ResidenceReportRepository, 'recordExportAuditLog', async () => {});

    const report = await ResidenceReportService.getResidenceReport(
      PROPERTY_ID,
      { onlyMissingData: false },
      landlord,
      new Date('2026-06-01T00:00:00.000Z'),
    );

    assert.equal(report.summary.missingCount, 0);
    assert.equal(report.summary.completeCount, 2);
    const tenantRow = report.residents.find((r) => r.userId === USER_ID)!;
    const coRow = report.residents.find(
      (r) => r.userId === '66666666-7777-4888-8999-000000000000',
    )!;
    assert.equal(tenantRow.idCardNumber, TEST_ID_CARD);
    assert.equal(coRow.idCardNumber, TEST_ID_CARD_ALT);
    assert.equal(tenantRow.isComplete, true);
    assert.equal(coRow.isComplete, true);

    const exported = await ResidenceReportService.exportResidenceReport(
      PROPERTY_ID,
      { format: 'CSV' },
      landlord,
      new Date('2026-06-01T00:00:00.000Z'),
    );
    const csvText = exported.buffer.toString('utf8');
    assert.ok(csvText.includes(TEST_ID_CARD));
    assert.ok(csvText.includes(TEST_ID_CARD_ALT));
    assert.equal(csvText.includes('v1:'), false);
  });
});
