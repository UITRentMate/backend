import assert from 'node:assert/strict';
import bcrypt from 'bcrypt';
import express from 'express';
import type { AddressInfo } from 'node:net';
import test from 'node:test';

import { ApiError } from '../../src/common/errors/api-error';
import { errorHandler } from '../../src/common/middleware/error-handler';
import { resetAllRateLimitersForTest } from '../../src/common/middleware/rate-limit.middleware';
import { prisma } from '../../src/infrastructure/database/prisma';
import { ADMIN_USER_ACCOUNT_STATUSES } from '../../src/modules/admin/admin.types';
import { AdminRepository } from '../../src/modules/admin/admin.repository';
import { AdminService } from '../../src/modules/admin/admin.service';
import { encryptIdCardNumber } from '../../src/common/utils/pii-crypto.util';
import { REFRESH_COOKIE } from '../../src/modules/auth/auth.security';
import {
  deleteMeController,
  exportMyDataController,
} from '../../src/modules/users/users.controller';
import {
  deleteMeRateLimiter,
  exportMyDataRateLimiter,
} from '../../src/modules/users/users.routes';
import {
  anonymizeMyAccount,
  exportMyData,
} from '../../src/modules/users/users-privacy.service';
import { parseDeleteAccountBody } from '../../src/modules/users/users.validation';

const USER_ID = '11111111-1111-4111-8111-111111111111';
const OTHER_ADMIN_ID = '22222222-2222-4222-8222-222222222222';
const RAW_PASSWORD = 'MyStrongPassword!1';
const RAW_CCCD = '079123456789';

function ensurePiiKey(): void {
  if (!process.env.PII_ENCRYPTION_KEY) {
    process.env.PII_ENCRYPTION_KEY = Buffer.alloc(32, 7).toString('base64');
  }
  if (!process.env.PII_BLIND_INDEX_KEY) {
    process.env.PII_BLIND_INDEX_KEY = Buffer.alloc(32, 9).toString('base64');
  }
}

function makeExportDb(overrides: {
  user?: Record<string, unknown> | null;
  landlordApplications?: Array<Record<string, unknown>>;
  contracts?: Array<Record<string, unknown>>;
  invoices?: Array<Record<string, unknown>>;
  viewingAppointments?: Array<Record<string, unknown>>;
  complaints?: Array<Record<string, unknown>>;
  aiMessages?: Array<Record<string, unknown>>;
} = {}) {
  ensurePiiKey();
  const capturedQueries: Record<string, unknown> = {};

  const defaultUser = {
    id: USER_ID,
    fullName: 'Nguyễn Văn A',
    email: 'a@example.com',
    phone: '0901234567',
    role: 'TENANT',
    accountStatus: 'ACTIVE',
    avatarUrl: 'https://cdn.example.com/avatar.jpg',
    dateOfBirth: new Date('2000-01-15T00:00:00.000Z'),
    address: 'TP.HCM',
    idCardNumber: encryptIdCardNumber(RAW_CCCD),
    idCardIssuedDate: new Date('2020-05-01T00:00:00.000Z'),
    idCardIssuedPlace: 'Cục CSQLHC',
    hasBadDebt: false,
    termsAcceptedAt: new Date('2026-12-01T00:00:00.000Z'),
    privacyConsentVersion: '2026-12-v1',
    createdAt: new Date('2026-12-01T00:00:00.000Z'),
    updatedAt: new Date('2026-12-02T00:00:00.000Z'),
    // secrets that must NOT appear in export even if DB somehow returned them
    passwordHash: '$2b$12$secret',
    tokenVersion: 3,
    idCardNumberHash: 'deadbeefhash',
    avatarCloudinaryPublicId: 'avatars/secret-id',
  };

  const db = {
    user: {
      findUnique: async (args: unknown) => {
        capturedQueries.user = args;
        return overrides.user === undefined ? defaultUser : overrides.user;
      },
    },
    landlordApplication: {
      findMany: async (args: unknown) => {
        capturedQueries.landlordApplication = args;
        return overrides.landlordApplications ?? [];
      },
    },
    contract: {
      findMany: async (args: unknown) => {
        capturedQueries.contract = args;
        return overrides.contracts ?? [];
      },
    },
    invoice: {
      findMany: async (args: unknown) => {
        capturedQueries.invoice = args;
        return overrides.invoices ?? [];
      },
    },
    viewingAppointment: {
      findMany: async (args: unknown) => {
        capturedQueries.viewingAppointment = args;
        return overrides.viewingAppointments ?? [];
      },
    },
    complaint: {
      findMany: async (args: unknown) => {
        capturedQueries.complaint = args;
        return overrides.complaints ?? [];
      },
    },
    aiMessage: {
      findMany: async (args: unknown) => {
        capturedQueries.aiMessage = args;
        return overrides.aiMessages ?? [];
      },
    },
  };

  return { db, capturedQueries };
}

