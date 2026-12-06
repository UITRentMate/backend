import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import {
  AUDIT_ACTION,
  COMPLAINT_REASON_CODE,
  COMPLAINT_STATUS,
  OPEN_COMPLAINT_STATUSES,
} from '../../src/common/constants/admin-complaint.constants';
import {
  mapComplaintDetail,
  mapComplaintListItem,
  mapEvidenceHistory,
} from '../../src/modules/complaints/complaint.mapper';
import { ComplaintRepository } from '../../src/modules/complaints/complaint.repository';
import {
  COMPLAINT_EVIDENCE_SUBMITTED_AUDIT_ACTION,
  type ComplaintDetailRow,
  type ComplaintEvidenceAuditRow,
  type ComplaintListRow,
  type PrismaDbClient,
} from '../../src/modules/complaints/complaint.types';

const UUID_1 = '11111111-2222-4333-8444-555555555555';
const UUID_2 = '22222222-3333-4444-8555-666666666666';
const UUID_3 = '33333333-4444-4555-8666-777777777777';
const UUID_4 = '44444444-5555-4666-8777-888888888888';
const UUID_5 = '55555555-6666-4777-8888-999999999999';

function userRowWithSensitiveFields(id: string, fullName: string, role: string) {
  return {
    id,
    fullName,
    avatarUrl: null,
    role,
    // Cố tình đính kèm field nhạy cảm để xác minh mapper loại bỏ hoàn toàn
    passwordHash: 'hashed-secret',
    password_hash: 'hashed-secret-snake',
    email: 'leak@example.com',
    phone: '0901234567',
    idCardNumber: '079099000111',
  } as any;
}

