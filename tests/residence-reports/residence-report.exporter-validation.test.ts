import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import ExcelJS from 'exceljs';
import { ApiError } from '../../src/common/errors/api-error';
import {
  buildExportFilename,
  buildResidenceReportCsv,
  buildResidenceReportXlsx,
  escapeCsvCell,
  EXPORT_HEADERS,
  formatIsoDateToVnDisplay,
  sanitizeSpreadsheetCell,
} from '../../src/modules/residence-reports/residence-report.exporter';
import type { ResidenceReportItemDTO } from '../../src/modules/residence-reports/residence-report.types';
import {
  MAX_CUSTOM_MESSAGE_LENGTH,
  MAX_FILTER_IDS,
  MAX_NEW_RESIDENTS_DAYS,
  validateExportResidenceReportBody,
  validatePropertyId,
  validateRemindResidenceReportBody,
  validateResidenceReportQuery,
} from '../../src/modules/residence-reports/residence-report.validation';

const UUID_1 = '11111111-2222-4333-8444-555555555555';
const UUID_2 = '22222222-3333-4444-8555-666666666666';

function makeUuid(index: number): string {
  const tail = String(index).padStart(12, '0');
  return `aaaaaaaa-bbbb-4ccc-8ddd-${tail}`;
}

function assertValidationError(fn: () => unknown, expectedField?: string): ApiError {
  let caught: unknown;
  try {
    fn();
  } catch (error) {
    caught = error;
  }

  assert.ok(caught instanceof ApiError, 'Expected ApiError to be thrown');
  assert.equal(caught.statusCode, 400);
  assert.equal(caught.code, 'VALIDATION_ERROR');
  if (expectedField) {
    const hasFieldError =
      caught.errors !== undefined &&
      Object.entries(caught.errors).some(
        ([key, messages]) =>
          (key === expectedField || key.startsWith(`${expectedField}.`)) &&
          Array.isArray(messages) &&
          messages.length > 0,
      );
    assert.ok(hasFieldError, `Expected errors.${expectedField} (or nested element) to be populated`);
  }
  return caught;
}

