import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, test } from 'node:test';
import { app } from '../../src/app';
import { prisma } from '../../src/infrastructure/database/prisma';
import { signAccessToken } from '../../src/modules/auth/auth.security';
import {
  buildResidenceReportCsv,
  buildResidenceReportXlsx,
} from '../../src/modules/residence-reports/residence-report.exporter';
import { ResidenceReportService } from '../../src/modules/residence-reports/residence-report.service';
import type {
  RemindResidenceInfoResponseDTO,
  ResidenceReportItemDTO,
  ResidenceReportResponseDTO,
} from '../../src/modules/residence-reports/residence-report.types';

process.env.JWT_SECRET = 'test-secret-must-have-at-least-thirty-two-bytes';

const PROPERTY_ID = '11111111-2222-4333-8444-555555555555';
const ROOM_ID = '22222222-3333-4444-8555-666666666666';
const RESIDENT_ID = '33333333-4444-4555-8666-777777777777';

const landlordUser = {
  id: '44444444-5555-4666-8777-888888888888',
  fullName: 'Landlord Active',
  role: 'LANDLORD',
  accountStatus: 'ACTIVE',
};

const tenantUser = {
  id: '55555555-6666-4777-8888-999999999999',
  fullName: 'Tenant Active',
  role: 'TENANT',
  accountStatus: 'ACTIVE',
};

const adminUser = {
  id: '66666666-7777-4888-8999-aaaaaaaaaaaa',
  fullName: 'Admin Active',
  role: 'ADMIN',
  accountStatus: 'ACTIVE',
};

const lockedLandlordUser = {
  id: '77777777-8888-4999-8aaa-bbbbbbbbbbbb',
  fullName: 'Landlord Locked',
  role: 'LANDLORD',
  accountStatus: 'LOCKED',
};

const undoList: Array<() => void> = [];
afterEach(() => {
  while (undoList.length > 0) {
    undoList.pop()!();
  }
});

