import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, test } from 'node:test';
import {
  AUDIT_ACTION,
  AUDIT_ENTITY_TYPE,
  COMPLAINT_REASON_CODE,
  COMPLAINT_STATUS,
} from '../../src/common/constants/admin-complaint.constants';
import {
  CONTRACT_STATUS,
  NOTIFICATION_EVENT_TYPE,
  REPAIR_TICKET_STATUS,
} from '../../src/common/constants/phase3-status';
import { ApiError } from '../../src/common/errors/api-error';
import type { CurrentUser } from '../../src/common/middleware/require-role';
import { ComplaintRepository } from '../../src/modules/complaints/complaint.repository';
import { ComplaintService } from '../../src/modules/complaints/complaint.service';
import type {
  ComplaintDetailRow,
  ComplaintListRow,
  ContractTargetRow,
  OriginTicketContextRow,
} from '../../src/modules/complaints/complaint.types';
import { mediaService } from '../../src/modules/media/media.service';

const TENANT_ID = '11111111-1111-4111-8111-111111111111';
const LANDLORD_ID = '22222222-2222-4222-8222-222222222222';
const ADMIN_ID = '33333333-3333-4333-8333-333333333333';
const OUTSIDER_ID = '44444444-4444-4444-8444-444444444444';
const PROP_ID = '55555555-5555-4555-8555-555555555555';
const ROOM_ID = '66666666-6666-4666-8666-666666666666';
const CONTRACT_ID = '77777777-7777-4777-8777-777777777777';
const TICKET_ID = '88888888-8888-4888-8888-888888888888';
const COMPLAINT_ID = '99999999-9999-4999-8999-999999999999';

const TENANT_USER: CurrentUser = {
  id: TENANT_ID,
  role: 'TENANT',
  accountStatus: 'ACTIVE',
  fullName: 'Tenant Active',
};

const LANDLORD_USER: CurrentUser = {
  id: LANDLORD_ID,
  role: 'LANDLORD',
  accountStatus: 'ACTIVE',
  fullName: 'Landlord Active',
};

const ADMIN_USER: CurrentUser = {
  id: ADMIN_ID,
  role: 'ADMIN',
  accountStatus: 'ACTIVE',
  fullName: 'Admin Active',
};

const VALID_PNG_BUFFER = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00,
]);

function makeFakeFile(): Express.Multer.File {
  return {
    fieldname: 'evidence',
    originalname: 'proof.png',
    encoding: '7bit',
    mimetype: 'image/png',
    size: VALID_PNG_BUFFER.length,
    buffer: VALID_PNG_BUFFER,
    destination: '',
    filename: 'proof.png',
    path: '',
    stream: null as unknown as Express.Multer.File['stream'],
  };
}

function makeDetailRow(overrides: Partial<ComplaintDetailRow> = {}): ComplaintDetailRow {
  const now = new Date('2026-12-05T10:00:00.000Z');
  return {
    id: COMPLAINT_ID,
    reporterId: TENANT_ID,
    targetUserId: LANDLORD_ID,
    targetRoomId: ROOM_ID,
    originTicketId: null,
    contractId: CONTRACT_ID,
    subject: 'Khiếu nại mẫu hợp lệ',
    reason: COMPLAINT_REASON_CODE.OTHER,
    description: 'Mô tả khiếu nại chi tiết hợp lệ.',
    evidenceUrl: null,
    evidenceRequestMessage: null,
    extraEvidenceUrl: null,
    evidenceNote: null,
    status: COMPLAINT_STATUS.SUBMITTED,
    handledById: null,
    resolution: null,
    createdAt: now,
    updatedAt: now,
    reporter: { id: TENANT_ID, fullName: 'Tenant Active', avatarUrl: null, role: 'TENANT' },
    targetUser: { id: LANDLORD_ID, fullName: 'Landlord Active', avatarUrl: null, role: 'LANDLORD' },
    targetRoom: {
      id: ROOM_ID,
      roomCode: 'P.101',
      property: { id: PROP_ID, name: 'Nhà trọ Xanh' },
    },
    originTicket: null,
    contract: {
      id: CONTRACT_ID,
      status: CONTRACT_STATUS.ACTIVE,
      startDate: new Date('2026-01-01'),
      endDate: new Date('2026-12-31'),
      liquidation: null,
    },
    handledBy: null,
    ...overrides,
  };
}

