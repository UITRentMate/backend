import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, test } from 'node:test';
import express from 'express';
import {
  COMPLAINT_REASON_CODE,
  COMPLAINT_STATUS,
} from '../../src/common/constants/admin-complaint.constants';
import { ApiError } from '../../src/common/errors/api-error';
import { errorHandler } from '../../src/common/middleware/error-handler';
import { mediaService } from '../../src/modules/media/media.service';
import {
  buildComplaintEvidencePublicId,
  cleanupUploadedComplaintEvidence,
  COMPLAINT_EVIDENCE_FIELD_NAME,
  MAX_COMPLAINT_EVIDENCE_FILE_SIZE,
  requireJsonContentType,
  uploadComplaintEvidenceToCloudinary,
  uploadOptionalComplaintEvidence,
} from '../../src/modules/complaints/complaint.upload';
import {
  validateComplaintId,
  validateCreateComplaintBody,
  validateListComplaintsQuery,
  validateRequestComplaintEvidenceBody,
  validateResolveComplaintBody,
  validateSubmitComplaintEvidenceBody,
} from '../../src/modules/complaints/complaint.validation';

const UUID_1 = '11111111-2222-4333-8444-555555555555';
const UUID_2 = '22222222-3333-4444-8555-666666666666';
const UUID_3 = '33333333-4444-4555-8666-777777777777';
const UUID_4 = '44444444-5555-4666-8777-888888888888';

const VALID_PNG_BUFFER = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00,
]);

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