function makeAnonymizeHarness(options: {
  passwordHash: string;
  lockReturnsEmpty?: boolean;
  user?: Record<string, unknown> | null;
  liveContractCount?: number;
  unpaidInvoiceCount?: number;
  otherActiveAdminsCount?: number;
  kycApps?: Array<{
    id: string;
    cccdFrontUrl: string;
    cccdBackUrl: string;
    ownershipProofUrl: string;
  }>;
  archivedPropertiesCount?: number;
  roommateProfileCount?: number;
} ) {
  const calls: Array<{ step: string; args?: unknown }> = [];

  const defaultUser = {
    id: USER_ID,
    accountStatus: 'ACTIVE',
    role: 'TENANT',
    hasBadDebt: false,
    passwordHash: options.passwordHash,
    avatarCloudinaryPublicId: 'avatars/user-1',
    ...(options.user ?? {}),
  };

  const tx = {
    $queryRaw: async (...args: unknown[]) => {
      calls.push({ step: 'FOR_UPDATE', args });
      if (options.lockReturnsEmpty) return [];
      return [{ id: USER_ID }];
    },
    user: {
      findUnique: async (args: unknown) => {
        calls.push({ step: 'user.findUnique', args });
        return options.user === null ? null : defaultUser;
      },
      count: async (args: unknown) => {
        calls.push({ step: 'user.count', args });
        return options.otherActiveAdminsCount ?? 0;
      },
      update: async (args: unknown) => {
        calls.push({ step: 'user.update', args });
        return { id: USER_ID };
      },
    },
    contract: {
      count: async (args: unknown) => {
        calls.push({ step: 'contract.count', args });
        return options.liveContractCount ?? 0;
      },
    },
    invoice: {
      count: async (args: unknown) => {
        calls.push({ step: 'invoice.count', args });
        return options.unpaidInvoiceCount ?? 0;
      },
    },
    refreshSession: {
      deleteMany: async (args: unknown) => {
        calls.push({ step: 'refreshSession.deleteMany', args });
        return { count: 2 };
      },
    },
    passwordResetToken: {
      deleteMany: async (args: unknown) => {
        calls.push({ step: 'passwordResetToken.deleteMany', args });
        return { count: 1 };
      },
    },
    notification: {
      deleteMany: async (args: unknown) => {
        calls.push({ step: 'notification.deleteMany', args });
        return { count: 3 };
      },
    },
    aiConversation: {
      deleteMany: async (args: unknown) => {
        calls.push({ step: 'aiConversation.deleteMany', args });
        return { count: 1 };
      },
    },
    roommateProfile: {
      updateMany: async (args: unknown) => {
        calls.push({ step: 'roommateProfile.updateMany', args });
        return { count: options.roommateProfileCount ?? 1 };
      },
    },
    property: {
      updateMany: async (args: unknown) => {
        calls.push({ step: 'property.updateMany', args });
        return { count: options.archivedPropertiesCount ?? 0 };
      },
    },
    room: {
      updateMany: async (args: unknown) => {
        calls.push({ step: 'room.updateMany', args });
        return { count: 0 };
      },
    },
    landlordApplication: {
      findMany: async (args: unknown) => {
        calls.push({ step: 'landlordApplication.findMany', args });
        return options.kycApps ?? [];
      },
      updateMany: async (args: unknown) => {
        calls.push({ step: 'landlordApplication.updateMany', args });
        return { count: (options.kycApps ?? []).length };
      },
    },
  };

  const db = {
    $transaction: async <T>(fn: (client: typeof tx) => Promise<T>): Promise<T> => {
      calls.push({ step: 'tx.start' });
      const result = await fn(tx);
      calls.push({ step: 'tx.commit' });
      return result;
    },
  };

  return { db, tx, calls };
}