const restorers: Array<() => void> = [];
afterEach(() => {
  while (restorers.length > 0) {
    restorers.pop()!();
  }
});

function stubMethod<T extends object, K extends keyof T>(
  target: T,
  key: K,
  impl: T[K],
): void {
  const original = target[key];
  target[key] = impl;
  restorers.push(() => {
    target[key] = original;
  });
}

async function assertApiErrorAsync(
  fn: () => Promise<unknown>,
  statusCode: number,
  code: string,
): Promise<void> {
  await assert.rejects(fn, (err: unknown) => {
    assert(err instanceof ApiError, `Expected ApiError, got ${String(err)}`);
    assert.equal(err.statusCode, statusCode);
    assert.equal(err.code, code);
    return true;
  });
}

function stubDefaultRepoTx(): {
  audits: any[];
  notifications: any[];
  createdInputs: any[];
} {
  const audits: any[] = [];
  const notifications: any[] = [];
  const createdInputs: any[] = [];

  stubMethod(ComplaintRepository, 'withTransaction', async (fn) => fn({} as any));
  stubMethod(ComplaintRepository, 'lockRepairTicketRow', async () => true);
  stubMethod(ComplaintRepository, 'lockContractRow', async () => true);
  stubMethod(ComplaintRepository, 'findActiveAdminIds', async () => [ADMIN_ID]);
  stubMethod(ComplaintRepository, 'recordComplaintAudit', async (_tx, input) => {
    audits.push(input);
  });
  stubMethod(ComplaintRepository, 'createComplaintNotifications', async (_tx, inputs) => {
    notifications.push(...inputs);
  });
  stubMethod(ComplaintRepository, 'createComplaint', async (_tx, data) => {
    createdInputs.push(data);
    return makeDetailRow({
      id: data.id,
      reporterId: data.reporterId,
      targetUserId: data.targetUserId,
      targetRoomId: data.targetRoomId,
      originTicketId: data.originTicketId,
      contractId: data.contractId,
      subject: data.subject,
      reason: data.reason,
      description: data.description,
      evidenceUrl: data.evidenceUrl,
      status: data.status,
    });
  });

  return { audits, notifications, createdInputs };
}