function assertApiError(fn: () => unknown, statusCode: number, code: string): void {
  assert.throws(fn, (err: unknown) => {
    assert(err instanceof ApiError, `Expected ApiError, got ${String(err)}`);
    assert.equal(err.statusCode, statusCode);
    assert.equal(err.code, code);
    return true;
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

function createFakeMulterFile(name = 'evidence.png'): Express.Multer.File {
  return {
    fieldname: COMPLAINT_EVIDENCE_FIELD_NAME,
    originalname: name,
    encoding: '7bit',
    mimetype: 'image/png',
    size: VALID_PNG_BUFFER.length,
    buffer: VALID_PNG_BUFFER,
    destination: '',
    filename: name,
    path: '',
    stream: null as unknown as Express.Multer.File['stream'],
  };
}

async function withMiniApp<T>(
  setup: (app: express.Express) => void,
  run: (baseUrl: string) => Promise<T>,
): Promise<T> {
  const app = express();
  app.use(express.json());
  setup(app);
  app.use(errorHandler);

  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address() as AddressInfo;
  try {
    return await run(`http://127.0.0.1:${addr.port}`);
  } finally {
    await new Promise<void>((resolve, reject) =>
      server.close((err) => (err ? reject(err) : resolve())),
    );
  }
}

describe('Complaint Validation', () => {
  test('validateComplaintId: accepts UUID (normalized lowercase) and rejects invalid values', () => {
    const upper = 'A1B2C3D4-E5F6-4789-8ABC-DEF012345678';
    assert.equal(validateComplaintId(`  ${UUID_1}  `), UUID_1);
    assert.equal(validateComplaintId(`  ${upper}  `), upper.toLowerCase());

    for (const invalid of ['', 'not-a-uuid', '12345', null, undefined]) {
      assertApiError(() => validateComplaintId(invalid), 400, 'VALIDATION_ERROR');
    }
  });

  test('validateCreateComplaintBody: accepts all 4 target branches, trims strings, normalizes "" to undefined', () => {
    const upper = 'A1B2C3D4-1111-4222-8333-444455556666';

    const byTicket = validateCreateComplaintBody({
      originTicketId: upper,
      contractId: '',
      targetRoomId: '',
      targetUserId: '',
      reason: COMPLAINT_REASON_CODE.UNRESOLVED_REPAIR_72H,
      subject: '  Sự cố quá 72 giờ chưa xử lý  ',
      description: '  Tôi đã báo sự cố máy lạnh chảy nước hơn 72 giờ nhưng chưa được phản hồi.  ',
    });
    assert.deepEqual(byTicket, {
      originTicketId: upper.toLowerCase(),
      contractId: undefined,
      targetRoomId: undefined,
      targetUserId: undefined,
      reason: COMPLAINT_REASON_CODE.UNRESOLVED_REPAIR_72H,
      subject: 'Sự cố quá 72 giờ chưa xử lý',
      description: 'Tôi đã báo sự cố máy lạnh chảy nước hơn 72 giờ nhưng chưa được phản hồi.',
    });

    const byContract = validateCreateComplaintBody({
      contractId: UUID_2,
      reason: COMPLAINT_REASON_CODE.LIQUIDATION_DISPUTE,
      subject: 'Tranh chấp thanh lý tiền cọc',
      description: 'Chủ trọ khấu trừ tiền cọc không đúng với hiện trạng bàn giao.',
    });
    assert.equal(byContract.contractId, UUID_2);

    const byRoom = validateCreateComplaintBody({
      targetRoomId: UUID_3,
      reason: COMPLAINT_REASON_CODE.PROPERTY_MISREPRESENTATION,
      subject: 'Phòng không đúng mô tả',
      description: 'Diện tích và nội thất thực tế khác xa tin đăng trên hệ thống.',
    });
    assert.equal(byRoom.targetRoomId, UUID_3);

    const byUser = validateCreateComplaintBody({
      targetUserId: UUID_4,
      reason: COMPLAINT_REASON_CODE.FRAUD,
      subject: 'Có dấu hiệu gian lận thanh toán',
      description: 'Người dùng yêu cầu chuyển khoản đặt cọc ngoài quy trình hệ thống.',
    });
    assert.equal(byUser.targetUserId, UUID_4);
  });

  test('validateCreateComplaintBody: rejects missing all 4 targets or sending both originTicketId and contractId', () => {
    assertApiError(
      () =>
        validateCreateComplaintBody({
          reason: COMPLAINT_REASON_CODE.OTHER,
          subject: 'Khiếu nại thiếu đối tượng',
          description: 'Mô tả chi tiết đủ mười ký tự nhưng thiếu cả 4 trường mục tiêu.',
        }),
      400,
      'VALIDATION_ERROR',
    );

    assertApiError(
      () =>
        validateCreateComplaintBody({
          originTicketId: UUID_1,
          contractId: UUID_2,
          reason: COMPLAINT_REASON_CODE.UNRESOLVED_REPAIR_72H,
          subject: 'Truyền cả ticket và hợp đồng',
          description: 'Không được phép truyền đồng thời originTicketId và contractId.',
        }),
      400,
      'VALIDATION_ERROR',
    );
  });

  test('validateCreateComplaintBody: rejects invalid reason, invalid lengths, and extra fields', () => {
    assertApiError(
      () =>
        validateCreateComplaintBody({
          targetUserId: UUID_1,
          reason: 'UNKNOWN_REASON',
          subject: 'Tiêu đề hợp lệ',
          description: 'Mô tả chi tiết đủ mười ký tự trở lên.',
        }),
      400,
      'VALIDATION_ERROR',
    );

    assertApiError(
      () =>
        validateCreateComplaintBody({
          targetUserId: UUID_1,
          reason: COMPLAINT_REASON_CODE.OTHER,
          subject: 'Ngắn',
          description: 'Mô tả chi tiết đủ mười ký tự trở lên.',
        }),
      400,
      'VALIDATION_ERROR',
    );

    assertApiError(
      () =>
        validateCreateComplaintBody({
          targetUserId: UUID_1,
          reason: COMPLAINT_REASON_CODE.OTHER,
          subject: 'A'.repeat(151),
          description: 'Mô tả chi tiết đủ mười ký tự trở lên.',
        }),
      400,
      'VALIDATION_ERROR',
    );

    assertApiError(
      () =>
        validateCreateComplaintBody({
          targetUserId: UUID_1,
          reason: COMPLAINT_REASON_CODE.OTHER,
          subject: 'Tiêu đề hợp lệ',
          description: 'Quá ngắn',
        }),
      400,
      'VALIDATION_ERROR',
    );

    assertApiError(
      () =>
        validateCreateComplaintBody({
          targetUserId: UUID_1,
          reason: COMPLAINT_REASON_CODE.OTHER,
          subject: 'Tiêu đề hợp lệ',
          description: 'B'.repeat(2001),
        }),
      400,
      'VALIDATION_ERROR',
    );

    assertApiError(
      () =>
        validateCreateComplaintBody({
          targetUserId: UUID_1,
          reason: COMPLAINT_REASON_CODE.OTHER,
          subject: 'Tiêu đề hợp lệ',
          description: 'Mô tả chi tiết đủ mười ký tự trở lên.',
          extraField: 'should-fail',
        }),
      400,
      'VALIDATION_ERROR',
    );
  });

  test('validateListComplaintsQuery: defaults, pageSize alias, limit priority, and rejects empty/out-of-bounds', () => {
    assert.deepEqual(validateListComplaintsQuery({}), {
      status: undefined,
      contractId: undefined,
      originTicketId: undefined,
      keyword: undefined,
      page: 1,
      limit: 20,
    });

    const withPageSize = validateListComplaintsQuery({ pageSize: '15', page: '2' });
    assert.equal(withPageSize.page, 2);
    assert.equal(withPageSize.limit, 15);

    const withBoth = validateListComplaintsQuery({ limit: '10', pageSize: '25' });
    assert.equal(withBoth.limit, 10);

    const withFilters = validateListComplaintsQuery({
      status: COMPLAINT_STATUS.INVESTIGATING,
      contractId: UUID_1.toUpperCase(),
      originTicketId: UUID_2,
      keyword: '  đặt cọc  ',
    });
    assert.equal(withFilters.status, COMPLAINT_STATUS.INVESTIGATING);
    assert.equal(withFilters.contractId, UUID_1);
    assert.equal(withFilters.originTicketId, UUID_2);
    assert.equal(withFilters.keyword, 'đặt cọc');

    for (const bad of [
      { status: '' },
      { keyword: '' },
      { keyword: '   ' },
      { keyword: 'x'.repeat(101) },
      { contractId: 'invalid' },
      { originTicketId: '' },
      { limit: '51' },
      { limit: '0' },
      { page: '0' },
      { page: '10001' },
    ]) {
      assertApiError(() => validateListComplaintsQuery(bad), 400, 'VALIDATION_ERROR');
    }
  });

  test('validateSubmitComplaintEvidenceBody: requires file or evidenceNote and validates length', () => {
    assert.deepEqual(validateSubmitComplaintEvidenceBody({}, true), {
      evidenceNote: undefined,
    });

    assert.deepEqual(
      validateSubmitComplaintEvidenceBody({ evidenceNote: '  Bổ sung biên bản bàn giao  ' }, false),
      { evidenceNote: 'Bổ sung biên bản bàn giao' },
    );

    assert.deepEqual(
      validateSubmitComplaintEvidenceBody({ evidenceNote: '' }, true),
      { evidenceNote: undefined },
    );

    assertApiError(() => validateSubmitComplaintEvidenceBody({}, false), 400, 'VALIDATION_ERROR');
    assertApiError(
      () => validateSubmitComplaintEvidenceBody({ evidenceNote: '' }, false),
      400,
      'VALIDATION_ERROR',
    );
    assertApiError(
      () => validateSubmitComplaintEvidenceBody({ evidenceNote: '1234' }, true),
      400,
      'VALIDATION_ERROR',
    );
    assertApiError(
      () => validateSubmitComplaintEvidenceBody({ evidenceNote: 'a'.repeat(2001) }, false),
      400,
      'VALIDATION_ERROR',
    );
    assertApiError(
      () =>
        validateSubmitComplaintEvidenceBody(
          { evidenceNote: 'Hợp lệ đủ dài', extra: 'no' },
          false,
        ),
      400,
      'VALIDATION_ERROR',
    );
  });

  test('validateRequestComplaintEvidenceBody & validateResolveComplaintBody: strict schema checks', () => {
    const reqEv = validateRequestComplaintEvidenceBody({
      recipientUserId: UUID_1.toUpperCase(),
      message: '  Vui lòng cung cấp thêm hóa đơn sửa chữa điện nước.  ',
    });
    assert.deepEqual(reqEv, {
      recipientUserId: UUID_1,
      message: 'Vui lòng cung cấp thêm hóa đơn sửa chữa điện nước.',
    });

    assertApiError(
      () =>
        validateRequestComplaintEvidenceBody({
          recipientUserId: 'bad',
          message: 'Thông điệp đủ mười ký tự.',
        }),
      400,
      'VALIDATION_ERROR',
    );
    assertApiError(
      () =>
        validateRequestComplaintEvidenceBody({
          recipientUserId: UUID_1,
          message: 'Quá ngắn',
        }),
      400,
      'VALIDATION_ERROR',
    );
    assertApiError(
      () =>
        validateRequestComplaintEvidenceBody({
          recipientUserId: UUID_1,
          message: 'a'.repeat(1001),
        }),
      400,
      'VALIDATION_ERROR',
    );
    assertApiError(
      () =>
        validateRequestComplaintEvidenceBody({
          recipientUserId: UUID_1,
          message: 'Thông điệp hợp lệ đủ dài.',
          unknown: true,
        }),
      400,
      'VALIDATION_ERROR',
    );

    const resolved = validateResolveComplaintBody({
      status: COMPLAINT_STATUS.RESOLVED,
      resolution: '  Đã xác minh đầy đủ chứng cứ, chấp thuận hoàn cọc cho người thuê.  ',
    });
    assert.deepEqual(resolved, {
      status: COMPLAINT_STATUS.RESOLVED,
      resolution: 'Đã xác minh đầy đủ chứng cứ, chấp thuận hoàn cọc cho người thuê.',
    });

    assertApiError(
      () =>
        validateResolveComplaintBody({
          status: COMPLAINT_STATUS.INVESTIGATING,
          resolution: 'Kết luận hợp lệ đủ mười ký tự.',
        }),
      400,
      'VALIDATION_ERROR',
    );
    assertApiError(
      () =>
        validateResolveComplaintBody({
          status: COMPLAINT_STATUS.REJECTED,
          resolution: 'Ngắn',
        }),
      400,
      'VALIDATION_ERROR',
    );
    assertApiError(
      () =>
        validateResolveComplaintBody({
          status: COMPLAINT_STATUS.REJECTED,
          resolution: 'z'.repeat(2001),
        }),
      400,
      'VALIDATION_ERROR',
    );
    assertApiError(
      () =>
        validateResolveComplaintBody({
          status: COMPLAINT_STATUS.REJECTED,
          resolution: 'Kết luận hợp lệ đủ mười ký tự.',
          extra: 1,
        }),
      400,
      'VALIDATION_ERROR',
    );

    for (const emptyBody of [undefined, null]) {
      assert.throws(
        () => validateRequestComplaintEvidenceBody(emptyBody),
        (err: unknown) => {
          assert(err instanceof ApiError);
          assert.equal(err.statusCode, 400);
          assert.equal(err.code, 'VALIDATION_ERROR');
          assert.ok(Array.isArray(err.errors?.recipientUserId));
          assert.ok(Array.isArray(err.errors?.message));
          return true;
        },
      );
      assert.throws(
        () => validateResolveComplaintBody(emptyBody),
        (err: unknown) => {
          assert(err instanceof ApiError);
          assert.equal(err.statusCode, 400);
          assert.equal(err.code, 'VALIDATION_ERROR');
          assert.ok(Array.isArray(err.errors?.status));
          assert.ok(Array.isArray(err.errors?.resolution));
          return true;
        },
      );
    }
  });
});

describe('Complaint Upload Middleware & Cloudinary Helpers', () => {
  test('uploadOptionalComplaintEvidence: JSON, multipart without file, multipart with valid PNG, and error cases', async () => {
    await withMiniApp(
      (app) => {
        app.post('/upload-test', uploadOptionalComplaintEvidence(), (req, res) => {
          res.status(200).json({
            hasFile: Boolean(req.file),
            mimetype: req.file?.mimetype ?? null,
            body: req.body ?? null,
          });
        });
        app.post('/json-only', requireJsonContentType(), (req, res) => {
          res.status(200).json({ ok: true, body: req.body });
        });
      },
      async (baseUrl) => {
        // 1. application/json passes
        const jsonRes = await fetch(`${baseUrl}/upload-test`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ subject: 'Test JSON' }),
        });
        assert.equal(jsonRes.status, 200);
        const jsonBody = (await jsonRes.json()) as Record<string, unknown>;
        assert.equal(jsonBody.hasFile, false);

        // 2. multipart/form-data without file passes
        const noFileForm = new FormData();
        noFileForm.append('subject', 'No file multipart');
        const noFileRes = await fetch(`${baseUrl}/upload-test`, {
          method: 'POST',
          body: noFileForm,
        });
        assert.equal(noFileRes.status, 200);
        const noFileJson = (await noFileRes.json()) as Record<string, unknown>;
        assert.equal(noFileJson.hasFile, false);

        // 3. multipart/form-data with 1 valid PNG attaches req.file
        const pngForm = new FormData();
        pngForm.append('subject', 'With PNG');
        pngForm.append(
          COMPLAINT_EVIDENCE_FIELD_NAME,
          new Blob([VALID_PNG_BUFFER], { type: 'image/png' }),
          'proof.png',
        );
        const pngRes = await fetch(`${baseUrl}/upload-test`, {
          method: 'POST',
          body: pngForm,
        });
        assert.equal(pngRes.status, 200);
        const pngJson = (await pngRes.json()) as Record<string, unknown>;
        assert.equal(pngJson.hasFile, true);
        assert.equal(pngJson.mimetype, 'image/png');

        // 4. Spoofed MIME (text disguised as image/png) -> 415 UNSUPPORTED_MEDIA_TYPE
        const spoofForm = new FormData();
        spoofForm.append(
          COMPLAINT_EVIDENCE_FIELD_NAME,
          new Blob([Buffer.from('not-a-real-png')], { type: 'image/png' }),
          'fake.png',
        );
        const spoofRes = await fetch(`${baseUrl}/upload-test`, {
          method: 'POST',
          body: spoofForm,
        });
        assert.equal(spoofRes.status, 415);
        assert.equal(((await spoofRes.json()) as Record<string, unknown>).code, 'UNSUPPORTED_MEDIA_TYPE');

        // 5. File > 5MB -> 413 FILE_TOO_LARGE
        const bigBuf = Buffer.alloc(MAX_COMPLAINT_EVIDENCE_FILE_SIZE + 1, 0x00);
        VALID_PNG_BUFFER.copy(bigBuf);
        const bigForm = new FormData();
        bigForm.append(
          COMPLAINT_EVIDENCE_FIELD_NAME,
          new Blob([bigBuf], { type: 'image/png' }),
          'big.png',
        );
        const bigRes = await fetch(`${baseUrl}/upload-test`, {
          method: 'POST',
          body: bigForm,
        });
        assert.equal(bigRes.status, 413);
        assert.equal(((await bigRes.json()) as Record<string, unknown>).code, 'FILE_TOO_LARGE');

        // 6. More than 1 evidence file -> 400 EVIDENCE_LIMIT_EXCEEDED
        const twoForm = new FormData();
        twoForm.append(
          COMPLAINT_EVIDENCE_FIELD_NAME,
          new Blob([VALID_PNG_BUFFER], { type: 'image/png' }),
          'p1.png',
        );
        twoForm.append(
          COMPLAINT_EVIDENCE_FIELD_NAME,
          new Blob([VALID_PNG_BUFFER], { type: 'image/png' }),
          'p2.png',
        );
        const twoRes = await fetch(`${baseUrl}/upload-test`, {
          method: 'POST',
          body: twoForm,
        });
        assert.equal(twoRes.status, 400);
        assert.equal(((await twoRes.json()) as Record<string, unknown>).code, 'EVIDENCE_LIMIT_EXCEEDED');

        // 7. Wrong field name -> 400 INVALID_FILE_UPLOAD
        const wrongFieldForm = new FormData();
        wrongFieldForm.append(
          'file',
          new Blob([VALID_PNG_BUFFER], { type: 'image/png' }),
          'wrong.png',
        );
        const wrongFieldRes = await fetch(`${baseUrl}/upload-test`, {
          method: 'POST',
          body: wrongFieldForm,
        });
        assert.equal(wrongFieldRes.status, 400);
        assert.equal(((await wrongFieldRes.json()) as Record<string, unknown>).code, 'INVALID_FILE_UPLOAD');

        // 8. text/plain on uploadOptionalComplaintEvidence & requireJsonContentType -> 415 UNSUPPORTED_MEDIA_TYPE
        const plainRes = await fetch(`${baseUrl}/upload-test`, {
          method: 'POST',
          headers: { 'Content-Type': 'text/plain' },
          body: 'hello',
        });
        assert.equal(plainRes.status, 415);
        assert.equal(((await plainRes.json()) as Record<string, unknown>).code, 'UNSUPPORTED_MEDIA_TYPE');

        const plainJsonOnlyRes = await fetch(`${baseUrl}/json-only`, {
          method: 'POST',
          headers: { 'Content-Type': 'text/plain' },
          body: 'hello',
        });
        assert.equal(plainJsonOnlyRes.status, 415);
        assert.equal(
          ((await plainJsonOnlyRes.json()) as Record<string, unknown>).code,
          'UNSUPPORTED_MEDIA_TYPE',
        );
      },
    );
  });

  test('buildComplaintEvidencePublicId, uploadComplaintEvidenceToCloudinary, and cleanupUploadedComplaintEvidence', async () => {
    const initialId = buildComplaintEvidencePublicId(UUID_1, 'initial', 'abc-123');
    const extraId = buildComplaintEvidencePublicId(UUID_1, 'extra', 'def-456');
    assert.equal(initialId, `rentmate/complaints/${UUID_1}/initial_abc-123`);
    assert.equal(extraId, `rentmate/complaints/${UUID_1}/extra_def-456`);

    let capturedPublicId: string | undefined;
    stubMethod(mediaService, 'uploadStream', async (_buf, options) => {
      capturedPublicId = options.publicId;
      return {
        secureUrl: `https://res.cloudinary.com/demo/image/upload/v1/${options.publicId}.webp`,
        publicId: options.publicId ?? '',
      };
    });

    const uploaded = await uploadComplaintEvidenceToCloudinary(createFakeMulterFile(), {
      complaintId: UUID_1,
      stage: 'initial',
    });
    assert.match(capturedPublicId ?? '', new RegExp(`^rentmate/complaints/${UUID_1}/initial_`));
    assert.equal(uploaded.publicId, capturedPublicId);

    stubMethod(mediaService, 'uploadStream', async () => {
      throw new Error('Cloudinary down');
    });
    await assertApiErrorAsync(
      () =>
        uploadComplaintEvidenceToCloudinary(createFakeMulterFile(), {
          complaintId: UUID_1,
          stage: 'extra',
        }),
      502,
      'CLOUDINARY_UPLOAD_FAILED',
    );

    stubMethod(mediaService, 'deleteResource', async () => {
      throw new Error('network error');
    });
    await cleanupUploadedComplaintEvidence(extraId);

    stubMethod(mediaService, 'deleteResource', async () => false);
    await cleanupUploadedComplaintEvidence(extraId);
    await cleanupUploadedComplaintEvidence(null);
  });
});