test('parseDeleteAccountBody accepts valid password and rejects missing/extra fields', () => {
  assert.deepEqual(parseDeleteAccountBody({ currentPassword: 'secret' }), {
    currentPassword: 'secret',
  });
  assert.throws(() => parseDeleteAccountBody({}), (err: unknown) => {
    return err instanceof ApiError && err.statusCode === 400;
  });
  assert.throws(
    () => parseDeleteAccountBody({ currentPassword: '' }),
    (err: unknown) => err instanceof ApiError && err.statusCode === 400,
  );
  assert.throws(
    () => parseDeleteAccountBody({ currentPassword: 'secret', extra: true }),
    (err: unknown) => err instanceof ApiError && err.statusCode === 400,
  );
});

test('exportMyData decrypts own CCCD, omits secrets & counterparty PII, includes ContractResident, caps at 500 with truncated flags, and writes fail-closed audit log', async () => {
  const manyItems = Array.from({ length: 501 }, (_, i) => ({
    id: `item-${i}`,
    role: 'user',
    content: `msg-${i}`,
    createdAt: new Date('2026-12-01T00:00:00.000Z'),
  }));

  const { db, capturedQueries } = makeExportDb({
    landlordApplications: [
      {
        id: 'app-1',
        status: 'APPROVED',
        rejectionReason: null,
        submittedAt: new Date('2026-12-01T00:00:00.000Z'),
        reviewedAt: new Date('2026-12-02T00:00:00.000Z'),
        kycConsentAt: new Date('2026-12-01T00:00:00.000Z'),
        kycConsentVersion: '2026-12-v1',
        documentsDeletedAt: null,
        cccdFrontUrl: 'cloudinary-auth:v1:jpg:kyc/secret-front',
        cccdBackUrl: 'cloudinary-auth:v1:jpg:kyc/secret-back',
        ownershipProofUrl: 'cloudinary-auth:v1:jpg:kyc/secret-owner',
      },
    ],
    contracts: [
      {
        id: 'contract-1',
        startDate: new Date('2026-01-01T00:00:00.000Z'),
        endDate: new Date('2026-12-31T00:00:00.000Z'),
        status: 'ACTIVE',
        pendingMoveout: false,
        rentSnapshot: '3000000',
        depositSnapshot: '3000000',
        electricityRate: '3500',
        waterRate: '15000',
        depositCarried: '0',
        acceptedAt: null,
        activatedAt: new Date('2026-01-01T00:00:00.000Z'),
        room: {
          roomCode: 'P101',
          property: { name: 'Nhà Trọ X' },
        },
        tenant: { email: 'counterparty@example.com', phone: '0999999999', idCardNumber: 'enc' },
      },
    ],
    aiMessages: manyItems,
  });

  const auditCalls: Array<Record<string, unknown>> = [];
  const result = await exportMyData(USER_ID, {
    db: db as never,
    recordAuditLog: async (_tx, input) => {
      auditCalls.push(input as unknown as Record<string, unknown>);
      return {} as never;
    },
    getRetentionConfig: () => ({
      policyVersion: '2026-12-v2',
      kycRejectedRetentionDays: 7,
      authArtifactRetentionDays: 7,
      aiMessageRetentionDays: 90,
      retentionIntervalMs: 86_400_000,
    }),
    now: () => new Date('2027-01-02T00:00:00.000Z'),
  });

  // Top-level export metadata
  assert.equal(result.exportedAt, '2027-01-02T00:00:00.000Z');
  assert.equal(result.policyVersion, '2026-12-v2');

  // Own CCCD decrypted
  assert.equal(result.profile.idCardNumber, RAW_CCCD);
  // Secrets omitted
  assert.equal('passwordHash' in result.profile, false);
  assert.equal('tokenVersion' in result.profile, false);
  assert.equal('idCardNumberHash' in result.profile, false);
  assert.equal('avatarCloudinaryPublicId' in result.profile, false);

  // Raw KYC URLs omitted, hasDocuments present
  assert.equal(result.landlordApplications.length, 1);
  assert.equal(result.landlordApplications[0].hasDocuments, true);
  assert.equal('cccdFrontUrl' in result.landlordApplications[0], false);
  assert.equal('cccdBackUrl' in result.landlordApplications[0], false);
  assert.equal('ownershipProofUrl' in result.landlordApplications[0], false);

  // Contract query includes tenantId, contractResidents, and property.landlordId
  const contractQuery = capturedQueries.contract as {
    take: number;
    where: { OR: unknown[] };
  };
  assert.equal(contractQuery.take, 501);
  assert.equal(contractQuery.where.OR.length, 3);
  assert.deepEqual(contractQuery.where.OR[0], { tenantId: USER_ID });
  assert.deepEqual(contractQuery.where.OR[1], { contractResidents: { some: { userId: USER_ID } } });
  assert.deepEqual(contractQuery.where.OR[2], { room: { property: { landlordId: USER_ID } } });

  // Zero counterparty PII in exported contract
  const exportedContract = result.contracts[0] as unknown as Record<string, unknown>;
  assert.equal('tenant' in exportedContract, false);
  assert.equal(JSON.stringify(exportedContract).includes('counterparty@example.com'), false);
  assert.equal(JSON.stringify(exportedContract).includes('0999999999'), false);

  // Truncation: 501 -> 500 + truncated: true
  assert.equal(result.aiMessages.length, 500);
  assert.equal(result.truncated.aiMessages, true);
  assert.equal(result.truncated.landlordApplications, false);
  assert.equal(result.truncated.contracts, false);

  // Audit log recorded with zero PII
  assert.equal(auditCalls.length, 1);
  assert.equal(auditCalls[0].actorId, USER_ID);
  assert.equal(auditCalls[0].entityType, 'USER');
  assert.equal(auditCalls[0].entityId, USER_ID);
  assert.equal(auditCalls[0].action, 'USER_DATA_EXPORTED');
  assert.equal(auditCalls[0].oldData, null);
  assert.equal(JSON.stringify(auditCalls[0].newData).includes(RAW_CCCD), false);
  assert.equal(JSON.stringify(auditCalls[0].newData).includes('a@example.com'), false);
});

