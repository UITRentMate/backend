import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, describe, test } from 'node:test';
import express from 'express';
import { app } from '../../src/app';
import { errorHandler } from '../../src/common/middleware/error-handler';
import { getAllowedCorsOrigins, getTrustProxySetting } from '../../src/config/env';
import { CONTRACT_STATUS } from '../../src/common/constants/phase3-status';
import { prisma } from '../../src/infrastructure/database/prisma';
import { signAccessToken } from '../../src/modules/auth/auth.security';
import { ResidenceReportRepository } from '../../src/modules/residence-reports/residence-report.repository';
import { ResidenceReportService } from '../../src/modules/residence-reports/residence-report.service';

const previousJwtSecret = process.env.JWT_SECRET;

before(() => {
  process.env.JWT_SECRET = 'test-secret-must-have-at-least-thirty-two-bytes';
});

after(() => {
  if (previousJwtSecret === undefined) {
    delete process.env.JWT_SECRET;
  } else {
    process.env.JWT_SECRET = previousJwtSecret;
  }
});

async function withServer<T>(
  expressApp: express.Express,
  fn: (baseUrl: string) => Promise<T>,
): Promise<T> {
  const server = http.createServer(expressApp);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  try {
    return await fn(`http://127.0.0.1:${port}`);
  } finally {
    await new Promise<void>((resolve, reject) =>
      server.close((err) => (err ? reject(err) : resolve())),
    );
  }
}

describe('BE-175 Task 1: env helpers', () => {
  test('getTrustProxySetting parses undefined, empty, boolean, integer, and string values', () => {
    assert.equal(getTrustProxySetting({}), false);
    assert.equal(getTrustProxySetting({ TRUST_PROXY: '' }), false);
    assert.equal(getTrustProxySetting({ TRUST_PROXY: '   ' }), false);
    assert.equal(getTrustProxySetting({ TRUST_PROXY: 'false' }), false);
    assert.equal(getTrustProxySetting({ TRUST_PROXY: 'FALSE' }), false);
    assert.equal(getTrustProxySetting({ TRUST_PROXY: 'true' }), true);
    assert.equal(getTrustProxySetting({ TRUST_PROXY: 'True' }), true);
    assert.equal(getTrustProxySetting({ TRUST_PROXY: '1' }), 1);
    assert.equal(getTrustProxySetting({ TRUST_PROXY: '0' }), 0);
    assert.equal(getTrustProxySetting({ TRUST_PROXY: 'loopback' }), 'loopback');
    assert.equal(getTrustProxySetting({ TRUST_PROXY: '  loopback  ' }), 'loopback');
  });

  test('getAllowedCorsOrigins parses comma-separated origins, trims whitespace, and ignores empty entries', () => {
    assert.deepEqual(getAllowedCorsOrigins({}), new Set());
    assert.deepEqual(getAllowedCorsOrigins({ CORS_ORIGINS: '' }), new Set());
    assert.deepEqual(
      getAllowedCorsOrigins({
        CORS_ORIGINS: ' https://app.example.com , , http://localhost:5173,   ',
      }),
      new Set(['https://app.example.com', 'http://localhost:5173']),
    );
  });
});

describe('BE-175 Task 1: HTTP security headers, Cache-Control, and JSON 404', () => {
  test('GET /health includes helmet headers and omits x-powered-by', async () => {
    await withServer(app, async (baseUrl) => {
      const res = await fetch(`${baseUrl}/health`);
      assert.equal(res.status, 200);
      assert.equal(res.headers.get('x-powered-by'), null);
      assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
      assert.equal(res.headers.get('x-frame-options'), 'DENY');
      assert.equal(res.headers.get('referrer-policy'), 'no-referrer');
      assert.equal(res.headers.get('cross-origin-resource-policy'), 'cross-origin');
      assert.ok(res.headers.get('content-security-policy')?.includes("default-src 'none'"));
      assert.ok(res.headers.get('content-security-policy')?.includes("frame-ancestors 'none'"));
      if (process.env.NODE_ENV !== 'production') {
        assert.equal(res.headers.get('strict-transport-security'), null);
      }
    });
  });

  test('unknown /api/v1/does-not-exist sets no-store headers and returns JSON 404 with traceId', async () => {
    await withServer(app, async (baseUrl) => {
      const res = await fetch(`${baseUrl}/api/v1/does-not-exist`);
      assert.equal(res.status, 404);
      assert.equal(res.headers.get('cache-control'), 'no-store');
      assert.equal(res.headers.get('pragma'), 'no-cache');
      const body = (await res.json()) as {
        success: boolean;
        code: string;
        message: string;
        traceId: string;
      };
      assert.equal(body.success, false);
      assert.equal(body.code, 'NOT_FOUND');
      assert.equal(typeof body.message, 'string');
      assert.ok(body.traceId.length > 0);
    });
  });
});

describe('BE-175 Task 1: errorHandler structured 5xx logging', () => {
  test('logs JSON with traceId and sanitized path without query string or request body', async () => {
    const testApp = express();
    testApp.use(express.json());
    testApp.post('/boom', (_req, _res, next) => {
      next(new Error('Unexpected boom'));
    });
    testApp.use(errorHandler);

    const logged: unknown[] = [];
    const originalConsoleError = console.error;
    console.error = (...args: unknown[]) => {
      logged.push(args[0]);
    };

    try {
      await withServer(testApp, async (baseUrl) => {
        const res = await fetch(`${baseUrl}/boom?secret=abc`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ password: 'secret' }),
        });
        assert.equal(res.status, 500);
        const body = (await res.json()) as {
          success: boolean;
          code: string;
          traceId: string;
        };
        assert.equal(body.success, false);
        assert.equal(body.code, 'INTERNAL_ERROR');
        assert.ok(body.traceId.length > 0);

        assert.equal(logged.length, 1);
        const rawLog = String(logged[0]);
        assert.ok(!rawLog.includes('secret=abc'));
        assert.ok(!rawLog.includes('password'));
        assert.ok(!rawLog.includes('"secret"'));

        const parsed = JSON.parse(rawLog) as Record<string, unknown>;
        assert.equal(parsed.level, 'error');
        assert.equal(parsed.traceId, body.traceId);
        assert.equal(parsed.method, 'POST');
        assert.equal(parsed.path, '/boom');
        assert.equal(parsed.errorName, 'Error');
        assert.equal(parsed.errorMessage, 'Unexpected boom');
      });
    } finally {
      console.error = originalConsoleError;
    }
  });
});