describe('Complaint Mapper', () => {
  test('mapComplaintListItem & mapComplaintDetail: formats dates, nullable fields, and enforces Privacy-by-Default', () => {
    const createdAt = new Date('2026-12-01T10:00:00.000Z');
    const updatedAt = new Date('2026-12-02T12:30:00.000Z');

    const listRow: ComplaintListRow = {
      id: UUID_1,
      subject: 'Tranh chấp tiền cọc thanh lý',
      reason: COMPLAINT_REASON_CODE.LIQUIDATION_DISPUTE,
      status: COMPLAINT_STATUS.INVESTIGATING,
      originTicketId: null,
      contractId: UUID_2,
      evidenceUrl: 'https://res.cloudinary.com/demo/image/upload/v1/initial.webp',
      extraEvidenceUrl: null,
      createdAt,
      updatedAt,
      reporter: userRowWithSensitiveFields(UUID_3, 'Nguyễn Văn A', 'TENANT'),
      targetUser: userRowWithSensitiveFields(UUID_4, 'Trần Chủ Trọ', 'LANDLORD'),
      targetRoom: {
        id: UUID_5,
        roomCode: 'P.101',
        property: { id: '66666666-7777-4888-8999-aaaaaaaaaaaa', name: 'Nhà trọ Xanh' },
      },
      handledBy: userRowWithSensitiveFields('77777777-8888-4999-8aaa-bbbbbbbbbbbb', 'Admin 1', 'ADMIN'),
    };

    const listDto = mapComplaintListItem(listRow);
    assert.equal(listDto.hasEvidence, true);
    assert.equal(listDto.hasExtraEvidence, false);
    assert.equal(listDto.createdAt, createdAt.toISOString());
    assert.equal(listDto.updatedAt, updatedAt.toISOString());
    assert.deepEqual(Object.keys(listDto.reporter).sort(), ['avatarUrl', 'fullName', 'id', 'role']);
    assert.deepEqual(Object.keys(listDto.targetUser!).sort(), ['avatarUrl', 'fullName', 'id', 'role']);
    assert.deepEqual(Object.keys(listDto.handledBy!).sort(), ['avatarUrl', 'fullName', 'id', 'role']);

    const listSerialized = JSON.stringify(listDto);
    for (const forbidden of ['passwordHash', 'password_hash', 'leak@example.com', '0901234567', '079099000111']) {
      assert.equal(listSerialized.includes(forbidden), false, `Leaked field: ${forbidden}`);
    }

    const detailRow: ComplaintDetailRow = {
      id: UUID_1,
      reporterId: UUID_3,
      targetUserId: UUID_4,
      targetRoomId: null,
      originTicketId: UUID_5,
      contractId: UUID_2,
      subject: 'Tranh chấp tiền cọc thanh lý',
      reason: COMPLAINT_REASON_CODE.LIQUIDATION_DISPUTE,
      description: 'Chi tiết tranh chấp thanh lý hợp đồng.',
      evidenceUrl: 'https://res.cloudinary.com/demo/image/upload/v1/initial.webp',
      evidenceRequestMessage: 'Vui lòng gửi biên bản bàn giao.',
      extraEvidenceUrl: 'https://res.cloudinary.com/demo/image/upload/v1/extra.webp',
      evidenceNote: 'Đã đính kèm ảnh biên bản.',
      status: COMPLAINT_STATUS.NEED_MORE_INFO,
      handledById: null,
      resolution: null,
      createdAt,
      updatedAt,
      reporter: userRowWithSensitiveFields(UUID_3, 'Nguyễn Văn A', 'TENANT'),
      targetUser: null,
      targetRoom: null,
      originTicket: {
        id: UUID_5,
        title: 'Hỏng máy lạnh',
        status: 'OPEN',
        createdAt: new Date('2026-11-28T08:00:00.000Z'),
      },
      contract: {
        id: UUID_2,
        status: 'LIQUIDATING',
        startDate: new Date('2026-01-01T00:00:00.000Z'),
        endDate: new Date('2026-12-31T00:00:00.000Z'),
        liquidation: {
          id: '88888888-9999-4aaa-8bbb-cccccccccccc',
          status: 'DISPUTED',
        },
      },
      handledBy: null,
    };

    const detailDto = mapComplaintDetail(detailRow, []);
    assert.equal(detailDto.contract?.startDate, '2026-01-01');
    assert.equal(detailDto.contract?.endDate, '2026-12-31');
    assert.deepEqual(detailDto.contract?.liquidation, {
      id: '88888888-9999-4aaa-8bbb-cccccccccccc',
      status: 'DISPUTED',
    });
    assert.equal(detailDto.originTicket?.createdAt, '2026-11-28T08:00:00.000Z');
    assert.equal(detailDto.targetUser, null);
    assert.equal(detailDto.targetRoom, null);
    assert.equal(detailDto.handledBy, null);
    assert.deepEqual(detailDto.evidenceHistory, []);

    const detailSerialized = JSON.stringify(detailDto);
    assert.equal(detailSerialized.includes('passwordHash'), false);
    assert.equal(detailSerialized.includes('leak@example.com'), false);
  });

  test('mapEvidenceHistory: sorts ascending by createdAt and maps REQUESTED & SUBMITTED audit logs', () => {
    const logs: ComplaintEvidenceAuditRow[] = [
      {
        id: 'bbbbbbbb-0000-4000-8000-000000000002',
        actorId: UUID_2,
        action: COMPLAINT_EVIDENCE_SUBMITTED_AUDIT_ACTION,
        newData: {
          status: COMPLAINT_STATUS.INVESTIGATING,
          submittedById: UUID_2,
          evidenceUrl: 'https://res.cloudinary.com/demo/image/upload/v1/extra1.webp',
          evidenceNote: 'Gửi ảnh chứng minh lần 1',
        },
        createdAt: new Date('2026-12-03T10:00:00.000Z'),
      },
      {
        id: 'aaaaaaaa-0000-4000-8000-000000000001',
        actorId: UUID_1,
        action: AUDIT_ACTION.COMPLAINT_EVIDENCE_REQUESTED,
        newData: {
          status: COMPLAINT_STATUS.NEED_MORE_INFO,
          recipientUserId: UUID_2,
          message: 'Admin yêu cầu bổ sung ảnh hóa đơn',
        },
        createdAt: new Date('2026-12-02T10:00:00.000Z'),
      },
    ];

    const history = mapEvidenceHistory(logs);
    assert.deepEqual(history, [
      {
        type: 'EVIDENCE_REQUESTED',
        actorId: UUID_1,
        recipientUserId: UUID_2,
        message: 'Admin yêu cầu bổ sung ảnh hóa đơn',
        evidenceUrl: null,
        createdAt: '2026-12-02T10:00:00.000Z',
      },
      {
        type: 'EVIDENCE_SUBMITTED',
        actorId: UUID_2,
        recipientUserId: null,
        message: 'Gửi ảnh chứng minh lần 1',
        evidenceUrl: 'https://res.cloudinary.com/demo/image/upload/v1/extra1.webp',
        createdAt: '2026-12-03T10:00:00.000Z',
      },
    ]);
  });
});