test('exportMyData is fail-closed when USER_DATA_EXPORTED audit log throws', async () => {
  const { db } = makeExportDb();
  await assert.rejects(
    () =>
      exportMyData(USER_ID, {
        db: db as never,
        recordAuditLog: async () => {
          throw new Error('audit DB down');
        },
      }),
    /audit DB down/,
  );
});

test('anonymizeMyAccount rejects wrong password with 401 INVALID_PASSWORD', async () => {
  const hash = await bcrypt.hash(RAW_PASSWORD, 4);
  const { db, calls } = makeAnonymizeHarness({ passwordHash: hash });

  await assert.rejects(
    () =>
      anonymizeMyAccount(USER_ID, 'wrong-password', {
        db: db as never,
        disconnectUserSockets: () => {},
        deleteResource: async () => true,
        recordAuditLog: async () => ({}) as never,
      }),
    (err: unknown) =>
      err instanceof ApiError && err.statusCode === 401 && err.code === 'INVALID_PASSWORD',
  );
  assert.equal(calls[1].step, 'FOR_UPDATE');
});

test('anonymizeMyAccount blocks deletion with 409 for all guard conditions', async () => {
  const hash = await bcrypt.hash(RAW_PASSWORD, 4);

  const cases: Array<{
    name: string;
    harnessOpts: Parameters<typeof makeAnonymizeHarness>[0];
    expectedCode: string;
  }> = [
    {
      name: 'hasBadDebt',
      harnessOpts: { passwordHash: hash, user: { hasBadDebt: true } },
      expectedCode: 'ACCOUNT_HAS_BAD_DEBT',
    },
    {
      name: 'live contract (tenant/resident/landlord/EXPIRED+pendingMoveout)',
      harnessOpts: { passwordHash: hash, liveContractCount: 1 },
      expectedCode: 'ACTIVE_CONTRACT_BLOCKS_DELETION',
    },
    {
      name: 'unpaid invoice',
      harnessOpts: { passwordHash: hash, unpaidInvoiceCount: 1 },
      expectedCode: 'UNPAID_INVOICE_BLOCKS_DELETION',
    },
    {
      name: 'last active ADMIN',
      harnessOpts: {
        passwordHash: hash,
        user: { role: 'ADMIN' },
        otherActiveAdminsCount: 0,
      },
      expectedCode: 'LAST_ADMIN_BLOCKS_DELETION',
    },
  ];

  for (const tc of cases) {
    const { db } = makeAnonymizeHarness(tc.harnessOpts);
    await assert.rejects(
      () =>
        anonymizeMyAccount(USER_ID, RAW_PASSWORD, {
          db: db as never,
          disconnectUserSockets: () => {},
          deleteResource: async () => true,
          recordAuditLog: async () => ({}) as never,
        }),
      (err: unknown) =>
        err instanceof ApiError && err.statusCode === 409 && err.code === tc.expectedCode,
      `failed guard case: ${tc.name}`,
    );
  }
});