function stub(target: Record<string, any>, key: string, impl: (...args: any[]) => any) {
  const original = target[key];
  target[key] = impl;
  undoList.push(() => {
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

function authHeaders(userId: string): HeadersInit {
  return {
    Authorization: `Bearer ${signAccessToken(userId)}`,
    'Content-Type': 'application/json',
  };
}

function stubAuthUsers() {
  const usersById = new Map([
    [landlordUser.id, landlordUser],
    [tenantUser.id, tenantUser],
    [adminUser.id, adminUser],
    [lockedLandlordUser.id, lockedLandlordUser],
  ]);

  stub(prisma.user as unknown as Record<string, any>, 'findUnique', async ({ where }: any) => {
    return usersById.get(where?.id) ?? null;
  });
}

const sampleResidentItem: ResidenceReportItemDTO = {
  userId: RESIDENT_ID,
  contractId: '88888888-9999-4aaa-8bbb-cccccccccccc',
  contractStatus: 'ACTIVE',
  roomId: ROOM_ID,
  roomCode: 'P.101',
  residentRole: 'CONTRACT_HOLDER',
  fullName: 'Nguyễn Văn An',
  phone: '0901234567',
  dateOfBirth: '2001-05-15',
  idCardNumber: null,
  idCardIssuedDate: null,
  idCardIssuedPlace: null,
  address: '123 Lê Lợi, Q.1, TP.HCM',
  moveInDate: '2026-11-20',
  missingFields: ['idCardNumber', 'idCardIssuedDate', 'idCardIssuedPlace'],
  isComplete: false,
};

describe('Residence Report HTTP API Tests', () => {
  test('Thiếu token trả 401 UNAUTHORIZED trên cả 3 endpoints', async () => {
    await withServer(async (baseUrl) => {
      const endpoints: Array<{ method: string; path: string }> = [
        { method: 'GET', path: `/api/v1/properties/${PROPERTY_ID}/residence-report` },
        { method: 'POST', path: `/api/v1/properties/${PROPERTY_ID}/residence-report/export` },
        { method: 'POST', path: `/api/v1/properties/${PROPERTY_ID}/residence-report/remind` },
      ];

      for (const ep of endpoints) {
        const res = await fetch(`${baseUrl}${ep.path}`, { method: ep.method });
        assert.equal(res.status, 401);
        const body = (await res.json()) as { code: string };
        assert.equal(body.code, 'UNAUTHORIZED');
      }
    });
  });

  test('Tài khoản LOCKED trả 403 ACCOUNT_LOCKED; TENANT và ADMIN trả 403 FORBIDDEN', async () => {
    stubAuthUsers();

    await withServer(async (baseUrl) => {
      const endpoints: Array<{ method: string; path: string }> = [
        { method: 'GET', path: `/api/v1/properties/${PROPERTY_ID}/residence-report` },
        { method: 'POST', path: `/api/v1/properties/${PROPERTY_ID}/residence-report/export` },
        { method: 'POST', path: `/api/v1/properties/${PROPERTY_ID}/residence-report/remind` },
      ];

      for (const ep of endpoints) {
        const lockedRes = await fetch(`${baseUrl}${ep.path}`, {
          method: ep.method,
          headers: authHeaders(lockedLandlordUser.id),
        });
        assert.equal(lockedRes.status, 403);
        assert.equal(((await lockedRes.json()) as { code: string }).code, 'ACCOUNT_LOCKED');

        for (const nonLandlord of [tenantUser, adminUser]) {
          const forbiddenRes = await fetch(`${baseUrl}${ep.path}`, {
            method: ep.method,
            headers: authHeaders(nonLandlord.id),
          });
          assert.equal(forbiddenRes.status, 403);
          assert.equal(((await forbiddenRes.json()) as { code: string }).code, 'FORBIDDEN');
        }
      }
    });
  });

  test('propertyId sai UUID trả 400 VALIDATION_ERROR', async () => {
    stubAuthUsers();

    await withServer(async (baseUrl) => {
      const res = await fetch(`${baseUrl}/api/v1/properties/not-a-uuid/residence-report`, {
        method: 'GET',
        headers: authHeaders(landlordUser.id),
      });
      assert.equal(res.status, 400);
      const body = (await res.json()) as { code: string };
      assert.equal(body.code, 'VALIDATION_ERROR');
    });
  });

  test('GET /residence-report trả 200 OK, Cache-Control: no-store và payload khớp OpenAPI', async () => {
    stubAuthUsers();

    const mockResponse: ResidenceReportResponseDTO = {
      property: { id: PROPERTY_ID, name: 'Nhà trọ Hoa Mai', address: '123 Đường D1' },
      generatedAt: '2026-12-03T09:16:00.000Z',
      filters: {
        roomIds: null,
        residentUserIds: null,
        newResidentsWithinDays: 30,
        onlyMissingData: false,
      },
      summary: {
        totalRecords: 1,
        totalResidents: 1,
        completeCount: 0,
        missingCount: 1,
        missingFieldBreakdown: {
          idCardNumber: 1,
          idCardIssuedDate: 1,
          idCardIssuedPlace: 1,
          dateOfBirth: 0,
          address: 0,
        },
      },
      residents: [sampleResidentItem],
      missingRequiredData: {
        missingCount: 1,
        incompleteResidents: [
          {
            userId: RESIDENT_ID,
            roomId: ROOM_ID,
            roomCode: 'P.101',
            roomCodes: ['P.101'],
            residentRole: 'CONTRACT_HOLDER',
            fullName: 'Nguyễn Văn An',
            phone: '0901234567',
            missingFields: ['idCardNumber', 'idCardIssuedDate', 'idCardIssuedPlace'],
          },
        ],
      },
    };

    stub(
      ResidenceReportService as unknown as Record<string, any>,
      'getResidenceReport',
      async () => mockResponse,
    );

    await withServer(async (baseUrl) => {
      const res = await fetch(
        `${baseUrl}/api/v1/properties/${PROPERTY_ID}/residence-report?newResidentsWithinDays=30`,
        {
          method: 'GET',
          headers: authHeaders(landlordUser.id),
        },
      );

      assert.equal(res.status, 200);
      assert.equal(res.headers.get('cache-control'), 'no-store');
      const body = (await res.json()) as ResidenceReportResponseDTO;
      assert.equal(body.summary.totalRecords, 1);
      assert.deepEqual(body.missingRequiredData.incompleteResidents[0].roomCodes, ['P.101']);
    });
  });

  test('POST /residence-report/export trả binary CSV & XLSX kèm đầy đủ security & metadata headers', async () => {
    stubAuthUsers();

    stub(
      ResidenceReportService as unknown as Record<string, any>,
      'exportResidenceReport',
      async (_propertyId: string, input: { format: 'CSV' | 'XLSX' }) => {
        if (input.format === 'XLSX') {
          const buffer = await buildResidenceReportXlsx([sampleResidentItem]);
          return {
            filename: 'khai-bao-tam-tru-nha-tro-hoa-mai-20261203.xlsx',
            contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
            buffer,
            rowCount: 1,
            missingCount: 1,
          };
        }
        const buffer = buildResidenceReportCsv([sampleResidentItem]);
        return {
          filename: 'khai-bao-tam-tru-nha-tro-hoa-mai-20261203.csv',
          contentType: 'text/csv; charset=utf-8',
          buffer,
          rowCount: 1,
          missingCount: 1,
        };
      },
    );

    await withServer(async (baseUrl) => {
      const csvRes = await fetch(
        `${baseUrl}/api/v1/properties/${PROPERTY_ID}/residence-report/export`,
        {
          method: 'POST',
          headers: authHeaders(landlordUser.id),
          body: JSON.stringify({ format: 'CSV' }),
        },
      );

      assert.equal(csvRes.status, 200);
      assert.equal(csvRes.headers.get('content-type'), 'text/csv; charset=utf-8');
      assert.equal(
        csvRes.headers.get('content-disposition'),
        'attachment; filename="khai-bao-tam-tru-nha-tro-hoa-mai-20261203.csv"',
      );
      assert.equal(csvRes.headers.get('cache-control'), 'no-store');
      assert.equal(csvRes.headers.get('x-content-type-options'), 'nosniff');
      assert.equal(csvRes.headers.get('x-export-row-count'), '1');
      assert.equal(csvRes.headers.get('x-export-missing-count'), '1');
      assert.equal(
        csvRes.headers.get('access-control-expose-headers'),
        'Content-Disposition, X-Export-Row-Count, X-Export-Missing-Count, Retry-After',
      );
      const csvBuf = Buffer.from(await csvRes.arrayBuffer());
      assert.equal(Number(csvRes.headers.get('content-length')), csvBuf.length);
      assert.deepEqual([...csvBuf.subarray(0, 3)], [0xef, 0xbb, 0xbf]);

      const xlsxRes = await fetch(
        `${baseUrl}/api/v1/properties/${PROPERTY_ID}/residence-report/export`,
        {
          method: 'POST',
          headers: authHeaders(landlordUser.id),
          body: JSON.stringify({ format: 'XLSX' }),
        },
      );

      assert.equal(xlsxRes.status, 200);
      assert.equal(
        xlsxRes.headers.get('content-type'),
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      );
      const xlsxBuf = Buffer.from(await xlsxRes.arrayBuffer());
      assert.equal(Number(xlsxRes.headers.get('content-length')), xlsxBuf.length);
      assert.deepEqual([...xlsxBuf.subarray(0, 4)], [0x50, 0x4b, 0x03, 0x04]);
    });
  });

  test('POST /residence-report/remind trả 200 OK và từ chối residentUserIds rỗng với 400 VALIDATION_ERROR', async () => {
    stubAuthUsers();

    const mockRemind: RemindResidenceInfoResponseDTO = {
      propertyId: PROPERTY_ID,
      sentCount: 1,
      skippedCompleteCount: 0,
      notifiedResidents: [
        {
          userId: RESIDENT_ID,
          fullName: 'Nguyễn Văn An',
          roomCode: 'P.101',
          roomCodes: ['P.101'],
          missingFields: ['idCardNumber', 'idCardIssuedDate', 'idCardIssuedPlace'],
        },
      ],
      skippedCompleteUserIds: [],
    };

    stub(
      ResidenceReportService as unknown as Record<string, any>,
      'remindMissingResidenceInfo',
      async () => mockRemind,
    );

    await withServer(async (baseUrl) => {
      const okRes = await fetch(
        `${baseUrl}/api/v1/properties/${PROPERTY_ID}/residence-report/remind`,
        {
          method: 'POST',
          headers: authHeaders(landlordUser.id),
          body: JSON.stringify({}),
        },
      );
      assert.equal(okRes.status, 200);
      const okBody = (await okRes.json()) as RemindResidenceInfoResponseDTO;
      assert.equal(okBody.sentCount, 1);
      assert.deepEqual(okBody.notifiedResidents[0].roomCodes, ['P.101']);

      const badRes = await fetch(
        `${baseUrl}/api/v1/properties/${PROPERTY_ID}/residence-report/remind`,
        {
          method: 'POST',
          headers: authHeaders(landlordUser.id),
          body: JSON.stringify({ residentUserIds: [] }),
        },
      );
      assert.equal(badRes.status, 400);
      const badBody = (await badRes.json()) as { code: string };
      assert.equal(badBody.code, 'VALIDATION_ERROR');
    });
  });

  test('POST /export từ chối roomIds/residentUserIds mảng rỗng với 400 VALIDATION_ERROR', async () => {
    stubAuthUsers();

    await withServer(async (baseUrl) => {
      for (const payload of [{ roomIds: [] }, { residentUserIds: [] }]) {
        const res = await fetch(
          `${baseUrl}/api/v1/properties/${PROPERTY_ID}/residence-report/export`,
          {
            method: 'POST',
            headers: authHeaders(landlordUser.id),
            body: JSON.stringify(payload),
          },
        );
        assert.equal(res.status, 400);
        const body = (await res.json()) as { code: string };
        assert.equal(body.code, 'VALIDATION_ERROR');
      }
    });
  });

  test('POST /export và POST /remind từ chối malformed JSON với 400 VALIDATION_ERROR', async () => {
    stubAuthUsers();

    await withServer(async (baseUrl) => {
      for (const suffix of ['/export', '/remind']) {
        const res = await fetch(
          `${baseUrl}/api/v1/properties/${PROPERTY_ID}/residence-report${suffix}`,
          {
            method: 'POST',
            headers: authHeaders(landlordUser.id),
            body: '{"brokenJson": ',
          },
        );
        assert.equal(res.status, 400);
        const body = (await res.json()) as { code: string };
        assert.equal(body.code, 'VALIDATION_ERROR');
      }
    });
  });

  test('POST /export không body mặc định xuất CSV 200 và hỗ trợ 0 dòng với X-Export-Row-Count: 0', async () => {
    stubAuthUsers();

    stub(
      ResidenceReportService as unknown as Record<string, any>,
      'exportResidenceReport',
      async (_propertyId: string, input: { format: 'CSV' | 'XLSX'; roomIds?: string[] }) => {
        assert.equal(input.format, 'CSV');
        const rows = input.roomIds ? [] : [sampleResidentItem];
        const buffer = buildResidenceReportCsv(rows);
        return {
          filename: 'khai-bao-tam-tru-nha-tro-hoa-mai-20261203.csv',
          contentType: 'text/csv; charset=utf-8',
          buffer,
          rowCount: rows.length,
          missingCount: rows.length > 0 ? 1 : 0,
        };
      },
    );

    await withServer(async (baseUrl) => {
      const noBodyRes = await fetch(
        `${baseUrl}/api/v1/properties/${PROPERTY_ID}/residence-report/export`,
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${signAccessToken(landlordUser.id)}`,
          },
        },
      );
      assert.equal(noBodyRes.status, 200);
      assert.equal(noBodyRes.headers.get('content-type'), 'text/csv; charset=utf-8');
      assert.equal(noBodyRes.headers.get('x-export-row-count'), '1');

      const emptyRowsRes = await fetch(
        `${baseUrl}/api/v1/properties/${PROPERTY_ID}/residence-report/export`,
        {
          method: 'POST',
          headers: authHeaders(landlordUser.id),
          body: JSON.stringify({ roomIds: [ROOM_ID] }),
        },
      );
      assert.equal(emptyRowsRes.status, 200);
      assert.equal(emptyRowsRes.headers.get('content-type'), 'text/csv; charset=utf-8');
      assert.equal(emptyRowsRes.headers.get('x-export-row-count'), '0');
      assert.equal(emptyRowsRes.headers.get('x-export-missing-count'), '0');
    });
  });

  test('POST /export và POST /remind chặn body có payload nhưng thiếu hoặc sai Content-Type với 415 UNSUPPORTED_MEDIA_TYPE', async () => {
    stubAuthUsers();

    let exportCalls = 0;
    let remindCalls = 0;
    stub(
      ResidenceReportService as unknown as Record<string, any>,
      'exportResidenceReport',
      async () => {
        exportCalls += 1;
        return {
          filename: 'unexpected.csv',
          contentType: 'text/csv; charset=utf-8',
          buffer: buildResidenceReportCsv([]),
          rowCount: 0,
          missingCount: 0,
        };
      },
    );
    stub(
      ResidenceReportService as unknown as Record<string, any>,
      'remindMissingResidenceInfo',
      async () => {
        remindCalls += 1;
        return {
          propertyId: PROPERTY_ID,
          sentCount: 0,
          skippedCompleteCount: 0,
          notifiedResidents: [],
          skippedCompleteUserIds: [],
        };
      },
    );

    const sendRawRequest = (
      baseUrl: string,
      path: string,
      options: {
        headers: Record<string, string>;
        chunks: string[];
      },
    ): Promise<{ status: number; body: { code: string } }> =>
      new Promise((resolve, reject) => {
        const url = new URL(`${baseUrl}${path}`);
        const req = http.request(
          {
            hostname: url.hostname,
            port: url.port,
            path: url.pathname,
            method: 'POST',
            headers: options.headers,
          },
          (res) => {
            const chunks: Buffer[] = [];
            res.on('data', (chunk) => chunks.push(Buffer.from(chunk)));
            res.on('end', () => {
              resolve({
                status: res.statusCode ?? 0,
                body: JSON.parse(Buffer.concat(chunks).toString('utf8')) as { code: string },
              });
            });
          },
        );
        req.on('error', reject);
        for (const chunk of options.chunks) {
          req.write(chunk);
        }
        req.end();
      });

    await withServer(async (baseUrl) => {
      const token = signAccessToken(landlordUser.id);
      const endpoints = [
        {
          path: `/api/v1/properties/${PROPERTY_ID}/residence-report/export`,
          payload: JSON.stringify({ format: 'XLSX' }),
        },
        {
          path: `/api/v1/properties/${PROPERTY_ID}/residence-report/remind`,
          payload: JSON.stringify({ residentUserIds: [RESIDENT_ID] }),
        },
      ];

      for (const ep of endpoints) {
        // 1. Content-Type: text/plain với body (Content-Length > 0)
        const textPlainRes = await fetch(`${baseUrl}${ep.path}`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': 'text/plain',
          },
          body: ep.payload,
        });
        assert.equal(textPlainRes.status, 415);
        assert.equal(((await textPlainRes.json()) as { code: string }).code, 'UNSUPPORTED_MEDIA_TYPE');

        // 2. Thiếu hoàn toàn Content-Type header nhưng có Content-Length > 0
        const missingHeaderRes = await sendRawRequest(baseUrl, ep.path, {
          headers: {
            Authorization: `Bearer ${token}`,
            'Content-Length': String(Buffer.byteLength(ep.payload)),
          },
          chunks: [ep.payload],
        });
        assert.equal(missingHeaderRes.status, 415);
        assert.equal(missingHeaderRes.body.code, 'UNSUPPORTED_MEDIA_TYPE');

        // 3. Transfer-Encoding: chunked nhưng thiếu Content-Type
        const chunkedRes = await sendRawRequest(baseUrl, ep.path, {
          headers: {
            Authorization: `Bearer ${token}`,
            'Transfer-Encoding': 'chunked',
          },
          chunks: [ep.payload],
        });
        assert.equal(chunkedRes.status, 415);
        assert.equal(chunkedRes.body.code, 'UNSUPPORTED_MEDIA_TYPE');
      }

      assert.equal(exportCalls, 0);
      assert.equal(remindCalls, 0);

      // 4. Request thực sự không có body (Content-Length: 0, không Content-Type) vẫn hoạt động bình thường
      const emptyRemindRes = await fetch(
        `${baseUrl}/api/v1/properties/${PROPERTY_ID}/residence-report/remind`,
        {
          method: 'POST',
          headers: { Authorization: `Bearer ${token}` },
        },
      );
      assert.equal(emptyRemindRes.status, 200);
      assert.equal(remindCalls, 1);
    });
  });

  test('GET /residence-report từ chối query rỗng (?newResidentsWithinDays=, ?onlyMissingData=, ?roomIds=)', async () => {
    stubAuthUsers();

    await withServer(async (baseUrl) => {
      for (const query of [
        '?newResidentsWithinDays=',
        '?onlyMissingData=',
        '?roomIds=',
        '?residentUserIds=',
      ]) {
        const res = await fetch(
          `${baseUrl}/api/v1/properties/${PROPERTY_ID}/residence-report${query}`,
          {
            method: 'GET',
            headers: authHeaders(landlordUser.id),
          },
        );
        assert.equal(res.status, 400, `Expected 400 for query ${query}`);
        const body = (await res.json()) as { code: string };
        assert.equal(body.code, 'VALIDATION_ERROR');
      }
    });
  });
});
