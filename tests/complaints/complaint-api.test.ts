import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { afterEach, describe, test } from 'node:test';
import { app } from '../../src/app';
import {
  COMPLAINT_REASON_CODE,
  COMPLAINT_STATUS,
} from '../../src/common/constants/admin-complaint.constants';
import { CONTRACT_STATUS } from '../../src/common/constants/phase3-status';
import { ApiError } from '../../src/common/errors/api-error';
import { prisma } from '../../src/infrastructure/database/prisma';
import { signAccessToken } from '../../src/modules/auth/auth.security';
import { ComplaintService } from '../../src/modules/complaints/complaint.service';
import type {
  ComplaintDetailDTO,
  PaginatedComplaintsDTO,
} from '../../src/modules/complaints/complaint.types';

process.env.JWT_SECRET = 'test-secret-must-have-at-least-thirty-two-bytes';

const COMPLAINT_ID = '11111111-2222-4333-8444-555555555555';
const CONTRACT_ID = '22222222-3333-4444-8555-666666666666';
const TICKET_ID = '33333333-4444-4555-8666-777777777777';
const PROP_ID = '44444444-5555-4666-8777-888888888888';
const ROOM_ID = '55555555-6666-4777-8888-999999999999';

const TENANT_USER = {
  id: '66666666-7777-4888-8999-aaaaaaaaaaaa',
  fullName: 'Tenant Active',
  role: 'TENANT',
  accountStatus: 'ACTIVE',
};

const LANDLORD_USER = {
  id: '77777777-8888-4999-8aaa-bbbbbbbbbbbb',
  fullName: 'Landlord Active',
  role: 'LANDLORD',
  accountStatus: 'ACTIVE',
};

const ADMIN_USER = {
  id: '88888888-9999-4aaa-8bbb-cccccccccccc',
  fullName: 'Admin Active',
  role: 'ADMIN',
  accountStatus: 'ACTIVE',
};

const LOCKED_USER = {
  id: '99999999-aaaa-4bbb-8ccc-dddddddddddd',
  fullName: 'Tenant Locked',
  role: 'TENANT',
  accountStatus: 'LOCKED',
};

const VALID_PNG_BYTES = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00,
]);

const SAMPLE_DETAIL_DTO: ComplaintDetailDTO = {
  id: COMPLAINT_ID,
  subject: 'Tranh chấp thanh lý tiền cọc',
  reason: COMPLAINT_REASON_CODE.LIQUIDATION_DISPUTE,
  description: 'Chủ trọ khấu trừ tiền cọc không có hóa đơn minh bạch.',
  status: COMPLAINT_STATUS.SUBMITTED,
  reporter: { id: TENANT_USER.id, fullName: TENANT_USER.fullName, avatarUrl: null, role: 'TENANT' },
  targetUser: {
    id: LANDLORD_USER.id,
    fullName: LANDLORD_USER.fullName,
    avatarUrl: null,
    role: 'LANDLORD',
  },
  targetRoom: {
    id: ROOM_ID,
    roomCode: 'P.101',
    property: { id: PROP_ID, name: 'Nhà trọ Hoa Mai' },
  },
  originTicket: null,
  contract: {
    id: CONTRACT_ID,
    status: CONTRACT_STATUS.LIQUIDATING,
    startDate: '2026-01-01',
    endDate: '2026-12-31',
    liquidation: null,
  },
  evidenceUrl: null,
  evidenceRequestMessage: null,
  extraEvidenceUrl: null,
  evidenceNote: null,
  handledBy: null,
  resolution: null,
  evidenceHistory: [],
  createdAt: '2026-12-05T10:00:00.000Z',
  updatedAt: '2026-12-05T10:00:00.000Z',
};