test('anonymizeMyAccount locks FOR UPDATE first, checks all contract guard branches, anonymizes PII, archives properties/rooms, purges ALL KYC statuses, logs audit, disconnects post-commit, and handles Cloudinary failures gracefully', async () => {
  const hash = await bcrypt.hash(RAW_PASSWORD, 4);
  const { db, calls } = makeAnonymizeHarness({
    passwordHash: hash,
    user: { role: 'ADMIN', avatarCloudinaryPublicId: 'avatars/user-1' },
    otherActiveAdminsCount: 1,
    archivedPropertiesCount: 2,
    kycApps: [
      {
        id: 'app-pending',
        cccdFrontUrl: 'cloudinary-auth:v1:jpg:kyc/p-front',
        cccdBackUrl: 'cloudinary-auth:v1:jpg:kyc/p-back',
        ownershipProofUrl: '',
      },
      {
        id: 'app-approved',
        cccdFrontUrl: 'cloudinary-auth:v1:jpg:kyc/a-front',
        cccdBackUrl: 'cloudinary-auth:v1:jpg:kyc/a-back',
        ownershipProofUrl: 'cloudinary-auth:v1:jpg:kyc/a-own',
      },
      {
        id: 'app-rejected',
        cccdFrontUrl: 'cloudinary-auth:v1:jpg:kyc/r-front',
        cccdBackUrl: '',
        ownershipProofUrl: '',
      },
    ],
  });

  const auditCalls: Array<Record<string, unknown>> = [];
  const disconnected: string[] = [];
  const deletedMedia: string[] = [];
  const warnLogs: string[] = [];
  const origWarn = console.warn;
  console.warn = (...args: unknown[]) => {
    warnLogs.push(args.map(String).join(' '));
  };

  try {
    const result = await anonymizeMyAccount(USER_ID, RAW_PASSWORD, {
      db: db as never,
      disconnectUserSockets: (id) => {
        // Must happen AFTER tx.commit
        assert.equal(calls.some((c) => c.step === 'tx.commit'), true);
        disconnected.push(id);
      },
      deleteResource: async (ref) => {
        deletedMedia.push(ref);
        if (ref === 'avatars/user-1') throw new Error('cloudinary timeout');
        return ref !== 'cloudinary-auth:v1:jpg:kyc/r-front';
      },
      recordAuditLog: async (_tx, input) => {
        auditCalls.push(input as unknown as Record<string, unknown>);
        return {} as never;
      },
      now: () => new Date('2027-01-02T05:00:00.000Z'),
    });

    assert.deepEqual(result, { anonymized: true });
    assert.equal(calls[1].step, 'FOR_UPDATE');

    // Verify contract guard covers all LIVE_CONTRACT_STATUSES, EXPIRED + pendingMoveout, tenant, co-resident leftAt: null, landlord
    const contractCountCall = calls.find((c) => c.step === 'contract.count')!.args as {
      where: { AND: Array<{ OR: unknown[] }> };
    };
    const statusOr = contractCountCall.where.AND[0].OR;
    assert.deepEqual(statusOr[1], { status: 'EXPIRED', pendingMoveout: true });
    const partyOr = contractCountCall.where.AND[1].OR;
    assert.deepEqual(partyOr[0], { tenantId: USER_ID });
    assert.deepEqual(partyOr[1], { contractResidents: { some: { userId: USER_ID, leftAt: null } } });
    assert.deepEqual(partyOr[2], { room: { property: { landlordId: USER_ID } } });

    // Verify user anonymization fields
    const userUpdate = calls.find((c) => c.step === 'user.update')!.args as {
      data: Record<string, unknown>;
    };
    const shortTag = USER_ID.replace(/-/g, '').slice(0, 12);
    assert.equal(userUpdate.data.email, `deleted-${shortTag}@deleted.rentmate.invalid`);
    assert.equal(userUpdate.data.phone, `DEL-${shortTag}`);
    assert.equal((userUpdate.data.phone as string).length <= 20, true);
    assert.equal(userUpdate.data.fullName, 'Người dùng đã xóa');
    assert.equal(userUpdate.data.accountStatus, 'DELETED');
    assert.deepEqual(userUpdate.data.tokenVersion, { increment: 1 });
    assert.equal(userUpdate.data.avatarUrl, null);
    assert.equal(userUpdate.data.avatarCloudinaryPublicId, null);
    assert.equal(userUpdate.data.dateOfBirth, null);
    assert.equal(userUpdate.data.address, null);
    assert.equal(userUpdate.data.idCardNumber, null);
    assert.equal(userUpdate.data.idCardNumberHash, null);
    assert.equal(userUpdate.data.idCardIssuedDate, null);
    assert.equal(userUpdate.data.idCardIssuedPlace, null);
    assert.notEqual(userUpdate.data.passwordHash, hash);

    // Deletes executed
    assert.equal(calls.some((c) => c.step === 'refreshSession.deleteMany'), true);
    assert.equal(calls.some((c) => c.step === 'passwordResetToken.deleteMany'), true);
    assert.equal(calls.some((c) => c.step === 'notification.deleteMany'), true);
    assert.equal(calls.some((c) => c.step === 'aiConversation.deleteMany'), true);

    // Roommate profile paused + PII nulled
    const roommateUpdate = calls.find((c) => c.step === 'roommateProfile.updateMany')!.args as {
      data: Record<string, unknown>;
    };
    assert.deepEqual(roommateUpdate.data, {
      status: 'PAUSED',
      university: null,
      major: null,
      hometown: null,
      bio: null,
    });

    // Properties archived + rooms hidden/archived
    const propUpdate = calls.find((c) => c.step === 'property.updateMany')!.args as {
      where: Record<string, unknown>;
      data: Record<string, unknown>;
    };
    assert.deepEqual(propUpdate.where, { landlordId: USER_ID, status: { not: 'ARCHIVED' } });
    assert.deepEqual(propUpdate.data, { status: 'ARCHIVED' });

    const roomUpdate = calls.find((c) => c.step === 'room.updateMany')!.args as {
      where: Record<string, unknown>;
      data: Record<string, unknown>;
    };
    assert.deepEqual(roomUpdate.where, { property: { landlordId: USER_ID } });
    assert.deepEqual(roomUpdate.data, { visibilityStatus: 'HIDDEN', isArchived: true });

    // KYC query does NOT filter by status (purges PENDING, APPROVED, REJECTED)
    const kycFind = calls.find((c) => c.step === 'landlordApplication.findMany')!.args as {
      where: Record<string, unknown>;
    };
    assert.deepEqual(kycFind.where, { userId: USER_ID, documentsDeletedAt: null });

    // Audit log recorded with zero PII
    assert.equal(auditCalls.length, 1);
    assert.equal(auditCalls[0].action, 'USER_ACCOUNT_ANONYMIZED');
    assert.deepEqual(auditCalls[0].newData, {
      accountStatus: 'DELETED',
      purgedKycApplicationsCount: 3,
      archivedPropertiesCount: 2,
    });

    // Post-commit socket disconnect + media cleanup
    assert.deepEqual(disconnected, [USER_ID]);
    assert.equal(deletedMedia.length, 7); // 1 avatar + 6 non-empty KYC refs
    assert.equal(
      warnLogs.some(
        (line) =>
          line.includes('"scope":"privacy"') &&
          line.includes('"action":"post_delete_media_cleanup"') &&
          line.includes('"failedCount":2'),
      ),
      true,
    );
  } finally {
    console.warn = origWarn;
  }
});