describe('Residence Report Validation', () => {
  test('validatePropertyId chấp nhận UUID hợp lệ (trim khoảng trắng) và từ chối chuỗi sai', () => {
    assert.equal(validatePropertyId(`  ${UUID_1}  `), UUID_1);
    assertValidationError(() => validatePropertyId('not-a-uuid'), 'propertyId');
    assertValidationError(() => validatePropertyId(''), 'propertyId');
    assertValidationError(() => validatePropertyId(undefined), 'propertyId');
  });

  test('validateResidenceReportQuery trả mặc định onlyMissingData = false khi query rỗng', () => {
    assert.deepEqual(validateResidenceReportQuery({}), {
      roomIds: undefined,
      residentUserIds: undefined,
      newResidentsWithinDays: undefined,
      onlyMissingData: false,
    });
    assert.deepEqual(validateResidenceReportQuery(undefined), {
      roomIds: undefined,
      residentUserIds: undefined,
      newResidentsWithinDays: undefined,
      onlyMissingData: false,
    });
  });

  test('validateResidenceReportQuery hỗ trợ roomIds & residentUserIds dạng CSV hoặc mảng và khử trùng lặp', () => {
    const parsed = validateResidenceReportQuery({
      roomIds: ` ${UUID_1} , ${UUID_2}, ${UUID_1} `,
      residentUserIds: [UUID_2, UUID_1, UUID_2],
      newResidentsWithinDays: '30',
      onlyMissingData: 'true',
    });

    assert.deepEqual(parsed, {
      roomIds: [UUID_1, UUID_2],
      residentUserIds: [UUID_2, UUID_1],
      newResidentsWithinDays: 30,
      onlyMissingData: true,
    });
  });

  test('validateResidenceReportQuery từ chối UUID sai, vượt 200 phần tử, newResidentsWithinDays sai và onlyMissingData sai', () => {
    assertValidationError(() => validateResidenceReportQuery({ roomIds: `${UUID_1},bad-id` }), 'roomIds');
    assertValidationError(() => validateResidenceReportQuery({ residentUserIds: ['bad-id'] }), 'residentUserIds');

    const tooManyIds = Array.from({ length: MAX_FILTER_IDS + 1 }, (_, i) => makeUuid(i));
    assertValidationError(() => validateResidenceReportQuery({ roomIds: tooManyIds }), 'roomIds');
    assertValidationError(() => validateResidenceReportQuery({ residentUserIds: tooManyIds }), 'residentUserIds');

    assertValidationError(() => validateResidenceReportQuery({ newResidentsWithinDays: '0' }), 'newResidentsWithinDays');
    assertValidationError(
      () => validateResidenceReportQuery({ newResidentsWithinDays: String(MAX_NEW_RESIDENTS_DAYS + 1) }),
      'newResidentsWithinDays',
    );
    assertValidationError(() => validateResidenceReportQuery({ newResidentsWithinDays: '3.5' }), 'newResidentsWithinDays');
    assertValidationError(() => validateResidenceReportQuery({ onlyMissingData: 'yes' }), 'onlyMissingData');

    // Chặn query rỗng hoặc sai kiểu âm thầm bỏ bộ lọc
    assertValidationError(() => validateResidenceReportQuery({ roomIds: '' }), 'roomIds');
    assertValidationError(() => validateResidenceReportQuery({ roomIds: '   ' }), 'roomIds');
    assertValidationError(() => validateResidenceReportQuery({ roomIds: [] }), 'roomIds');
    assertValidationError(() => validateResidenceReportQuery({ roomIds: [UUID_1, ''] }), 'roomIds');
    assertValidationError(() => validateResidenceReportQuery({ roomIds: null }), 'roomIds');
    assertValidationError(() => validateResidenceReportQuery({ residentUserIds: '' }), 'residentUserIds');
    assertValidationError(() => validateResidenceReportQuery({ residentUserIds: '   ' }), 'residentUserIds');
    assertValidationError(() => validateResidenceReportQuery({ residentUserIds: [] }), 'residentUserIds');
    assertValidationError(
      () => validateResidenceReportQuery({ residentUserIds: [UUID_1, ''] }),
      'residentUserIds',
    );
    assertValidationError(
      () => validateResidenceReportQuery({ newResidentsWithinDays: '' }),
      'newResidentsWithinDays',
    );
    assertValidationError(
      () => validateResidenceReportQuery({ newResidentsWithinDays: '   ' }),
      'newResidentsWithinDays',
    );
    assertValidationError(
      () => validateResidenceReportQuery({ newResidentsWithinDays: null }),
      'newResidentsWithinDays',
    );
    assertValidationError(
      () => validateResidenceReportQuery({ newResidentsWithinDays: ['30'] }),
      'newResidentsWithinDays',
    );
    assertValidationError(() => validateResidenceReportQuery({ onlyMissingData: '' }), 'onlyMissingData');
    assertValidationError(() => validateResidenceReportQuery({ onlyMissingData: '   ' }), 'onlyMissingData');
    assertValidationError(() => validateResidenceReportQuery({ onlyMissingData: null }), 'onlyMissingData');
    assertValidationError(
      () => validateResidenceReportQuery({ onlyMissingData: ['true'] }),
      'onlyMissingData',
    );
  });

  test('validateExportResidenceReportBody mặc định CSV và từ chối format/field không hợp lệ', () => {
    assert.deepEqual(validateExportResidenceReportBody(undefined), { format: 'CSV' });
    assert.deepEqual(validateExportResidenceReportBody({}), { format: 'CSV' });

    const parsed = validateExportResidenceReportBody({
      format: 'XLSX',
      roomIds: [UUID_1, UUID_1],
      residentUserIds: [UUID_2],
      newResidentsWithinDays: 7,
    });
    assert.deepEqual(parsed, {
      format: 'XLSX',
      roomIds: [UUID_1],
      residentUserIds: [UUID_2],
      newResidentsWithinDays: 7,
    });

    assertValidationError(() => validateExportResidenceReportBody({ format: 'PDF' }), 'format');
    assertValidationError(() => validateExportResidenceReportBody({ format: 'CSV', extraField: 1 }));
    assertValidationError(() => validateExportResidenceReportBody({ roomIds: [] }), 'roomIds');
    assertValidationError(
      () => validateExportResidenceReportBody({ residentUserIds: [] }),
      'residentUserIds',
    );
    assertValidationError(
      () => validateExportResidenceReportBody({ format: 'CSV', newResidentsWithinDays: 0 }),
      'newResidentsWithinDays',
    );
  });

  test('validateRemindResidenceReportBody hỗ trợ body rỗng, khử trùng lặp UUID, trim customMessage và từ chối lỗi', () => {
    assert.deepEqual(validateRemindResidenceReportBody(undefined), {});
    assert.deepEqual(validateRemindResidenceReportBody({}), {});

    const parsed = validateRemindResidenceReportBody({
      residentUserIds: [UUID_1, UUID_2, UUID_1],
      customMessage: '  Vui lòng cập nhật CCCD trước 17h.  ',
    });
    assert.deepEqual(parsed, {
      residentUserIds: [UUID_1, UUID_2],
      customMessage: 'Vui lòng cập nhật CCCD trước 17h.',
    });

    assertValidationError(() => validateRemindResidenceReportBody({ residentUserIds: [] }), 'residentUserIds');
    assertValidationError(() => validateRemindResidenceReportBody({ residentUserIds: ['invalid'] }), 'residentUserIds');
    assertValidationError(
      () => validateRemindResidenceReportBody({ customMessage: 'a'.repeat(MAX_CUSTOM_MESSAGE_LENGTH + 1) }),
      'customMessage',
    );
    assertValidationError(
      () =>
        validateRemindResidenceReportBody({
          customMessage: `  ${'a'.repeat(MAX_CUSTOM_MESSAGE_LENGTH)}  `,
        }),
      'customMessage',
    );
    assertValidationError(() => validateRemindResidenceReportBody({ customMessage: '' }), 'customMessage');
    assertValidationError(() => validateRemindResidenceReportBody({ customMessage: '   ' }), 'customMessage');
    assertValidationError(() => validateRemindResidenceReportBody({ customMessage: '\t\n  ' }), 'customMessage');
    assert.deepEqual(validateRemindResidenceReportBody({ customMessage: '  Dòng 1\nDòng 2  ' }), {
      customMessage: 'Dòng 1\nDòng 2',
    });
    assertValidationError(() => validateRemindResidenceReportBody({ unknownKey: true }));
  });

  test('chuẩn hóa UUID chữ hoa/hỗn hợp về lowercase và khử trùng lặp không phân biệt hoa thường', () => {
    const lowerHex1 = 'aaaa1111-bbbb-4ccc-8ddd-eeee11111111';
    const upper1 = lowerHex1.toUpperCase();
    const mixed2 = '22222222-3333-4444-8555-66666666666A';
    const lower2 = mixed2.toLowerCase();

    assert.equal(validatePropertyId(` ${upper1} `), lowerHex1);

    const query = validateResidenceReportQuery({
      roomIds: `${upper1},${lowerHex1}`,
      residentUserIds: [mixed2, lower2],
    });
    assert.deepEqual(query.roomIds, [lowerHex1]);
    assert.deepEqual(query.residentUserIds, [lower2]);

    const exportBody = validateExportResidenceReportBody({
      format: 'XLSX',
      roomIds: [upper1],
      residentUserIds: [mixed2, lower2],
    });
    assert.deepEqual(exportBody.roomIds, [lowerHex1]);
    assert.deepEqual(exportBody.residentUserIds, [lower2]);

    const remindBody = validateRemindResidenceReportBody({
      residentUserIds: [upper1, lowerHex1, mixed2],
    });
    assert.deepEqual(remindBody.residentUserIds, [lowerHex1, lower2]);
  });
});

