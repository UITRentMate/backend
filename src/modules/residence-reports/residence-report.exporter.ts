import ExcelJS from 'exceljs';
import {
  RESIDENCE_REQUIRED_FIELD_LABELS,
  type ResidenceExportFormat,
  type ResidenceReportItemDTO,
  type ResidenceRole,
} from './residence-report.types';

const VN_TIMEZONE_OFFSET_MS = 7 * 60 * 60 * 1000;
const MAX_FILENAME_SLUG_LENGTH = 48;
const FORMULA_PREFIX_REGEX = /^(?:[\t\r]|[\t\r\n ]*[=+\-@])/;

export const EXPORT_HEADERS = [
  'STT',
  'Mã phòng',
  'Vai trò',
  'Họ và tên',
  'Ngày sinh',
  'Số CCCD/CMND',
  'Ngày cấp CCCD',
  'Nơi cấp CCCD',
  'Địa chỉ thường trú',
  'Số điện thoại',
  'Ngày bắt đầu cư trú',
  'Trạng thái hồ sơ',
] as const;

const ROLE_DISPLAY_LABELS: Readonly<Record<ResidenceRole, string>> = {
  CONTRACT_HOLDER: 'Chủ hợp đồng',
  CO_RESIDENT: 'Người ở cùng',
};

interface FormattedExportRow {
  stt: number;
  roomCode: string;
  residentRoleLabel: string;
  fullName: string;
  dateOfBirth: string;
  idCardNumber: string;
  idCardIssuedDate: string;
  idCardIssuedPlace: string;
  address: string;
  phone: string;
  moveInDate: string;
  profileStatus: string;
}

export function sanitizeSpreadsheetCell(value: string): string {
  if (value.length === 0) {
    return value;
  }
  return FORMULA_PREFIX_REGEX.test(value) ? `'${value}` : value;
}

function quoteCsvCell(value: string): string {
  if (/[",\r\n]/.test(value)) {
    return `"${value.replace(/"/g, '""')}"`;
  }
  return value;
}

export function escapeCsvCell(value: string): string {
  return quoteCsvCell(sanitizeSpreadsheetCell(value));
}

export function formatIsoDateToVnDisplay(isoDate: string | null): string {
  if (!isoDate) {
    return '';
  }
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(isoDate);
  if (!match) {
    return isoDate;
  }
  return `${match[3]}/${match[2]}/${match[1]}`;
}

export function buildExportFilename(
  propertyName: string,
  format: ResidenceExportFormat,
  now: Date = new Date(),
): string {
  const ascii = propertyName
    .replace(/[đĐ]/g, 'd')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();

  const slug =
    ascii
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, MAX_FILENAME_SLUG_LENGTH)
      .replace(/-+$/g, '') || 'property';

  const vnNow = new Date(now.getTime() + VN_TIMEZONE_OFFSET_MS);
  const year = vnNow.getUTCFullYear();
  const month = String(vnNow.getUTCMonth() + 1).padStart(2, '0');
  const day = String(vnNow.getUTCDate()).padStart(2, '0');
  const dateStamp = `${year}${month}${day}`;
  const ext = format.toLowerCase();

  return `khai-bao-tam-tru-${slug}-${dateStamp}.${ext}`;
}

function buildProfileStatusText(item: ResidenceReportItemDTO): string {
  if (item.missingFields.length === 0) {
    return 'Đầy đủ';
  }
  const labels = item.missingFields.map((field) => RESIDENCE_REQUIRED_FIELD_LABELS[field]);
  return `Thiếu: ${labels.join(', ')}`;
}

function toFormattedExportRow(item: ResidenceReportItemDTO, index: number): FormattedExportRow {
  return {
    stt: index + 1,
    roomCode: sanitizeSpreadsheetCell(item.roomCode),
    residentRoleLabel: sanitizeSpreadsheetCell(ROLE_DISPLAY_LABELS[item.residentRole]),
    fullName: sanitizeSpreadsheetCell(item.fullName),
    dateOfBirth: sanitizeSpreadsheetCell(formatIsoDateToVnDisplay(item.dateOfBirth)),
    idCardNumber: sanitizeSpreadsheetCell(item.idCardNumber ?? ''),
    idCardIssuedDate: sanitizeSpreadsheetCell(formatIsoDateToVnDisplay(item.idCardIssuedDate)),
    idCardIssuedPlace: sanitizeSpreadsheetCell(item.idCardIssuedPlace ?? ''),
    address: sanitizeSpreadsheetCell(item.address ?? ''),
    phone: sanitizeSpreadsheetCell(item.phone),
    moveInDate: sanitizeSpreadsheetCell(formatIsoDateToVnDisplay(item.moveInDate)),
    profileStatus: sanitizeSpreadsheetCell(buildProfileStatusText(item)),
  };
}