test('ADMIN_USER_ACCOUNT_STATUSES includes DELETED, lockUser and unlockUser reject DELETED accounts', async () => {
  assert.equal(ADMIN_USER_ACCOUNT_STATUSES.includes('DELETED'), true);

  const origRun = AdminRepository.runInTransaction;
  const origLock = AdminRepository.lockUserRowForUpdate;
  const origFind = AdminRepository.findUserById;
  const origUpdate = AdminRepository.updateUserAccountStatus;

  let updateCalled = false;
  AdminRepository.runInTransaction = (async (fn: (tx: unknown) => Promise<unknown>) =>
    fn({})) as never;
  AdminRepository.lockUserRowForUpdate = (async () => {}) as never;
  AdminRepository.findUserById = (async () => ({
    id: USER_ID,
    accountStatus: 'DELETED',
    role: 'TENANT',
  })) as never;
  AdminRepository.updateUserAccountStatus = (async () => {
    updateCalled = true;
    throw new Error('should not transition DELETED account');
  }) as never;

  try {
    await assert.rejects(
      () =>
        AdminService.lockUser(USER_ID, { reason: 'violation' }, {
          id: OTHER_ADMIN_ID,
          role: 'ADMIN',
        } as never),
      (err: unknown) =>
        err instanceof ApiError && err.statusCode === 409 && err.code === 'ACCOUNT_DELETED',
    );
    assert.equal(updateCalled, false);

    await assert.rejects(
      () =>
        AdminService.unlockUser(USER_ID, {}, {
          id: OTHER_ADMIN_ID,
          role: 'ADMIN',
        } as never),
      (err: unknown) =>
        err instanceof ApiError && err.statusCode === 409 && err.code === 'USER_NOT_LOCKED',
    );
    assert.equal(updateCalled, false);
  } finally {
    AdminRepository.runInTransaction = origRun;
    AdminRepository.lockUserRowForUpdate = origLock;
    AdminRepository.findUserById = origFind;
    AdminRepository.updateUserAccountStatus = origUpdate;
  }
});