describe('Complaint Repository — hasOpenComplaintForContract', () => {
  test('returns false immediately when contract is not found without querying complaints', async () => {
    let complaintCalled = false;
    const mockDb = {
      contract: {
        findUnique: async () => null,
      },
      complaint: {
        findFirst: async () => {
          complaintCalled = true;
          return { id: UUID_1 };
        },
      },
    } as unknown as PrismaDbClient;

    const result = await ComplaintRepository.hasOpenComplaintForContract(UUID_1, mockDb);
    assert.equal(result, false);
    assert.equal(complaintCalled, false);
  });

  test('queries open complaints matching contractId OR unlinked room complaint by contract parties after activatedAt/startDate', async () => {
    let capturedArgs: any = null;
    const activatedAt = new Date('2026-11-10T08:00:00.000Z');
    const startDate = new Date('2026-11-01T00:00:00.000Z');

    const mockDb = {
      contract: {
        findUnique: async () => ({
          id: UUID_1,
          roomId: UUID_2,
          tenantId: UUID_3,
          startDate,
          activatedAt,
          contractResidents: [{ userId: UUID_4 }, { userId: UUID_3 }],
        }),
      },
      complaint: {
        findFirst: async (args: unknown) => {
          capturedArgs = args;
          return { id: UUID_5 };
        },
      },
    } as unknown as PrismaDbClient;

    const hasOpen = await ComplaintRepository.hasOpenComplaintForContract(UUID_1, mockDb);
    assert.equal(hasOpen, true);
    assert.deepEqual(capturedArgs, {
      where: {
        status: { in: [...OPEN_COMPLAINT_STATUSES] },
        OR: [
          { contractId: UUID_1 },
          {
            contractId: null,
            targetRoomId: UUID_2,
            createdAt: { gte: activatedAt },
            OR: [
              { reporterId: { in: [UUID_3, UUID_4] } },
              { targetUserId: { in: [UUID_3, UUID_4] } },
            ],
          },
        ],
      },
      select: { id: true },
    });

    // Falls back to startDate when activatedAt is null
    let capturedFallbackArgs: any = null;
    const mockDbFallback = {
      contract: {
        findUnique: async () => ({
          id: UUID_1,
          roomId: UUID_2,
          tenantId: UUID_3,
          startDate,
          activatedAt: null,
          contractResidents: [],
        }),
      },
      complaint: {
        findFirst: async (args: unknown) => {
          capturedFallbackArgs = args;
          return null;
        },
      },
    } as unknown as PrismaDbClient;

    const hasOpenFallback = await ComplaintRepository.hasOpenComplaintForContract(
      UUID_1,
      mockDbFallback,
    );
    assert.equal(hasOpenFallback, false);
    assert.equal(capturedFallbackArgs.where.OR[1].createdAt.gte, startDate);
  });
});
