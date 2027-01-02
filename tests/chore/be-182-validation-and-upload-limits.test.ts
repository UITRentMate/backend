import assert from 'node:assert/strict';
import fs from 'node:fs';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { test } from 'node:test';
import express, { type NextFunction, type Request, type Response } from 'express';
import { ApiError } from '../../src/common/errors/api-error';
import {
  validateListAdminRoomsQuery,
  validateListAdminUsersQuery,
} from '../../src/modules/admin/admin.validation';
import {
  validateAssistantQueryBody,
  validateUpdateMessageActionStatusBody,
} from '../../src/modules/ai/assistant.validation';
import { validateResolveComplaintBody } from '../../src/modules/complaints/complaint.validation';
import {
  validateListInvoicesQuery,
  validateListRoomMeterReadingsQuery,
  validateRecordMeterReadingBody,
  validateUpdateDraftInvoiceBody,
} from '../../src/modules/invoices/invoice.validation';
import { uploadLandlordVerificationDocuments } from '../../src/modules/landlord-verifications/landlord-verification.middleware';
import {
  extractAndValidateVerificationFiles,
  validateAdminVerificationListQuery,
} from '../../src/modules/landlord-verifications/landlord-verification.validation';
import { validateRentalRequestFilterQuery } from '../../src/modules/rental-requests/rental-request.validation';
import {
  validateCompleteRepairTicketBody,
  validateCreateRepairTicketBody,
} from '../../src/modules/repair-tickets/repair-ticket.validation';
import { validateExportResidenceReportBody } from '../../src/modules/residence-reports/residence-report.validation';
import { validateListConnectionsQuery } from '../../src/modules/roommates/connection.validation';
import {
  validateListInvitationsQuery,
  validateRespondInvitationBody,
} from '../../src/modules/roommates/group.validation';
import {
  validateListRoommateCandidatesQuery,
  validateUpdateRoommateVisibilityBody,
  validateUpsertRoommateProfileBody,
} from '../../src/modules/roommates/roommate.validation';
import {
  validateUpdateOperationalStatus,
  validateUpdateVisibility,
} from '../../src/modules/rooms/room-management.validation';

const MIDDLEWARE_PATH = path.resolve(
  __dirname,
  '../../src/modules/landlord-verifications/landlord-verification.middleware.ts',
);

const VALID_UUID = '550e8400-e29b-41d4-a716-446655440000';
const VALID_JPEG_BUFFER = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
const VALID_PNG_BUFFER = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const VALID_WEBP_BUFFER = Buffer.from([
  0x52, 0x49, 0x46, 0x46, 0x00, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50,
]);

const FORBIDDEN_ENUM_CODES = [
  'PENDING',
  'APPROVED',
  'REJECTED',
  'CANCELLED',
  'ACCEPTED',
  'ELECTRICITY',
  'WATER',
  'RESOLVED',
  'LOW',
  'MEDIUM',
  'HIGH',
  'URGENT',
  'LANDLORD',
  'TENANT',
  'ADMIN',
  'MALE',
  'FEMALE',
  'ANY',
  'EARLY',
  'FLEXIBLE',
  'LATE',
  'RARELY',
  'OCCASIONALLY',
  'FREQUENTLY',
  'QUIET',
  'MODERATE',
  'LIVELY',
  'VACANT',
  'HELD',
  'RENTED',
  'MAINTENANCE',
  'VISIBLE',
  'HIDDEN',
  'SUBMITTED',
  'ACTIVE',
  'LOCKED',
  'INACTIVE',
  'DELETED',
  'SENT',
  'RECEIVED',
  'ALL',
  'SEARCHING',
  'PAUSED',
] as const;

const FORBIDDEN_FIELD_NAMES = [
  'preferredGender',
  'sleepSchedule',
  'cccdFront',
  'cccdBack',
  'ownershipProof',
] as const;

const FORBIDDEN_MULTER_ENGLISH = [
  'Too many files',
  'Too many fields',
  'Unexpected field',
  'File too large',
  'Field value too long',
  'LIMIT_FILE_COUNT',
  'LIMIT_FIELD_COUNT',
  'LIMIT_UNEXPECTED_FILE',
  'LIMIT_FILE_SIZE',
  'LIMIT_FIELD_VALUE',
  'LIMIT_PART_COUNT',
] as const;