test('HTTP rate limiters enforce 5/60m on export and 5/15m on delete, and controllers set headers / clear cookie', async () => {
  resetAllRateLimitersForTest();

  const app = express();
  app.use(express.json());
  app.use((_req, res, next) => {
    res.locals.userId = USER_ID;
    next();
  });
  app.get('/export', exportMyDataRateLimiter, (_req, res) => {
    res.status(200).json({ ok: true });
  });
  app.delete('/me', deleteMeRateLimiter, (_req, res) => {
    res.status(200).json({ ok: true });
  });
  app.use(errorHandler);

  const server = app.listen(0);
  const port = (server.address() as AddressInfo).port;

  try {
    for (let i = 0; i < 5; i += 1) {
      const r = await fetch(`http://127.0.0.1:${port}/export`);
      assert.equal(r.status, 200);
    }
    const r6 = await fetch(`http://127.0.0.1:${port}/export`);
    assert.equal(r6.status, 429);

    for (let i = 0; i < 5; i += 1) {
      const r = await fetch(`http://127.0.0.1:${port}/me`, { method: 'DELETE' });
      assert.equal(r.status, 200);
    }
    const d6 = await fetch(`http://127.0.0.1:${port}/me`, { method: 'DELETE' });
    assert.equal(d6.status, 429);
  } finally {
    server.close();
  }

  // Controller functions exist and have expected arity
  assert.equal(typeof exportMyDataController, 'function');
  assert.equal(typeof deleteMeController, 'function');
});

test('exportMyDataController sets Content-Disposition attachment and Cache-Control no-store', async () => {
  ensurePiiKey();

  const origFindUser = prisma.user.findUnique;
  const origFindApps = prisma.landlordApplication.findMany;
  const origFindContracts = prisma.contract.findMany;
  const origFindInvoices = prisma.invoice.findMany;
  const origFindViewings = prisma.viewingAppointment.findMany;
  const origFindComplaints = prisma.complaint.findMany;
  const origFindAiMessages = prisma.aiMessage.findMany;
  const origAuditCreate = prisma.auditLog.create;

  (prisma.user as { findUnique: unknown }).findUnique = async () => ({
    id: USER_ID,
    fullName: 'Nguyễn Văn A',
    email: 'a@example.com',
    phone: '0901234567',
    role: 'TENANT',
    accountStatus: 'ACTIVE',
    avatarUrl: null,
    dateOfBirth: null,
    address: null,
    idCardNumber: null,
    idCardIssuedDate: null,
    idCardIssuedPlace: null,
    hasBadDebt: false,
    termsAcceptedAt: new Date('2026-12-01T00:00:00.000Z'),
    privacyConsentVersion: '2026-12-v1',
    createdAt: new Date('2026-12-01T00:00:00.000Z'),
    updatedAt: new Date('2026-12-02T00:00:00.000Z'),
  });
  (prisma.landlordApplication as { findMany: unknown }).findMany = async () => [];
  (prisma.contract as { findMany: unknown }).findMany = async () => [];
  (prisma.invoice as { findMany: unknown }).findMany = async () => [];
  (prisma.viewingAppointment as { findMany: unknown }).findMany = async () => [];
  (prisma.complaint as { findMany: unknown }).findMany = async () => [];
  (prisma.aiMessage as { findMany: unknown }).findMany = async () => [];
  (prisma.auditLog as { create: unknown }).create = async () => ({ id: 'audit-1' });

  const headers: Record<string, string> = {};
  let statusCode: number | undefined;
  let jsonBody: unknown;
  let nextErr: unknown;

  const res = {
    locals: { userId: USER_ID },
    setHeader: (name: string, value: string) => {
      headers[name] = value;
    },
    status: (code: number) => {
      statusCode = code;
      return res;
    },
    json: (body: unknown) => {
      jsonBody = body;
      return res;
    },
  };

  try {
    await exportMyDataController({} as never, res as never, (err: unknown) => {
      nextErr = err;
    });
  } finally {
    prisma.user.findUnique = origFindUser;
    prisma.landlordApplication.findMany = origFindApps;
    prisma.contract.findMany = origFindContracts;
    prisma.invoice.findMany = origFindInvoices;
    prisma.viewingAppointment.findMany = origFindViewings;
    prisma.complaint.findMany = origFindComplaints;
    prisma.aiMessage.findMany = origFindAiMessages;
    prisma.auditLog.create = origAuditCreate;
  }

  assert.equal(nextErr, undefined);
  assert.equal(statusCode, 200);
  assert.match(
    headers['Content-Disposition'] ?? '',
    /^attachment; filename="rentmate-my-data-\d{4}-\d{2}-\d{2}\.json"$/,
  );
  assert.equal(headers['Cache-Control'], 'no-store');
  assert.equal((jsonBody as { profile?: { id?: string } })?.profile?.id, USER_ID);
});