describe('BE-175 Task 1: CT01 export headers and reminder copy', () => {
  test('CT01 export preserves Retry-After in Access-Control-Expose-Headers', async () => {
    const propertyId = '11111111-2222-4333-8444-555555555555';
    const landlordId = '44444444-5555-4666-8777-888888888888';
    const originalFindUnique = prisma.user.findUnique;
    const originalExport = ResidenceReportService.exportResidenceReport;

    (prisma.user as unknown as { findUnique: typeof prisma.user.findUnique }).findUnique = (async () => ({
      id: landlordId,
      fullName: 'Landlord Active',
      role: 'LANDLORD',
      accountStatus: 'ACTIVE',
    })) as unknown as typeof prisma.user.findUnique;

    ResidenceReportService.exportResidenceReport = async () => ({
      buffer: Buffer.from('a,b\n1,2\n', 'utf8'),
      contentType: 'text/csv; charset=utf-8',
      filename: 'test.csv',
      rowCount: 1,
      missingCount: 0,
    });

    try {
      await withServer(app, async (baseUrl) => {
        const token = signAccessToken(landlordId, 'LANDLORD');
        const res = await fetch(`${baseUrl}/api/v1/properties/${propertyId}/residence-report/export`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({ format: 'CSV' }),
        });
        assert.equal(res.status, 200);
        assert.equal(
          res.headers.get('access-control-expose-headers'),
          'Content-Disposition, X-Export-Row-Count, X-Export-Missing-Count, Retry-After',
        );
      });
    } finally {
      (prisma.user as unknown as { findUnique: typeof prisma.user.findUnique }).findUnique =
        originalFindUnique;
      ResidenceReportService.exportResidenceReport = originalExport;
    }
  });

  test('reminder notification copy references /profile and does not contain PUT /api/v1/users/me', async () => {
    const propertyId = '11111111-2222-4333-8444-555555555555';
    const landlordId = '44444444-5555-4666-8777-888888888888';
    const residentUserId = '55555555-6666-4777-8888-999999999999';

    const origFindOwned = ResidenceReportRepository.findOwnedProperty;
    const origFindContracts = ResidenceReportRepository.findActiveContractsWithResidents;
    const origWithTx = ResidenceReportRepository.withTransaction;
    const origCreateNotifs = ResidenceReportRepository.createReminderNotificationsInTx;
    const origRecordAudit = ResidenceReportRepository.recordReminderAuditInTx;

    const captured: Array<{ payload: { content: string; actionUrl: string } }> = [];
    const fakeTx = { __txMarker: true } as unknown as Parameters<
      Parameters<typeof ResidenceReportRepository.withTransaction>[0]
    >[0];

    ResidenceReportRepository.findOwnedProperty = async () => ({
      id: propertyId,
      name: 'Nhà trọ Hoa Mai',
      ownerId: landlordId,
    });
    ResidenceReportRepository.findActiveContractsWithResidents = async () =>
      [
        {
          id: 'c1',
          status: CONTRACT_STATUS.ACTIVE,
          startDate: new Date('2026-01-01T00:00:00.000Z'),
          activatedAt: new Date('2026-01-01T02:00:00.000Z'),
          room: { id: 'r1', roomCode: 'P.101' },
          tenant: {
            id: residentUserId,
            fullName: 'Nguyễn Văn A',
            phoneNumber: '0901234567',
            idCardNumber: null,
            idCardIssuedDate: null,
            idCardIssuedPlace: null,
            dateOfBirth: null,
            address: null,
          },
          contractResidents: [],
        },
      ] as unknown as Awaited<
        ReturnType<typeof ResidenceReportRepository.findActiveContractsWithResidents>
      >;
    ResidenceReportRepository.withTransaction = async (fn) => fn(fakeTx);
    ResidenceReportRepository.createReminderNotificationsInTx = async (_tx, notifications) => {
      captured.push(
        ...(notifications as unknown as Array<{ payload: { content: string; actionUrl: string } }>),
      );
      return notifications.length;
    };
    ResidenceReportRepository.recordReminderAuditInTx = async () => undefined;

    try {
      await ResidenceReportService.remindMissingResidenceInfo(
        propertyId,
        {},
        { id: landlordId, role: 'LANDLORD' },
      );
      assert.equal(captured.length, 1);
      assert.ok(captured[0].payload.content.includes('/profile'));
      assert.ok(!captured[0].payload.content.includes('PUT /api/v1/users/me'));
    } finally {
      ResidenceReportRepository.findOwnedProperty = origFindOwned;
      ResidenceReportRepository.findActiveContractsWithResidents = origFindContracts;
      ResidenceReportRepository.withTransaction = origWithTx;
      ResidenceReportRepository.createReminderNotificationsInTx = origCreateNotifs;
      ResidenceReportRepository.recordReminderAuditInTx = origRecordAudit;
    }
  });
});