export function buildResidenceReportCsv(rows: readonly ResidenceReportItemDTO[]): Buffer {
  const headerLine = EXPORT_HEADERS.map((header) => quoteCsvCell(header)).join(',');
  const dataLines = rows.map((item, idx) => {
    const row = toFormattedExportRow(item, idx);
    const cells = [
      String(row.stt),
      row.roomCode,
      row.residentRoleLabel,
      row.fullName,
      row.dateOfBirth,
      row.idCardNumber,
      row.idCardIssuedDate,
      row.idCardIssuedPlace,
      row.address,
      row.phone,
      row.moveInDate,
      row.profileStatus,
    ];
    return cells.map((cell) => quoteCsvCell(cell)).join(',');
  });

  const csvBody = `${[headerLine, ...dataLines].join('\r\n')}\r\n`;
  return Buffer.from(`\uFEFF${csvBody}`, 'utf8');
}

const TEXT_COLUMN_KEYS = new Set<keyof FormattedExportRow>([
  'roomCode',
  'dateOfBirth',
  'idCardNumber',
  'idCardIssuedDate',
  'phone',
  'moveInDate',
]);

export async function buildResidenceReportXlsx(
  rows: readonly ResidenceReportItemDTO[],
  now: Date = new Date(),
): Promise<Buffer> {
  const workbook = new ExcelJS.Workbook();
  workbook.creator = 'RentMate';
  workbook.created = now;

  const sheet = workbook.addWorksheet('Danh sách tạm trú', {
    views: [{ state: 'frozen', ySplit: 1 }],
  });

  sheet.columns = [
    { header: EXPORT_HEADERS[0], key: 'stt', width: 6 },
    { header: EXPORT_HEADERS[1], key: 'roomCode', width: 14, style: { numFmt: '@' } },
    { header: EXPORT_HEADERS[2], key: 'residentRoleLabel', width: 18 },
    { header: EXPORT_HEADERS[3], key: 'fullName', width: 26 },
    { header: EXPORT_HEADERS[4], key: 'dateOfBirth', width: 14, style: { numFmt: '@' } },
    { header: EXPORT_HEADERS[5], key: 'idCardNumber', width: 18, style: { numFmt: '@' } },
    { header: EXPORT_HEADERS[6], key: 'idCardIssuedDate', width: 15, style: { numFmt: '@' } },
    { header: EXPORT_HEADERS[7], key: 'idCardIssuedPlace', width: 32 },
    { header: EXPORT_HEADERS[8], key: 'address', width: 40 },
    { header: EXPORT_HEADERS[9], key: 'phone', width: 16, style: { numFmt: '@' } },
    { header: EXPORT_HEADERS[10], key: 'moveInDate', width: 20, style: { numFmt: '@' } },
    { header: EXPORT_HEADERS[11], key: 'profileStatus', width: 38 },
  ];

  const headerRow = sheet.getRow(1);
  headerRow.eachCell((cell) => {
    cell.font = { bold: true };
    cell.fill = {
      type: 'pattern',
      pattern: 'solid',
      fgColor: { argb: 'FFEEF2F7' },
    };
    cell.alignment = { vertical: 'middle', wrapText: true };
  });

  const columnKeys = sheet.columns.map((col) => col.key as keyof FormattedExportRow);

  rows.forEach((item, idx) => {
    const formatted = toFormattedExportRow(item, idx);
    const addedRow = sheet.addRow(formatted);
    columnKeys.forEach((key, colIdx) => {
      if (TEXT_COLUMN_KEYS.has(key)) {
        addedRow.getCell(colIdx + 1).numFmt = '@';
      }
    });
  });

  const raw = await workbook.xlsx.writeBuffer();
  return Buffer.isBuffer(raw) ? raw : Buffer.from(raw);
}