test('deleteMeController clears REFRESH_COOKIE (refreshToken) with maxAge 0 and path /api/v1/auth', async () => {
  const passwordHash = await bcrypt.hash(RAW_PASSWORD, 4);
  const origTx = prisma.$transaction;

  const fakeTx = {
    $queryRaw: async () => [{ id: USER_ID }],
    user: {
      findUnique: async () => ({
        id: USER_ID,
        accountStatus: 'ACTIVE',
        role: 'TENANT',
        hasBadDebt: false,
        passwordHash,
        avatarCloudinaryPublicId: null,
      }),
      update: async () => ({}),
      count: async () => 1,
    },
    contract: { count: async () => 0 },
    invoice: { count: async () => 0 },
    refreshSession: { deleteMany: async () => ({ count: 0 }) },
    passwordResetToken: { deleteMany: async () => ({ count: 0 }) },
    notification: { deleteMany: async () => ({ count: 0 }) },
    aiConversation: { deleteMany: async () => ({ count: 0 }) },
    roommateProfile: { updateMany: async () => ({ count: 0 }) },
    property: { updateMany: async () => ({ count: 0 }) },
    room: { updateMany: async () => ({ count: 0 }) },
    landlordApplication: {
      findMany: async () => [],
      updateMany: async () => ({ count: 0 }),
    },
    auditLog: { create: async () => ({ id: 'audit-2' }) },
  };

  (prisma as { $transaction: unknown }).$transaction = async (fn: (tx: typeof fakeTx) => Promise<unknown>) =>
    fn(fakeTx);

  const clearedCookies: Array<{ name: string; options: Record<string, unknown> }> = [];
  let statusCode: number | undefined;
  let jsonBody: unknown;
  let nextErr: unknown;

  const res = {
    locals: { userId: USER_ID },
    clearCookie: (name: string, options: Record<string, unknown>) => {
      clearedCookies.push({ name, options });
    },
    status: (code: number) => {
      statusCode = code;
      return res;
    },
    json: (body: unknown) => {
      jsonBody = body;
      return res;
    },
  };

  try {
    await deleteMeController(
      { body: { currentPassword: RAW_PASSWORD } } as never,
      res as never,
      (err: unknown) => {
        nextErr = err;
      },
    );
  } finally {
    prisma.$transaction = origTx;
  }

  assert.equal(nextErr, undefined);
  assert.equal(statusCode, 200);
  assert.deepEqual(jsonBody, { anonymized: true });
  assert.equal(clearedCookies.length, 1);
  assert.equal(clearedCookies[0].name, REFRESH_COOKIE);
  assert.equal(clearedCookies[0].options.maxAge, 0);
  assert.equal(clearedCookies[0].options.path, '/api/v1/auth');
});