function captureValidationError(fn: () => unknown): ApiError {
  let caught: unknown;
  try {
    fn();
  } catch (err) {
    caught = err;
  }
  assert.ok(caught instanceof ApiError, `Expected ApiError to be thrown, got ${String(caught)}`);
  assert.equal(caught.statusCode, 400);
  assert.equal(caught.code, 'VALIDATION_ERROR');
  return caught;
}

function assertCleanVietnameseMessage(message: string, context: string): void {
  for (const code of FORBIDDEN_ENUM_CODES) {
    const pattern = new RegExp(`\\b${code}\\b`);
    assert.equal(
      pattern.test(message),
      false,
      `${context}: message must not leak raw enum code "${code}": ${message}`,
    );
  }
  for (const field of FORBIDDEN_FIELD_NAMES) {
    assert.equal(
      message.includes(field),
      false,
      `${context}: message must not leak raw field name "${field}": ${message}`,
    );
  }
}

function buildThreeValidFilesForm(): FormData {
  const form = new FormData();
  form.append('cccdFront', new Blob([VALID_JPEG_BUFFER], { type: 'image/jpeg' }), 'front.jpg');
  form.append('cccdBack', new Blob([VALID_PNG_BUFFER], { type: 'image/png' }), 'back.png');
  form.append(
    'ownershipProof',
    new Blob([VALID_WEBP_BUFFER], { type: 'image/webp' }),
    'proof.webp',
  );
  return form;
}