describe('ComplaintService — Architecture & Part 1 (Create / List / Detail)', () => {
  test('static architecture guard: complaint.service.ts does not import prisma directly', () => {
    const servicePath = path.resolve(
      __dirname,
      '../../src/modules/complaints/complaint.service.ts',
    );
    const source = fs.readFileSync(servicePath, 'utf8');
    assert.equal(source.includes('infrastructure/database/prisma'), false);
    assert.equal(/\bprisma\./.test(source), false);
  });

  test('originTicketId branch: rejects < 72h without uploading to Cloudinary and rejects non-OPEN tickets', async () => {
    let uploadCalled = false;
    stubMethod(mediaService, 'uploadStream', async () => {
      uploadCalled = true;
      return { secureUrl: 'https://x.test/a.webp', publicId: 'a' };
    });

    const tooEarlyTicket: OriginTicketContextRow = {
      id: TICKET_ID,
      propertyId: PROP_ID,
      roomId: ROOM_ID,
      createdById: TENANT_ID,
      title: 'Máy lạnh hỏng',
      status: REPAIR_TICKET_STATUS.OPEN,
      createdAt: new Date(Date.now() - (71 * 60 + 59) * 60 * 1000),
      property: { id: PROP_ID, landlordId: LANDLORD_ID },
      room: { id: ROOM_ID },
    };

    stubMethod(ComplaintRepository, 'findOriginTicketContext', async () => tooEarlyTicket);
    stubMethod(
      ComplaintRepository,
      'findResidentActiveOrLiquidatingContractForRoom',
      async () => ({ id: CONTRACT_ID }),
    );
    stubMethod(ComplaintRepository, 'findOpenComplaintByOriginTicketId', async () => null);

    await assertApiErrorAsync(
      () =>
        ComplaintService.createComplaint(
          {
            originTicketId: TICKET_ID,
            reason: COMPLAINT_REASON_CODE.UNRESOLVED_REPAIR_72H,
            subject: 'Quá hạn 72h chưa sửa',
            description: 'Đã tạo phiếu sửa chữa gần 72h nhưng chưa tiếp nhận.',
          },
          makeFakeFile(),
          TENANT_USER,
        ),
      422,
      'REPAIR_ESCALATION_TOO_EARLY',
    );
    assert.equal(uploadCalled, false);

    stubMethod(ComplaintRepository, 'findOriginTicketContext', async () => ({
      ...tooEarlyTicket,
      status: REPAIR_TICKET_STATUS.IN_PROGRESS,
      createdAt: new Date(Date.now() - 80 * 60 * 60 * 1000),
    }));

    await assertApiErrorAsync(
      () =>
        ComplaintService.createComplaint(
          {
            originTicketId: TICKET_ID,
            reason: COMPLAINT_REASON_CODE.UNRESOLVED_REPAIR_72H,
            subject: 'Sự cố đang xử lý',
            description: 'Kiểm tra từ chối khi phiếu không còn trạng thái OPEN.',
          },
          undefined,
          TENANT_USER,
        ),
      422,
      'REPAIR_TICKET_NOT_ESCALATABLE',
    );
  });

  test('originTicketId branch: private room >= 72h derives targets, skips contractId if creator left, and handles common area', async () => {
    const oldTicket: OriginTicketContextRow = {
      id: TICKET_ID,
      propertyId: PROP_ID,
      roomId: ROOM_ID,
      createdById: TENANT_ID,
      title: 'Rò rỉ nước',
      status: REPAIR_TICKET_STATUS.OPEN,
      createdAt: new Date(Date.now() - 73 * 60 * 60 * 1000),
      property: { id: PROP_ID, landlordId: LANDLORD_ID },
      room: { id: ROOM_ID },
    };

    // Case 1: creator still active/liquidating resident -> attaches contractId
    let state1 = stubDefaultRepoTx();
    stubMethod(ComplaintRepository, 'findOriginTicketContext', async () => oldTicket);
    stubMethod(
      ComplaintRepository,
      'findResidentActiveOrLiquidatingContractForRoom',
      async () => ({ id: CONTRACT_ID }),
    );
    stubMethod(ComplaintRepository, 'findOpenComplaintByOriginTicketId', async () => null);

    await ComplaintService.createComplaint(
      {
        originTicketId: TICKET_ID,
        reason: COMPLAINT_REASON_CODE.UNRESOLVED_REPAIR_72H,
        subject: 'Sự cố phòng riêng quá 72h',
        description: 'Phiếu sự cố phòng riêng mở quá 72 giờ chưa tiếp nhận.',
      },
      undefined,
      TENANT_USER,
    );
    assert.equal(state1.createdInputs[0].targetRoomId, ROOM_ID);
    assert.equal(state1.createdInputs[0].targetUserId, LANDLORD_ID);
    assert.equal(state1.createdInputs[0].contractId, CONTRACT_ID);

    // Case 2: creator terminated & no longer resident -> contractId = null (does not bind new tenant's contract)
    state1 = stubDefaultRepoTx();
    stubMethod(
      ComplaintRepository,
      'findResidentActiveOrLiquidatingContractForRoom',
      async () => null,
    );
    await ComplaintService.createComplaint(
      {
        originTicketId: TICKET_ID,
        reason: COMPLAINT_REASON_CODE.UNRESOLVED_REPAIR_72H,
        subject: 'Người cũ leo thang sự cố',
        description: 'Người tạo phiếu đã thanh lý nên không gắn nhầm hợp đồng mới.',
      },
      undefined,
      TENANT_USER,
    );
    assert.equal(state1.createdInputs[0].targetRoomId, ROOM_ID);
    assert.equal(state1.createdInputs[0].contractId, null);

    // Case 3: common area (roomId = null) -> targetRoomId = null, contractId = null
    state1 = stubDefaultRepoTx();
    stubMethod(ComplaintRepository, 'findOriginTicketContext', async () => ({
      ...oldTicket,
      roomId: null,
      room: null,
    }));
    stubMethod(
      ComplaintRepository,
      'hasActiveOrLiquidatingResidencyForProperty',
      async () => true,
    );
    await ComplaintService.createComplaint(
      {
        originTicketId: TICKET_ID,
        reason: COMPLAINT_REASON_CODE.UNRESOLVED_REPAIR_72H,
        subject: 'Sự cố hành lang quá 72h',
        description: 'Đèn hành lang khu trọ hỏng hơn 72 giờ chưa sửa chữa.',
      },
      undefined,
      TENANT_USER,
    );
    assert.equal(state1.createdInputs[0].targetRoomId, null);
    assert.equal(state1.createdInputs[0].contractId, null);
    assert.equal(state1.createdInputs[0].targetUserId, LANDLORD_ID);

    // Case 4: mismatched targetRoomId / targetUserId -> 400 VALIDATION_ERROR
    stubMethod(ComplaintRepository, 'findOriginTicketContext', async () => oldTicket);
    stubMethod(
      ComplaintRepository,
      'findResidentActiveOrLiquidatingContractForRoom',
      async () => ({ id: CONTRACT_ID }),
    );
    await assertApiErrorAsync(
      () =>
        ComplaintService.createComplaint(
          {
            originTicketId: TICKET_ID,
            targetUserId: OUTSIDER_ID,
            reason: COMPLAINT_REASON_CODE.UNRESOLVED_REPAIR_72H,
            subject: 'Sai targetUserId',
            description: 'Client gửi targetUserId lệch với chủ khu trọ của phiếu.',
          },
          undefined,
          TENANT_USER,
        ),
      400,
      'VALIDATION_ERROR',
    );

    // Case 5: LANDLORD or outsider calling originTicketId -> 404 REPAIR_TICKET_NOT_FOUND
    await assertApiErrorAsync(
      () =>
        ComplaintService.createComplaint(
          {
            originTicketId: TICKET_ID,
            reason: COMPLAINT_REASON_CODE.UNRESOLVED_REPAIR_72H,
            subject: 'Chủ trọ gọi leo thang',
            description: 'Chủ trọ không có quyền leo thang phiếu sự cố.',
          },
          undefined,
          LANDLORD_USER,
        ),
      404,
      'REPAIR_TICKET_NOT_FOUND',
    );

    stubMethod(
      ComplaintRepository,
      'findResidentActiveOrLiquidatingContractForRoom',
      async () => null,
    );
    await assertApiErrorAsync(
      () =>
        ComplaintService.createComplaint(
          {
            originTicketId: TICKET_ID,
            reason: COMPLAINT_REASON_CODE.UNRESOLVED_REPAIR_72H,
            subject: 'Người ngoài leo thang',
            description: 'Người ngoài không được thấy phiếu sự cố của phòng khác.',
          },
          undefined,
          { ...TENANT_USER, id: OUTSIDER_ID },
        ),
      404,
      'REPAIR_TICKET_NOT_FOUND',
    );

    // Case 6: Duplicate open complaint on originTicketId -> 409 DUPLICATE_OPEN_COMPLAINT
    stubMethod(
      ComplaintRepository,
      'findResidentActiveOrLiquidatingContractForRoom',
      async () => ({ id: CONTRACT_ID }),
    );
    stubMethod(ComplaintRepository, 'findOpenComplaintByOriginTicketId', async () => ({
      id: COMPLAINT_ID,
    }));
    await assertApiErrorAsync(
      () =>
        ComplaintService.createComplaint(
          {
            originTicketId: TICKET_ID,
            reason: COMPLAINT_REASON_CODE.UNRESOLVED_REPAIR_72H,
            subject: 'Trùng đơn leo thang',
            description: 'Phiếu này đã có khiếu nại đang mở trước đó.',
          },
          undefined,
          TENANT_USER,
        ),
      409,
      'DUPLICATE_OPEN_COMPLAINT',
    );
  });

  test('contractId branch: tenant/landlord derivation, DRAFT blocked, outsider/CO_RESIDENT 404, duplicate 409', async () => {
    const baseContract: ContractTargetRow = {
      id: CONTRACT_ID,
      roomId: ROOM_ID,
      tenantId: TENANT_ID,
      status: CONTRACT_STATUS.LIQUIDATING,
      room: { id: ROOM_ID, property: { id: PROP_ID, landlordId: LANDLORD_ID } },
    };

    // Tenant -> targetUserId = landlordId
    let state = stubDefaultRepoTx();
    stubMethod(ComplaintRepository, 'findContractTargetById', async () => baseContract);
    stubMethod(ComplaintRepository, 'findOpenComplaintByContractReason', async () => null);
    await ComplaintService.createComplaint(
      {
        contractId: CONTRACT_ID,
        reason: COMPLAINT_REASON_CODE.LIQUIDATION_DISPUTE,
        subject: 'Tranh chấp thanh lý từ người thuê',
        description: 'Chủ trọ tính phí sửa chữa không hợp lý khi thanh lý.',
      },
      undefined,
      TENANT_USER,
    );
    assert.equal(state.createdInputs[0].targetUserId, LANDLORD_ID);
    assert.equal(state.createdInputs[0].targetRoomId, ROOM_ID);

    // Landlord -> targetUserId = tenantId (even on TERMINATED contract)
    state = stubDefaultRepoTx();
    stubMethod(ComplaintRepository, 'findContractTargetById', async () => ({
      ...baseContract,
      status: CONTRACT_STATUS.TERMINATED,
    }));
    await ComplaintService.createComplaint(
      {
        contractId: CONTRACT_ID,
        reason: COMPLAINT_REASON_CODE.LIQUIDATION_DISPUTE,
        subject: 'Tranh chấp từ chủ trọ',
        description: 'Người thuê chưa bàn giao đủ chìa khóa và thiết bị phòng.',
      },
      undefined,
      LANDLORD_USER,
    );
    assert.equal(state.createdInputs[0].targetUserId, TENANT_ID);

    // Outsider / CO_RESIDENT -> 404 CONTRACT_NOT_FOUND
    await assertApiErrorAsync(
      () =>
        ComplaintService.createComplaint(
          {
            contractId: CONTRACT_ID,
            reason: COMPLAINT_REASON_CODE.OTHER,
            subject: 'Người ở cùng gửi qua contractId',
            description: 'Người không đứng tên hợp đồng bị chặn Anti-IDOR 404.',
          },
          undefined,
          { ...TENANT_USER, id: OUTSIDER_ID },
        ),
      404,
      'CONTRACT_NOT_FOUND',
    );

    // DRAFT -> 422 INVALID_CONTRACT_STATUS
    stubMethod(ComplaintRepository, 'findContractTargetById', async () => ({
      ...baseContract,
      status: CONTRACT_STATUS.DRAFT,
    }));
    await assertApiErrorAsync(
      () =>
        ComplaintService.createComplaint(
          {
            contractId: CONTRACT_ID,
            reason: COMPLAINT_REASON_CODE.OTHER,
            subject: 'Khiếu nại hợp đồng nháp',
            description: 'Hợp đồng đang ở trạng thái DRAFT không được khiếu nại.',
          },
          undefined,
          TENANT_USER,
        ),
      422,
      'INVALID_CONTRACT_STATUS',
    );

    // Duplicate (reporterId, contractId, reason) -> 409 DUPLICATE_OPEN_COMPLAINT
    stubMethod(ComplaintRepository, 'findContractTargetById', async () => baseContract);
    stubMethod(ComplaintRepository, 'findOpenComplaintByContractReason', async () => ({
      id: COMPLAINT_ID,
    }));
    await assertApiErrorAsync(
      () =>
        ComplaintService.createComplaint(
          {
            contractId: CONTRACT_ID,
            reason: COMPLAINT_REASON_CODE.LIQUIDATION_DISPUTE,
            subject: 'Trùng lý do trên hợp đồng',
            description: 'Cùng một lý do đang mở trên hợp đồng phải bị chặn.',
          },
          undefined,
          TENANT_USER,
        ),
      409,
      'DUPLICATE_OPEN_COMPLAINT',
    );
  });

  test('targetRoomId & targetUserId branches: self/ADMIN blocked, LOCKED target allowed (BP-05)', async () => {
    stubDefaultRepoTx();
    stubMethod(ComplaintRepository, 'findRoomTargetById', async () => ({
      id: ROOM_ID,
      property: { id: PROP_ID, landlordId: LANDLORD_ID },
    }));

    // Landlord complaining own room -> 422 CANNOT_COMPLAINT_SELF
    await assertApiErrorAsync(
      () =>
        ComplaintService.createComplaint(
          {
            targetRoomId: ROOM_ID,
            reason: COMPLAINT_REASON_CODE.OTHER,
            subject: 'Tự khiếu nại phòng mình',
            description: 'Chủ phòng không thể tự gửi khiếu nại phòng của mình.',
          },
          undefined,
          LANDLORD_USER,
        ),
      422,
      'CANNOT_COMPLAINT_SELF',
    );

    // Self targetUserId -> 422 CANNOT_COMPLAINT_SELF
    await assertApiErrorAsync(
      () =>
        ComplaintService.createComplaint(
          {
            targetUserId: TENANT_ID,
            reason: COMPLAINT_REASON_CODE.OTHER,
            subject: 'Tự khiếu nại bản thân',
            description: 'Không thể tự gửi khiếu nại chính tài khoản của mình.',
          },
          undefined,
          TENANT_USER,
        ),
      422,
      'CANNOT_COMPLAINT_SELF',
    );

    // Target ADMIN -> 422 CANNOT_COMPLAINT_ADMIN
    stubMethod(ComplaintRepository, 'findUserTargetById', async () => ({
      id: ADMIN_ID,
      role: 'ADMIN',
      accountStatus: 'ACTIVE',
    }));
    await assertApiErrorAsync(
      () =>
        ComplaintService.createComplaint(
          {
            targetUserId: ADMIN_ID,
            reason: COMPLAINT_REASON_CODE.OTHER,
            subject: 'Khiếu nại quản trị viên',
            description: 'Không cho phép tạo khiếu nại nhắm vào tài khoản ADMIN.',
          },
          undefined,
          TENANT_USER,
        ),
      422,
      'CANNOT_COMPLAINT_ADMIN',
    );

    // Target LOCKED user -> 201 success (BP-05)
    stubMethod(ComplaintRepository, 'findUserTargetById', async () => ({
      id: LANDLORD_ID,
      role: 'LANDLORD',
      accountStatus: 'LOCKED',
    }));
    const created = await ComplaintService.createComplaint(
      {
        targetUserId: LANDLORD_ID,
        reason: COMPLAINT_REASON_CODE.FRAUD,
        subject: 'Khiếu nại chủ trọ đã bị khóa',
        description: 'Người dùng ACTIVE vẫn khiếu nại được chủ trọ đang LOCKED.',
      },
      undefined,
      TENANT_USER,
    );
    assert.equal(created.status, COMPLAINT_STATUS.SUBMITTED);
  });

  test('Cloudinary upload + AuditLog + deduplicated Notifications + rollback on tx failure', async () => {
    const { audits, notifications } = stubDefaultRepoTx();
    stubMethod(ComplaintRepository, 'findUserTargetById', async () => ({
      id: LANDLORD_ID,
      role: 'LANDLORD',
      accountStatus: 'ACTIVE',
    }));
    // Include duplicate admin id and actor id to verify deduplication & self-exclusion
    stubMethod(ComplaintRepository, 'findActiveAdminIds', async () => [
      ADMIN_ID,
      ADMIN_ID,
      TENANT_ID,
    ]);

    let uploadedPublicId = '';
    stubMethod(mediaService, 'uploadStream', async (_buf, options) => {
      uploadedPublicId = options.publicId ?? '';
      return {
        secureUrl: `https://res.cloudinary.com/demo/image/upload/v1/${uploadedPublicId}.webp`,
        publicId: uploadedPublicId,
      };
    });

    const created = await ComplaintService.createComplaint(
      {
        targetUserId: LANDLORD_ID,
        reason: COMPLAINT_REASON_CODE.ILLEGAL_PRICE_CHANGE,
        subject: 'Tăng giá điện trái hợp đồng',
        description: 'Chủ trọ tự ý tăng giá điện từ 3500đ lên 4500đ/kWh.',
      },
      makeFakeFile(),
      TENANT_USER,
    );
    assert.ok(created.evidenceUrl?.includes('/initial_'));
    assert.equal(audits.length, 1);
    assert.equal(audits[0].entityType, AUDIT_ENTITY_TYPE.COMPLAINT);
    assert.equal(audits[0].action, AUDIT_ACTION.COMPLAINT_SUBMITTED);

    const recipients = notifications.map((n) => n.recipientId);
    assert.deepEqual(recipients.sort(), [LANDLORD_ID, ADMIN_ID].sort());
    assert.ok(notifications.every((n) => n.eventType === NOTIFICATION_EVENT_TYPE.COMPLAINT_SUBMITTED));

    // Rollback check when tx throws
    const deletedPublicIds: string[] = [];
    stubMethod(mediaService, 'deleteResource', async (publicId) => {
      deletedPublicIds.push(publicId);
      return true;
    });
    stubMethod(ComplaintRepository, 'withTransaction', async () => {
      throw new Error('DB deadlock');
    });

    await assert.rejects(
      () =>
        ComplaintService.createComplaint(
          {
            targetUserId: LANDLORD_ID,
            reason: COMPLAINT_REASON_CODE.OTHER,
            subject: 'Rollback ảnh khi DB lỗi',
            description: 'Khi transaction lỗi phải xóa ảnh đã upload lên Cloudinary.',
          },
          makeFakeFile(),
          TENANT_USER,
        ),
      /DB deadlock/,
    );
    assert.equal(deletedPublicIds.length, 1);
    assert.match(deletedPublicIds[0], /^rentmate\/complaints\/.+\/initial_/);
  });

  test('listComplaints & getComplaintDetail: ADMIN global scope, user OR scope, and 404 anti-IDOR', async () => {
    let capturedWhere: any = null;
    const sampleListRow: ComplaintListRow = {
      id: COMPLAINT_ID,
      subject: 'Mẫu danh sách',
      reason: COMPLAINT_REASON_CODE.OTHER,
      status: COMPLAINT_STATUS.SUBMITTED,
      originTicketId: null,
      contractId: CONTRACT_ID,
      evidenceUrl: null,
      extraEvidenceUrl: null,
      createdAt: new Date('2026-12-05T10:00:00.000Z'),
      updatedAt: new Date('2026-12-05T10:00:00.000Z'),
      reporter: { id: TENANT_ID, fullName: 'Tenant', avatarUrl: null, role: 'TENANT' },
      targetUser: { id: LANDLORD_ID, fullName: 'Landlord', avatarUrl: null, role: 'LANDLORD' },
      targetRoom: null,
      handledBy: null,
    };

    stubMethod(ComplaintRepository, 'findComplaintsPaginated', async (where) => {
      capturedWhere = where;
      return { items: [sampleListRow], total: 1 };
    });

    const adminList = await ComplaintService.listComplaints(
      { page: 1, limit: 20, status: COMPLAINT_STATUS.SUBMITTED },
      ADMIN_USER,
    );
    assert.equal(adminList.total, 1);
    assert.equal(adminList.totalPages, 1);
    assert.deepEqual(capturedWhere, { status: COMPLAINT_STATUS.SUBMITTED });

    await ComplaintService.listComplaints(
      { page: 2, limit: 10, keyword: 'tiền cọc' },
      TENANT_USER,
    );
    const serializedScope = JSON.stringify(capturedWhere);
    assert.ok(serializedScope.includes(TENANT_ID));
    assert.ok(serializedScope.includes('reporterId'));
    assert.ok(serializedScope.includes('targetUserId'));
    assert.ok(serializedScope.includes('tiền cọc'));

    // getComplaintDetail outside scope -> 404 COMPLAINT_NOT_FOUND
    stubMethod(ComplaintRepository, 'findComplaintDetailById', async () => null);
    stubMethod(ComplaintRepository, 'findEvidenceAuditLogs', async () => []);

    await assertApiErrorAsync(
      () => ComplaintService.getComplaintDetail(COMPLAINT_ID, TENANT_USER),
      404,
      'COMPLAINT_NOT_FOUND',
    );

    stubMethod(ComplaintRepository, 'findComplaintDetailById', async () => makeDetailRow());
    const detail = await ComplaintService.getComplaintDetail(COMPLAINT_ID, ADMIN_USER);
    assert.equal(detail.id, COMPLAINT_ID);
  });
});