function makeResidentItem(overrides: Partial<ResidenceReportItemDTO> = {}): ResidenceReportItemDTO {
  return {
    userId: UUID_1,
    contractId: UUID_2,
    contractStatus: 'ACTIVE',
    roomId: makeUuid(1),
    roomCode: 'P.101',
    residentRole: 'CONTRACT_HOLDER',
    fullName: 'Nguyễn Văn An',
    phone: '0901234567',
    dateOfBirth: '2001-05-15',
    idCardNumber: '079201012345',
    idCardIssuedDate: '2022-08-10',
    idCardIssuedPlace: 'Cục Cảnh sát QLHC về TTXH',
    address: '123 Lê Lợi, Quận 1, TP.HCM',
    moveInDate: '2026-11-20',
    missingFields: [],
    isComplete: true,
    ...overrides,
  };
}

describe('Residence Report Exporter', () => {
  test('sanitizeSpreadsheetCell gắn tiền tố nháy đơn cho mọi công thức và giữ nguyên chuỗi thường', () => {
    const dangerous = [
      '=SUM(A1)',
      "+cmd|' /C calc'!A0",
      '-2+3',
      '@SUM(1+1)',
      '\t=1+1',
      '\r+1',
      '  =HYPERLINK("http://evil")',
      '\tplain',
      '\rplain',
    ];
    for (const raw of dangerous) {
      assert.equal(sanitizeSpreadsheetCell(raw), `'${raw}`);
    }

    const safe = ['Nguyễn Văn An', '079201012345', '0901234567', '15/05/2000', 'P.101', ''];
    for (const raw of safe) {
      assert.equal(sanitizeSpreadsheetCell(raw), raw);
    }
  });

  test('escapeCsvCell tuân thủ RFC 4180 và kết hợp chống formula injection', () => {
    assert.equal(escapeCsvCell('Bình thường'), 'Bình thường');
    assert.equal(escapeCsvCell('123 Lê Lợi, Q.1'), '"123 Lê Lợi, Q.1"');
    assert.equal(escapeCsvCell('Phòng "VIP"'), '"Phòng ""VIP"""');
    assert.equal(escapeCsvCell('Dòng 1\nDòng 2'), '"Dòng 1\nDòng 2"');
    assert.equal(escapeCsvCell('=1,2'), '"\'=1,2"');
  });

  test('formatIsoDateToVnDisplay chuyển YYYY-MM-DD sang DD/MM/YYYY và null sang rỗng', () => {
    assert.equal(formatIsoDateToVnDisplay('2001-05-15'), '15/05/2001');
    assert.equal(formatIsoDateToVnDisplay(null), '');
  });

  test('buildResidenceReportCsv gắn UTF-8 BOM, 12 cột tiếng Việt, DD/MM/YYYY và trạng thái hồ sơ', () => {
    const row1 = makeResidentItem();
    const row2 = makeResidentItem({
      userId: makeUuid(2),
      roomCode: 'P.102',
      residentRole: 'CO_RESIDENT',
      fullName: 'Trần Thị Bình',
      phone: '0909876543',
      dateOfBirth: '2002-09-20',
      idCardNumber: null,
      idCardIssuedDate: null,
      idCardIssuedPlace: null,
      address: '45 Nguyễn Huệ, TP. Huế',
      moveInDate: '2026-11-25',
      missingFields: ['idCardNumber', 'idCardIssuedDate', 'idCardIssuedPlace'],
      isComplete: false,
    });

    const csvBuffer = buildResidenceReportCsv([row1, row2]);
    assert.deepEqual([...csvBuffer.subarray(0, 3)], [0xef, 0xbb, 0xbf]);

    const content = csvBuffer.subarray(3).toString('utf8');
    const lines = content.split('\r\n');
    assert.equal(lines[0], EXPORT_HEADERS.join(','));
    assert.equal(EXPORT_HEADERS.length, 12);
    assert.ok(lines[1].includes('15/05/2001'));
    assert.ok(lines[1].includes('079201012345'));
    assert.ok(lines[1].includes('Đầy đủ'));
    assert.ok(lines[2].includes('Người ở cùng'));
    assert.ok(lines[2].includes('"Thiếu: Số CCCD/CMND, Ngày cấp CCCD, Nơi cấp CCCD"'));
    assert.equal(lines[3], '');

    const emptyCsv = buildResidenceReportCsv([]);
    assert.deepEqual([...emptyCsv.subarray(0, 3)], [0xef, 0xbb, 0xbf]);
    assert.equal(emptyCsv.subarray(3).toString('utf8'), `${EXPORT_HEADERS.join(',')}\r\n`);

    const formulaCsv = buildResidenceReportCsv([
      makeResidentItem({ fullName: '=1,2', address: 'Phòng "VIP"' }),
    ]);
    const formulaContent = formulaCsv.subarray(3).toString('utf8');
    assert.ok(formulaContent.includes('"\'=1,2"'));
    assert.ok(!formulaContent.includes("''=1,2"));
    assert.ok(formulaContent.includes('"Phòng ""VIP"""'));
  });

  test('buildResidenceReportXlsx xuất ZIP XLSX hợp lệ, đọc ngược qua ExcelJS giữ số 0 đầu và chặn công thức', async () => {
    const row1 = makeResidentItem({
      fullName: '=SUM(A1)',
      address: '  +1+1',
    });
    const buffer = await buildResidenceReportXlsx([row1], new Date('2026-12-03T10:00:00.000Z'));

    assert.deepEqual([...buffer.subarray(0, 4)], [0x50, 0x4b, 0x03, 0x04]);

    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(buffer as unknown as Parameters<typeof workbook.xlsx.load>[0]);

    const sheet = workbook.getWorksheet('Danh sách tạm trú');
    assert.ok(sheet, 'Expected worksheet "Danh sách tạm trú"');

    const headerRow = sheet.getRow(1);
    const headers = [];
    for (let col = 1; col <= 12; col += 1) {
      headers.push(headerRow.getCell(col).value);
      assert.equal(headerRow.getCell(col).font?.bold, true);
    }
    assert.deepEqual(headers, [...EXPORT_HEADERS]);

    const dataRow = sheet.getRow(2);
    assert.equal(dataRow.getCell(1).value, 1);
    assert.equal(dataRow.getCell(2).value, 'P.101');
    assert.equal(dataRow.getCell(2).numFmt, '@');
    assert.equal(dataRow.getCell(3).value, 'Chủ hợp đồng');
    assert.equal(dataRow.getCell(4).value, "'=SUM(A1)");
    assert.equal(dataRow.getCell(5).value, '15/05/2001');
    assert.equal(dataRow.getCell(5).numFmt, '@');
    assert.equal(dataRow.getCell(6).value, '079201012345');
    assert.equal(typeof dataRow.getCell(6).value, 'string');
    assert.equal(dataRow.getCell(6).numFmt, '@');
    assert.equal(dataRow.getCell(7).value, '10/08/2022');
    assert.equal(dataRow.getCell(7).numFmt, '@');
    assert.equal(dataRow.getCell(9).value, "'  +1+1");
    assert.equal(dataRow.getCell(10).value, '0901234567');
    assert.equal(typeof dataRow.getCell(10).value, 'string');
    assert.equal(dataRow.getCell(10).numFmt, '@');
    assert.equal(dataRow.getCell(11).value, '20/11/2026');
    assert.equal(dataRow.getCell(11).numFmt, '@');
    assert.equal(dataRow.getCell(12).value, 'Đầy đủ');
  });

  test('buildExportFilename chuẩn hóa slug ASCII an toàn (đ/Đ, UTC+7, chống header injection)', () => {
    const now = new Date('2026-12-03T17:30:00.000Z');
    const filename = buildExportFilename('Nhà trọ Đặng Văn Bi "Q.1"\r\nX-Injected: 1', 'CSV', now);
    assert.equal(filename, 'khai-bao-tam-tru-nha-tro-dang-van-bi-q-1-x-injected-1-20261204.csv');
    assert.match(filename, /^khai-bao-tam-tru-[a-z0-9-]+-\d{8}\.(csv|xlsx)$/);

    const xlsxFilename = buildExportFilename('***', 'XLSX', now);
    assert.equal(xlsxFilename, 'khai-bao-tam-tru-property-20261204.xlsx');
  });
});