async function postToUploadMiddleware(formData: FormData): Promise<{
  status: number;
  body: { code?: string; message?: string; ok?: boolean };
}> {
  const testApp = express();
  testApp.post('/upload', uploadLandlordVerificationDocuments, (_req: Request, res: Response) => {
    res.status(200).json({ ok: true });
  });
  testApp.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof ApiError) {
      res.status(err.statusCode).json({ code: err.code, message: err.message });
      return;
    }
    res.status(500).json({ code: 'INTERNAL_ERROR', message: String(err) });
  });

  const server = testApp.listen(0);
  try {
    const port = (server.address() as AddressInfo).port;
    const response = await fetch(`http://127.0.0.1:${port}/upload`, {
      method: 'POST',
      body: formData,
    });
    const body = (await response.json()) as { code?: string; message?: string; ok?: boolean };
    return { status: response.status, body };
  } finally {
    server.closeAllConnections?.();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

test('landlord-verification.middleware defines explicit Multer limits (files: 3, fields: 10)', () => {
  const source = fs.readFileSync(MIDDLEWARE_PATH, 'utf8');
  assert.match(source, /limits:\s*\{[\s\S]*?fileSize:\s*MAX_VERIFICATION_FILE_SIZE[\s\S]*?\}/);
  assert.match(source, /limits:\s*\{[\s\S]*?files:\s*3\b[\s\S]*?\}/);
  assert.match(source, /limits:\s*\{[\s\S]*?fields:\s*10\b[\s\S]*?\}/);
  assert.match(source, /err\.code\s*===\s*'LIMIT_FILE_COUNT'/);
  assert.match(source, /err\.code\s*===\s*'LIMIT_FIELD_COUNT'/);
});

test('uploadLandlordVerificationDocuments allows 3 valid files with optional consent metadata fields', async () => {
  const form = buildThreeValidFilesForm();
  form.append('kycConsent', 'true');
  form.append('privacyConsent', 'true');

  const res = await postToUploadMiddleware(form);
  assert.equal(res.status, 200);
  assert.equal(res.body.ok, true);
});

test('uploadLandlordVerificationDocuments rejects 4 files with 400 INVALID_FILE_UPLOAD and Vietnamese message', async () => {
  const form = buildThreeValidFilesForm();
  form.append('cccdFront', new Blob([VALID_JPEG_BUFFER], { type: 'image/jpeg' }), 'extra.jpg');

  const res = await postToUploadMiddleware(form);
  assert.equal(res.status, 400);
  assert.equal(res.body.code, 'INVALID_FILE_UPLOAD');
  assert.equal(
    res.body.message,
    'Số lượng file tải lên vượt quá giới hạn tối đa 3 file',
  );
  for (const term of FORBIDDEN_MULTER_ENGLISH) {
    assert.equal(res.body.message?.includes(term), false, `Must not include "${term}"`);
  }
});

test('uploadLandlordVerificationDocuments rejects 11 text fields with 400 INVALID_FILE_UPLOAD and Vietnamese message', async () => {
  const form = buildThreeValidFilesForm();
  for (let i = 1; i <= 11; i += 1) {
    form.append(`meta_${i}`, `val_${i}`);
  }

  const res = await postToUploadMiddleware(form);
  assert.equal(res.status, 400);
  assert.equal(res.body.code, 'INVALID_FILE_UPLOAD');
  assert.equal(
    res.body.message,
    'Số lượng trường dữ liệu gửi lên vượt quá giới hạn cho phép',
  );
  for (const term of FORBIDDEN_MULTER_ENGLISH) {
    assert.equal(res.body.message?.includes(term), false, `Must not include "${term}"`);
  }
});

test('uploadLandlordVerificationDocuments keeps 413 FILE_TOO_LARGE and 400 unexpected field handlers intact', async () => {
  const oversized = Buffer.alloc(5 * 1024 * 1024 + 1, 0x00);
  VALID_JPEG_BUFFER.copy(oversized, 0);
  const largeForm = new FormData();
  largeForm.append('cccdFront', new Blob([oversized], { type: 'image/jpeg' }), 'big.jpg');
  largeForm.append('cccdBack', new Blob([VALID_PNG_BUFFER], { type: 'image/png' }), 'back.png');
  largeForm.append('ownershipProof', new Blob([VALID_WEBP_BUFFER], { type: 'image/webp' }), 'proof.webp');

  const largeRes = await postToUploadMiddleware(largeForm);
  assert.equal(largeRes.status, 413);
  assert.equal(largeRes.body.code, 'FILE_TOO_LARGE');

  const unexpectedForm = new FormData();
  unexpectedForm.append('extraDoc', new Blob([VALID_JPEG_BUFFER], { type: 'image/jpeg' }), 'extra.jpg');
  const unexpectedRes = await postToUploadMiddleware(unexpectedForm);
  assert.equal(unexpectedRes.status, 400);
  assert.equal(unexpectedRes.body.code, 'INVALID_FILE_UPLOAD');
  assert.match(unexpectedRes.body.message ?? '', /Trường tải file không hợp lệ/);
});

test('uploadLandlordVerificationDocuments maps unhandled MulterError codes to generic Vietnamese 400 INVALID_FILE_UPLOAD', async () => {
  const form = buildThreeValidFilesForm();
  form.append('note', 'a'.repeat(1024 * 1024 + 1));

  const res = await postToUploadMiddleware(form);
  assert.equal(res.status, 400);
  assert.equal(res.body.code, 'INVALID_FILE_UPLOAD');
  assert.equal(res.body.message, 'Dữ liệu file tải lên không hợp lệ');
  for (const term of FORBIDDEN_MULTER_ENGLISH) {
    assert.equal(res.body.message?.includes(term), false, `Must not include "${term}"`);
  }
});

test('all 11 validation modules return clean Vietnamese enum messages and preserve errors keys', () => {
  const cases: Array<{
    name: string;
    run: () => unknown;
    expected: Record<string, string>;
  }> = [
    {
      name: '1. rental-request.validation.ts',
      run: () => validateRentalRequestFilterQuery({ status: 'INVALID' }),
      expected: {
        status: 'Trạng thái lọc chỉ được là Chờ duyệt, Đã duyệt hoặc Đã từ chối',
      },
    },
    {
      name: '2a. landlord-verification.validation.ts (status)',
      run: () => validateAdminVerificationListQuery({ status: 'INVALID' }),
      expected: {
        status: 'Trạng thái hồ sơ xác minh phải là Chờ duyệt, Đã duyệt hoặc Đã từ chối',
      },
    },
    {
      name: '2b. landlord-verification.validation.ts (FIELD_LABELS)',
      run: () => extractAndValidateVerificationFiles({}),
      expected: {
        cccdFront: 'Vui lòng tải lên Ảnh CCCD mặt trước',
        cccdBack: 'Vui lòng tải lên Ảnh CCCD mặt sau',
        ownershipProof: 'Vui lòng tải lên Giấy tờ chứng minh quyền sở hữu/cho thuê',
      },
    },
    {
      name: '3. invoice.validation.ts',
      run: () =>
        validateRecordMeterReadingBody({
          billingMonth: '2026-01',
          meterType: 'GAS',
          currentValue: 10,
        }),
      expected: {
        meterType: 'Loại đồng hồ chỉ chấp nhận Điện hoặc Nước',
      },
    },
    {
      name: '4. complaint.validation.ts',
      run: () =>
        validateResolveComplaintBody({
          status: 'INVALID',
          resolution: 'Kết luận kiểm tra khiếu nại đủ dài',
        }),
      expected: {
        status: 'Trạng thái kết luận chỉ chấp nhận Đã giải quyết hoặc Đã từ chối',
      },
    },
    {
      name: '5a. repair-ticket.validation.ts (priority)',
      run: () =>
        validateCreateRepairTicketBody({
          roomId: VALID_UUID,
          title: 'Sự cố đèn phòng',
          description: 'Đèn phòng không sáng cần kiểm tra',
          priority: 'INVALID',
        }),
      expected: {
        priority: 'Mức độ ưu tiên phải thuộc Thấp, Trung bình, Cao hoặc Khẩn cấp',
      },
    },
    {
      name: '5b. repair-ticket.validation.ts (costBearer)',
      run: () =>
        validateCompleteRepairTicketBody({
          repairCost: 150000,
          costBearer: 'INVALID',
        }),
      expected: {
        costBearer: 'Bên chịu chi phí phải là Chủ trọ hoặc Người thuê',
      },
    },
    {
      name: '6. connection.validation.ts',
      run: () => validateListConnectionsQuery({ direction: 'INVALID', status: 'INVALID' }),
      expected: {
        direction: 'Hướng lời mời chỉ chấp nhận Đã gửi, Đã nhận hoặc Tất cả',
        status: 'Trạng thái lời mời chỉ chấp nhận Chờ phản hồi, Đã chấp nhận, Đã từ chối hoặc Đã hủy',
      },
    },
    {
      name: '7a. group.validation.ts (list query)',
      run: () => validateListInvitationsQuery({ direction: 'INVALID', status: 'INVALID' }),
      expected: {
        direction: 'Hướng lời mời nhóm chỉ chấp nhận Đã nhận, Đã gửi hoặc Tất cả',
        status:
          'Trạng thái lời mời nhóm chỉ chấp nhận Chờ phản hồi, Đã chấp nhận, Đã từ chối hoặc Đã hủy',
      },
    },
    {
      name: '7b. group.validation.ts (respond body)',
      run: () => validateRespondInvitationBody({ status: 'INVALID' }),
      expected: {
        status: 'Trạng thái phản hồi chỉ chấp nhận Đã chấp nhận, Đã từ chối hoặc Đã hủy',
      },
    },
    {
      name: '8a. roommate.validation.ts (upsert body)',
      run: () =>
        validateUpsertRoommateProfileBody({
          gender: 'INVALID',
          preferredGender: 'INVALID',
          districtKeyword: 'Thủ Đức',
          maxBudget: 3000000,
          sleepSchedule: 'INVALID',
          smoking: false,
          hasPets: false,
          cookingFrequency: 'INVALID',
          noiseLevel: 'INVALID',
          status: 'INVALID',
        }),
      expected: {
        gender: 'Giới tính phải là Nam hoặc Nữ',
        preferredGender: 'Giới tính mong muốn phải là Nam, Nữ hoặc Bất kỳ',
        sleepSchedule: 'Giờ giấc sinh hoạt phải là Ngủ sớm, Linh hoạt hoặc Thức khuya',
        cookingFrequency: 'Tần suất nấu ăn phải là Ít nấu ăn, Thỉnh thoảng hoặc Thường xuyên',
        noiseLevel: 'Mức độ ồn ào phải là Yên tĩnh, Vừa phải hoặc Sôi nổi',
        status: 'Trạng thái hồ sơ phải là Đang tìm bạn hoặc Tạm dừng',
      },
    },
    {
      name: '8b. roommate.validation.ts (visibility body)',
      run: () => validateUpdateRoommateVisibilityBody({ status: 'INVALID' }),
      expected: {
        status: 'Trạng thái hồ sơ phải là Đang tìm bạn hoặc Tạm dừng',
      },
    },
    {
      name: '8c. roommate.validation.ts (candidates query)',
      run: () =>
        validateListRoommateCandidatesQuery({
          preferredGender: 'INVALID',
          sleepSchedule: 'INVALID',
        }),
      expected: {
        preferredGender: 'Giới tính mong muốn phải là Nam hoặc Nữ',
        sleepSchedule: 'Giờ giấc sinh hoạt phải là Ngủ sớm, Linh hoạt hoặc Thức khuya',
      },
    },
    {
      name: '9a. room-management.validation.ts (occupancyStatus)',
      run: () => validateUpdateOperationalStatus({ occupancyStatus: 'INVALID' }),
      expected: {
        occupancyStatus: 'Trạng thái vận hành chỉ được phép là Còn trống hoặc Đang bảo trì',
      },
    },
    {
      name: '9b. room-management.validation.ts (visibilityStatus)',
      run: () => validateUpdateVisibility({ visibilityStatus: 'INVALID' }),
      expected: {
        visibilityStatus: 'Trạng thái hiển thị chỉ được phép là Đang hiển thị hoặc Đang ẩn',
      },
    },
    {
      name: '10a. assistant.validation.ts (history role)',
      run: () =>
        validateAssistantQueryBody({
          question: 'Phòng trọ gần UIT?',
          history: [{ role: 'system', content: 'xin chào' }],
        }),
      expected: {
        'history.0.role': 'Vai trò tin nhắn lịch sử phải là Người dùng hoặc Trợ lý',
      },
    },
    {
      name: '10b. assistant.validation.ts (action status)',
      run: () => validateUpdateMessageActionStatusBody({ status: 'INVALID' }),
      expected: {
        status: 'Trạng thái thao tác phải là Đã xác nhận hoặc Đã hủy',
      },
    },
    {
      name: '11a. admin.validation.ts (users query)',
      run: () =>
        validateListAdminUsersQuery({
          role: 'INVALID',
          accountStatus: 'INVALID',
        }),
      expected: {
        role: 'Vai trò phải là Người thuê, Chủ trọ hoặc Quản trị viên',
        accountStatus:
          'Trạng thái tài khoản phải là Đang hoạt động, Đã khóa, Không hoạt động hoặc Đã xóa',
      },
    },
    {
      name: '11b. admin.validation.ts (rooms query)',
      run: () =>
        validateListAdminRoomsQuery({
          visibilityStatus: 'INVALID',
          occupancyStatus: 'INVALID',
        }),
      expected: {
        visibilityStatus: 'Trạng thái hiển thị phải là Đang hiển thị hoặc Đang ẩn',
        occupancyStatus:
          'Trạng thái vận hành phải là Còn trống, Đang giữ chỗ, Đang cho thuê hoặc Đang bảo trì',
      },
    },
  ];

  for (const tc of cases) {
    const err = captureValidationError(tc.run);
    const errors = err.errors;
    assert.ok(errors && typeof errors === 'object', `${tc.name}: expected errors object`);

    for (const [key, expectedMessage] of Object.entries(tc.expected)) {
      assert.ok(Array.isArray(errors[key]), `${tc.name}: expected errors.${key} to exist`);
      assert.equal(errors[key][0], expectedMessage, `${tc.name}: errors.${key} mismatch`);
      assertCleanVietnameseMessage(errors[key][0], `${tc.name} errors.${key}`);
    }
  }
});

test('residence-report.validation.ts preserves CSV and XLSX file format labels', () => {
  const err = captureValidationError(() => validateExportResidenceReportBody({ format: 'PDF' }));
  const errors = err.errors;
  assert.ok(errors && Array.isArray(errors.format));
  assert.equal(errors.format[0], 'Định dạng xuất file chỉ hỗ trợ CSV hoặc XLSX');
});

test('extractAndValidateVerificationFiles uses Vietnamese labels in top-level message and keeps field keys in errors', () => {
  const err = captureValidationError(() => extractAndValidateVerificationFiles({}));
  assert.equal(
    err.message,
    'Thiếu tài liệu xác minh bắt buộc: Ảnh CCCD mặt trước, Ảnh CCCD mặt sau, Giấy tờ chứng minh quyền sở hữu/cho thuê',
  );
  assertCleanVietnameseMessage(err.message, 'missing verification files message');
  assert.deepEqual(Object.keys(err.errors ?? {}), ['cccdFront', 'cccdBack', 'ownershipProof']);

  let formatErr: unknown;
  try {
    extractAndValidateVerificationFiles({
      cccdFront: [{ mimetype: 'image/jpeg', buffer: Buffer.from('not-an-image') }],
      cccdBack: [{ mimetype: 'image/png', buffer: VALID_PNG_BUFFER }],
      ownershipProof: [{ mimetype: 'image/webp', buffer: VALID_WEBP_BUFFER }],
    });
  } catch (caught) {
    formatErr = caught;
  }
  assert.ok(formatErr instanceof ApiError);
  assert.equal(formatErr.statusCode, 400);
  assert.equal(formatErr.code, 'INVALID_IMAGE_FORMAT');
  assert.match(formatErr.message, /Ảnh CCCD mặt trước:/);
  assertCleanVietnameseMessage(formatErr.message, 'invalid image format message');
  assert.ok(Array.isArray(formatErr.errors?.cccdFront));
});

test('invoice.validation.ts returns clean Vietnamese errors for all remaining z.enum schemas', () => {
  const forbiddenInvoiceCodes = [
    ...FORBIDDEN_ENUM_CODES,
    'DRAFT',
    'ISSUED',
    'PARTIALLY_PAID',
    'PAID',
    'OVERDUE',
    'MONTHLY',
    'ADJUSTMENT',
    'LIQUIDATION',
    'RENT',
    'PRORATED_RENT',
    'WATER_ESTIMATED',
    'SERVICE_FEE',
    'REPAIR',
    'OLD_DEBT',
    'DAMAGE',
    'PENALTY',
    'OTHER',
  ] as const;

  const cases: Array<{
    name: string;
    run: () => unknown;
    expected: Record<string, string>;
  }> = [
    {
      name: 'listRoomMeterReadingsQuerySchema.meterType',
      run: () => validateListRoomMeterReadingsQuery({ meterType: 'INVALID' }),
      expected: {
        meterType: 'Loại đồng hồ chỉ chấp nhận Điện hoặc Nước',
      },
    },
    {
      name: 'editableInvoiceItemSchema.itemType',
      run: () =>
        validateUpdateDraftInvoiceBody({
          items: [
            {
              itemType: 'OLD_DEBT',
              description: 'Nợ cũ',
              quantity: 1,
              unitPrice: 100000,
            },
          ],
        }),
      expected: {
        'items.0.itemType':
          'Loại khoản mục chỉ chấp nhận Tiền phòng, Tiền thuê theo ngày, Tiền điện, Tiền nước, Nước tạm tính, Phí dịch vụ, Sửa chữa, Hư hỏng, Phạt, Điều chỉnh hoặc Khác',
      },
    },
    {
      name: 'listInvoicesQuerySchema.status and invoiceType',
      run: () => validateListInvoicesQuery({ status: 'INVALID', invoiceType: 'INVALID' }),
      expected: {
        status:
          'Trạng thái hóa đơn phải là Bản nháp, Đã phát hành, Thanh toán một phần, Đã thanh toán, Quá hạn hoặc Đã hủy',
        invoiceType: 'Loại hóa đơn chỉ chấp nhận Hàng tháng, Điều chỉnh hoặc Thanh lý',
      },
    },
  ];

  for (const tc of cases) {
    const err = captureValidationError(tc.run);
    const errors = err.errors;
    assert.ok(errors && typeof errors === 'object', `${tc.name}: expected errors object`);

    for (const [key, expectedMessage] of Object.entries(tc.expected)) {
      assert.ok(Array.isArray(errors[key]), `${tc.name}: expected errors.${key} to exist`);
      assert.equal(errors[key][0], expectedMessage, `${tc.name}: errors.${key} mismatch`);
      assert.equal(/Invalid|expected|one of/i.test(errors[key][0]), false, `${tc.name}: must not leak Zod English wording`);
      for (const code of forbiddenInvoiceCodes) {
        assert.equal(
          new RegExp(`\\b${code}\\b`).test(errors[key][0]),
          false,
          `${tc.name}: message must not leak raw enum code "${code}": ${errors[key][0]}`,
        );
      }
    }
  }
});