const SAMPLE_LIST_DTO: PaginatedComplaintsDTO = {
  items: [
    {
      id: COMPLAINT_ID,
      subject: SAMPLE_DETAIL_DTO.subject,
      reason: SAMPLE_DETAIL_DTO.reason,
      status: SAMPLE_DETAIL_DTO.status,
      reporter: SAMPLE_DETAIL_DTO.reporter,
      targetUser: SAMPLE_DETAIL_DTO.targetUser,
      targetRoom: SAMPLE_DETAIL_DTO.targetRoom,
      originTicketId: null,
      contractId: CONTRACT_ID,
      handledBy: null,
      hasEvidence: false,
      hasExtraEvidence: false,
      createdAt: SAMPLE_DETAIL_DTO.createdAt,
      updatedAt: SAMPLE_DETAIL_DTO.updatedAt,
    },
  ],
  total: 1,
  page: 1,
  limit: 20,
  totalPages: 1,
};

const undo: Array<() => void> = [];
afterEach(() => {
  while (undo.length > 0) {
    undo.pop()!();
  }
});

function stub(target: Record<string, any>, key: string, impl: (...args: any[]) => any) {
  const original = target[key];
  target[key] = impl;
  undo.push(() => {
    target[key] = original;
  });
}

async function withServer<T>(run: (baseUrl: string) => Promise<T>): Promise<T> {
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address() as AddressInfo;
  try {
    return await run(`http://127.0.0.1:${address.port}`);
  } finally {
    await new Promise<void>((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
  }
}

function authHeader(userId: string): Record<string, string> {
  return { Authorization: `Bearer ${signAccessToken(userId)}` };
}

describe('Complaints HTTP API Tests', () => {
  test('complaint.controller.ts does not import prisma directly', () => {
    const controllerPath = path.resolve(
      __dirname,
      '../../src/modules/complaints/complaint.controller.ts',
    );
    const source = fs.readFileSync(controllerPath, 'utf8');
    assert.equal(source.includes('infrastructure/database/prisma'), false);
    assert.equal(/\bprisma\./.test(source), false);
  });

  test('missing Bearer token returns 401 UNAUTHORIZED on all 7 endpoints', async () => {
    await withServer(async (baseUrl) => {
      const endpoints: Array<[string, string]> = [
        ['POST', '/api/v1/complaints'],
        ['GET', '/api/v1/complaints'],
        ['GET', `/api/v1/complaints/${COMPLAINT_ID}`],
        ['POST', `/api/v1/complaints/${COMPLAINT_ID}/evidence`],
        ['PATCH', `/api/v1/admin/complaints/${COMPLAINT_ID}/investigate`],
        ['POST', `/api/v1/admin/complaints/${COMPLAINT_ID}/evidence-requests`],
        ['PATCH', `/api/v1/admin/complaints/${COMPLAINT_ID}/resolution`],
      ];

      for (const [method, url] of endpoints) {
        const res = await fetch(`${baseUrl}${url}`, { method });
        const body = (await res.json()) as Record<string, unknown>;
        assert.equal(res.status, 401, `${method} ${url} expected 401, got ${res.status}`);
        assert.equal(body.code, 'UNAUTHORIZED');
      }
    });
  });

  test('LOCKED account returns 403 ACCOUNT_LOCKED on all 7 endpoints', async () => {
    stub(prisma.user, 'findUnique', async () => LOCKED_USER);

    await withServer(async (baseUrl) => {
      const endpoints: Array<[string, string]> = [
        ['POST', '/api/v1/complaints'],
        ['GET', '/api/v1/complaints'],
        ['GET', `/api/v1/complaints/${COMPLAINT_ID}`],
        ['POST', `/api/v1/complaints/${COMPLAINT_ID}/evidence`],
        ['PATCH', `/api/v1/admin/complaints/${COMPLAINT_ID}/investigate`],
        ['POST', `/api/v1/admin/complaints/${COMPLAINT_ID}/evidence-requests`],
        ['PATCH', `/api/v1/admin/complaints/${COMPLAINT_ID}/resolution`],
      ];

      for (const [method, url] of endpoints) {
        const res = await fetch(`${baseUrl}${url}`, {
          method,
          headers: authHeader(LOCKED_USER.id),
        });
        const body = (await res.json()) as Record<string, unknown>;
        assert.equal(res.status, 403, `${method} ${url} expected 403, got ${res.status}`);
        assert.equal(body.code, 'ACCOUNT_LOCKED');
      }
    });
  });

  test('RBAC: ADMIN blocked on user create/evidence (403); TENANT/LANDLORD blocked on admin endpoints (403)', async () => {
    stub(prisma.user, 'findUnique', async ({ where }: any) => {
      if (where.id === ADMIN_USER.id) return ADMIN_USER;
      if (where.id === TENANT_USER.id) return TENANT_USER;
      if (where.id === LANDLORD_USER.id) return LANDLORD_USER;
      return null;
    });

    await withServer(async (baseUrl) => {
      for (const [method, url] of [
        ['POST', '/api/v1/complaints'],
        ['POST', `/api/v1/complaints/${COMPLAINT_ID}/evidence`],
      ]) {
        const res = await fetch(`${baseUrl}${url}`, {
          method,
          headers: { ...authHeader(ADMIN_USER.id), 'Content-Type': 'application/json' },
          body: JSON.stringify({}),
        });
        assert.equal(res.status, 403);
        assert.equal(((await res.json()) as Record<string, unknown>).code, 'FORBIDDEN');
      }

      for (const user of [TENANT_USER, LANDLORD_USER]) {
        for (const [method, url] of [
          ['PATCH', `/api/v1/admin/complaints/${COMPLAINT_ID}/investigate`],
          ['POST', `/api/v1/admin/complaints/${COMPLAINT_ID}/evidence-requests`],
          ['PATCH', `/api/v1/admin/complaints/${COMPLAINT_ID}/resolution`],
        ]) {
          const res = await fetch(`${baseUrl}${url}`, {
            method,
            headers: { ...authHeader(user.id), 'Content-Type': 'application/json' },
            body: JSON.stringify({}),
          });
          assert.equal(res.status, 403);
          assert.equal(((await res.json()) as Record<string, unknown>).code, 'FORBIDDEN');
        }
      }
    });
  });

  test('POST /api/v1/complaints: JSON, multipart with PNG, spoofed MIME 415, 2 files 400, >5MB 413', async () => {
    stub(prisma.user, 'findUnique', async () => TENANT_USER);
    let capturedHasFile = false;
    stub(ComplaintService, 'createComplaint', async (_input, file) => {
      capturedHasFile = Boolean(file);
      return SAMPLE_DETAIL_DTO;
    });

    await withServer(async (baseUrl) => {
      // JSON happy path
      const jsonRes = await fetch(`${baseUrl}/api/v1/complaints`, {
        method: 'POST',
        headers: { ...authHeader(TENANT_USER.id), 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contractId: CONTRACT_ID,
          reason: COMPLAINT_REASON_CODE.LIQUIDATION_DISPUTE,
          subject: 'Tranh chấp tiền cọc',
          description: 'Chủ trọ khấu trừ tiền cọc không đúng với hợp đồng đã ký.',
        }),
      });
      assert.equal(jsonRes.status, 201);
      assert.equal(capturedHasFile, false);

      // Multipart with valid PNG
      const form = new FormData();
      form.append('contractId', CONTRACT_ID);
      form.append('reason', COMPLAINT_REASON_CODE.LIQUIDATION_DISPUTE);
      form.append('subject', 'Tranh chấp tiền cọc kèm ảnh');
      form.append('description', 'Đính kèm ảnh chụp biên bản bàn giao lúc nhận phòng.');
      form.append(
        'evidence',
        new Blob([VALID_PNG_BYTES], { type: 'image/png' }),
        'proof.png',
      );
      const mpRes = await fetch(`${baseUrl}/api/v1/complaints`, {
        method: 'POST',
        headers: authHeader(TENANT_USER.id),
        body: form,
      });
      assert.equal(mpRes.status, 201);
      assert.equal(capturedHasFile, true);

      // Spoofed MIME -> 415
      const spoofForm = new FormData();
      spoofForm.append('contractId', CONTRACT_ID);
      spoofForm.append('reason', COMPLAINT_REASON_CODE.OTHER);
      spoofForm.append('subject', 'File giả mạo');
      spoofForm.append('description', 'File text giả mạo MIME image/png.');
      spoofForm.append('evidence', new Blob([Buffer.from('fake-png')], { type: 'image/png' }), 'x.png');
      const spoofRes = await fetch(`${baseUrl}/api/v1/complaints`, {
        method: 'POST',
        headers: authHeader(TENANT_USER.id),
        body: spoofForm,
      });
      assert.equal(spoofRes.status, 415);
      assert.equal(((await spoofRes.json()) as Record<string, unknown>).code, 'UNSUPPORTED_MEDIA_TYPE');

      // 2 files -> 400 EVIDENCE_LIMIT_EXCEEDED
      const twoForm = new FormData();
      twoForm.append('evidence', new Blob([VALID_PNG_BYTES], { type: 'image/png' }), '1.png');
      twoForm.append('evidence', new Blob([VALID_PNG_BYTES], { type: 'image/png' }), '2.png');
      const twoRes = await fetch(`${baseUrl}/api/v1/complaints`, {
        method: 'POST',
        headers: authHeader(TENANT_USER.id),
        body: twoForm,
      });
      assert.equal(twoRes.status, 400);
      assert.equal(((await twoRes.json()) as Record<string, unknown>).code, 'EVIDENCE_LIMIT_EXCEEDED');

      // > 5MB -> 413 FILE_TOO_LARGE
      const bigBuf = Buffer.alloc(5 * 1024 * 1024 + 10, 0);
      Buffer.from(VALID_PNG_BYTES).copy(bigBuf);
      const bigForm = new FormData();
      bigForm.append('evidence', new Blob([bigBuf], { type: 'image/png' }), 'big.png');
      const bigRes = await fetch(`${baseUrl}/api/v1/complaints`, {
        method: 'POST',
        headers: authHeader(TENANT_USER.id),
        body: bigForm,
      });
      assert.equal(bigRes.status, 413);
      assert.equal(((await bigRes.json()) as Record<string, unknown>).code, 'FILE_TOO_LARGE');
    });
  });

  test('GET list, GET detail (no sensitive fields), POST evidence, and Admin endpoints', async () => {
    stub(prisma.user, 'findUnique', async ({ where }: any) =>
      where.id === ADMIN_USER.id ? ADMIN_USER : TENANT_USER,
    );
    stub(ComplaintService, 'listComplaints', async () => SAMPLE_LIST_DTO);
    stub(ComplaintService, 'getComplaintDetail', async () => SAMPLE_DETAIL_DTO);
    stub(ComplaintService, 'submitComplaintEvidence', async () => ({
      ...SAMPLE_DETAIL_DTO,
      status: COMPLAINT_STATUS.INVESTIGATING,
    }));
    stub(ComplaintService, 'investigateComplaint', async () => ({
      ...SAMPLE_DETAIL_DTO,
      status: COMPLAINT_STATUS.INVESTIGATING,
    }));
    stub(ComplaintService, 'requestComplaintEvidence', async () => ({
      ...SAMPLE_DETAIL_DTO,
      status: COMPLAINT_STATUS.NEED_MORE_INFO,
    }));
    stub(ComplaintService, 'resolveComplaint', async () => ({
      ...SAMPLE_DETAIL_DTO,
      status: COMPLAINT_STATUS.RESOLVED,
    }));

    await withServer(async (baseUrl) => {
      // GET list happy path + empty keyword 400
      const listRes = await fetch(
        `${baseUrl}/api/v1/complaints?status=SUBMITTED&contractId=${CONTRACT_ID}&originTicketId=${TICKET_ID}&keyword=cọc&page=1&limit=10`,
        { headers: authHeader(TENANT_USER.id) },
      );
      assert.equal(listRes.status, 200);
      const listJson = (await listRes.json()) as PaginatedComplaintsDTO;
      assert.equal(listJson.total, 1);

      const emptyKwRes = await fetch(`${baseUrl}/api/v1/complaints?keyword=`, {
        headers: authHeader(TENANT_USER.id),
      });
      assert.equal(emptyKwRes.status, 400);
      assert.equal(((await emptyKwRes.json()) as Record<string, unknown>).code, 'VALIDATION_ERROR');

      // GET detail
      const detailRes = await fetch(`${baseUrl}/api/v1/complaints/${COMPLAINT_ID}`, {
        headers: authHeader(TENANT_USER.id),
      });
      assert.equal(detailRes.status, 200);
      const detailRaw = await detailRes.text();
      assert.equal(detailRaw.includes('passwordHash'), false);
      assert.equal(detailRaw.includes('password_hash'), false);

      // POST evidence JSON & multipart & empty 400
      const evJsonRes = await fetch(`${baseUrl}/api/v1/complaints/${COMPLAINT_ID}/evidence`, {
        method: 'POST',
        headers: { ...authHeader(TENANT_USER.id), 'Content-Type': 'application/json' },
        body: JSON.stringify({ evidenceNote: 'Bổ sung giải trình chi tiết hợp lệ.' }),
      });
      assert.equal(evJsonRes.status, 200);

      const evForm = new FormData();
      evForm.append('evidenceNote', 'Bổ sung ảnh chụp biên bản');
      evForm.append('evidence', new Blob([VALID_PNG_BYTES], { type: 'image/png' }), 'extra.png');
      const evMpRes = await fetch(`${baseUrl}/api/v1/complaints/${COMPLAINT_ID}/evidence`, {
        method: 'POST',
        headers: authHeader(TENANT_USER.id),
        body: evForm,
      });
      assert.equal(evMpRes.status, 200);

      const evEmptyRes = await fetch(`${baseUrl}/api/v1/complaints/${COMPLAINT_ID}/evidence`, {
        method: 'POST',
        headers: { ...authHeader(TENANT_USER.id), 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      assert.equal(evEmptyRes.status, 400);

      // Admin investigate
      const invRes = await fetch(
        `${baseUrl}/api/v1/admin/complaints/${COMPLAINT_ID}/investigate`,
        {
          method: 'PATCH',
          headers: authHeader(ADMIN_USER.id),
        },
      );
      assert.equal(invRes.status, 200);

      // Admin evidence-requests (happy + non-JSON 415)
      const reqEvRes = await fetch(
        `${baseUrl}/api/v1/admin/complaints/${COMPLAINT_ID}/evidence-requests`,
        {
          method: 'POST',
          headers: { ...authHeader(ADMIN_USER.id), 'Content-Type': 'application/json' },
          body: JSON.stringify({
            recipientUserId: TENANT_USER.id,
            message: 'Vui lòng bổ sung ảnh biên bản bàn giao phòng.',
          }),
        },
      );
      assert.equal(reqEvRes.status, 200);

      const reqEvPlainRes = await fetch(
        `${baseUrl}/api/v1/admin/complaints/${COMPLAINT_ID}/evidence-requests`,
        {
          method: 'POST',
          headers: { ...authHeader(ADMIN_USER.id), 'Content-Type': 'text/plain' },
          body: 'plain text',
        },
      );
      assert.equal(reqEvPlainRes.status, 415);

      // Admin resolution (happy + invalid status 400)
      const resolveRes = await fetch(
        `${baseUrl}/api/v1/admin/complaints/${COMPLAINT_ID}/resolution`,
        {
          method: 'PATCH',
          headers: { ...authHeader(ADMIN_USER.id), 'Content-Type': 'application/json' },
          body: JSON.stringify({
            status: COMPLAINT_STATUS.RESOLVED,
            resolution: 'Đã xác minh đủ chứng cứ, chấp nhận hoàn lại tiền cọc.',
          }),
        },
      );
      assert.equal(resolveRes.status, 200);

      const badResolveRes = await fetch(
        `${baseUrl}/api/v1/admin/complaints/${COMPLAINT_ID}/resolution`,
        {
          method: 'PATCH',
          headers: { ...authHeader(ADMIN_USER.id), 'Content-Type': 'application/json' },
          body: JSON.stringify({
            status: COMPLAINT_STATUS.INVESTIGATING,
            resolution: 'Trạng thái không hợp lệ để đóng khiếu nại.',
          }),
        },
      );
      assert.equal(badResolveRes.status, 400);
    });
  });

  test('error propagation preserves ApiError envelope { success: false, code, message, traceId }', async () => {
    stub(prisma.user, 'findUnique', async ({ where }: any) =>
      where.id === ADMIN_USER.id ? ADMIN_USER : TENANT_USER,
    );

    const cases: Array<{
      method: string;
      url: string;
      userId: string;
      body?: Record<string, unknown>;
      stubKey: keyof typeof ComplaintService;
      err: ApiError;
    }> = [
      {
        method: 'GET',
        url: `/api/v1/complaints/${COMPLAINT_ID}`,
        userId: TENANT_USER.id,
        stubKey: 'getComplaintDetail',
        err: new ApiError(404, 'COMPLAINT_NOT_FOUND', 'Not found'),
      },
      {
        method: 'POST',
        url: '/api/v1/complaints',
        userId: TENANT_USER.id,
        body: {
          contractId: CONTRACT_ID,
          reason: COMPLAINT_REASON_CODE.OTHER,
          subject: 'Trùng lặp khiếu nại',
          description: 'Mô tả hợp lệ đủ mười ký tự.',
        },
        stubKey: 'createComplaint',
        err: new ApiError(409, 'DUPLICATE_OPEN_COMPLAINT', 'Duplicate'),
      },
      {
        method: 'POST',
        url: `/api/v1/complaints/${COMPLAINT_ID}/evidence`,
        userId: TENANT_USER.id,
        body: { evidenceNote: 'Đã đóng rồi vẫn gửi.' },
        stubKey: 'submitComplaintEvidence',
        err: new ApiError(409, 'COMPLAINT_ALREADY_CLOSED', 'Closed'),
      },
      {
        method: 'POST',
        url: '/api/v1/complaints',
        userId: TENANT_USER.id,
        body: {
          originTicketId: TICKET_ID,
          reason: COMPLAINT_REASON_CODE.UNRESOLVED_REPAIR_72H,
          subject: 'Chưa đủ 72 giờ',
          description: 'Mô tả hợp lệ đủ mười ký tự.',
        },
        stubKey: 'createComplaint',
        err: new ApiError(422, 'REPAIR_ESCALATION_TOO_EARLY', 'Too early'),
      },
      {
        method: 'POST',
        url: `/api/v1/admin/complaints/${COMPLAINT_ID}/evidence-requests`,
        userId: ADMIN_USER.id,
        body: {
          recipientUserId: TENANT_USER.id,
          message: 'Thông điệp yêu cầu hợp lệ.',
        },
        stubKey: 'requestComplaintEvidence',
        err: new ApiError(422, 'INVALID_EVIDENCE_RECIPIENT', 'Invalid recipient'),
      },
      {
        method: 'POST',
        url: '/api/v1/complaints',
        userId: TENANT_USER.id,
        body: {
          contractId: CONTRACT_ID,
          reason: COMPLAINT_REASON_CODE.OTHER,
          subject: 'Lỗi Cloudinary',
          description: 'Mô tả hợp lệ đủ mười ký tự.',
        },
        stubKey: 'createComplaint',
        err: new ApiError(502, 'CLOUDINARY_UPLOAD_FAILED', 'Upload failed'),
      },
    ];

    await withServer(async (baseUrl) => {
      for (const c of cases) {
        stub(ComplaintService, c.stubKey as string, async () => {
          throw c.err;
        });
        const res = await fetch(`${baseUrl}${c.url}`, {
          method: c.method,
          headers: {
            ...authHeader(c.userId),
            ...(c.body ? { 'Content-Type': 'application/json' } : {}),
          },
          ...(c.body ? { body: JSON.stringify(c.body) } : {}),
        });
        const json = (await res.json()) as Record<string, unknown>;
        assert.equal(res.status, c.err.statusCode);
        assert.equal(json.success, false);
        assert.equal(json.code, c.err.code);
        assert.equal(typeof json.message, 'string');
        assert.equal(typeof json.traceId, 'string');
      }
    });
  });
});
