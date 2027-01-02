import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import {
  maskPersonName,
  sanitizePiiDeep,
  sanitizePiiText,
} from '../../src/modules/ai/ai.shared';
import {
  mapAuditLogRecord,
  mapContractRecord,
  mapLandlordAppRecord,
} from '../../src/modules/ai/assistant.repository.mappers';
import { AssistantService } from '../../src/modules/ai/assistant.service';
import { AI_DEGRADED_STATUS } from '../../src/common/constants/ai.constants';
import { computeInvoiceLateState } from '../../src/common/utils/billing.util';
import {
  AiServiceUnavailableError,
  type AiClient,
} from '../../src/infrastructure/ai/gemini.client';
import { MatchExplanationService } from '../../src/modules/ai/match-explanation.service';
import type { MatchExplanationRepository } from '../../src/modules/ai/match-explanation.repository';
import type { MatchExplanationProfileRecord } from '../../src/modules/ai/match-explanation.types';
import { RoomSearchService } from '../../src/modules/ai/room-search.service';
import type { RoomSearchRepository } from '../../src/modules/ai/room-search.repository';
import {
  AssistantToolCollector,
  createTenantToolExecutor,
} from '../../src/modules/ai/assistant.tools';
import { createAssistantHistoryRepository } from '../../src/modules/ai/assistant-history.repository';
import { ApiError } from '../../src/common/errors/api-error';
import type { CurrentUser } from '../../src/common/middleware/require-role';

describe('BE-180 Task 1 — AI PII Hardening', () => {
  describe('sanitizePiiText', () => {
    test('redacts contiguous, space-separated, dash-separated, 4-4-4, and mixed 12-digit CCCD numbers', () => {
      const cases = [
        '079099123456',
        '079 099 123 456',
        '079-099-123-456',
        '079 099 123456',
        '0790 9912 3456',
        '0790-9912-3456',
      ];
      for (const cccd of cases) {
        const result = sanitizePiiText(`Số CCCD là ${cccd}.`);
        assert.equal(result.includes(cccd), false, `Expected CCCD "${cccd}" to be redacted`);
        assert.equal(result, 'Số CCCD là [ID_REDACTED].');
      }
    });

    test('redacts contextual 9-digit CMND numbers while preserving prefix label', () => {
      const cases: Array<[string, string]> = [
        ['CMND: 025123456', 'CMND: [ID_REDACTED]'],
        ['cmnd số 025 123 456', 'cmnd số [ID_REDACTED]'],
        ['cccd # 025-123-456', 'cccd # [ID_REDACTED]'],
        ['căn cước: 025123456', 'căn cước: [ID_REDACTED]'],
        ['can cuoc so 025 123 456', 'can cuoc so [ID_REDACTED]'],
        ['chứng minh: 025123456', 'chứng minh: [ID_REDACTED]'],
        ['chung minh - 025123456', 'chung minh - [ID_REDACTED]'],
        ['số định danh: 025123456', 'số định danh: [ID_REDACTED]'],
        ['so dinh danh 025123456', 'so dinh danh [ID_REDACTED]'],
        ['id card: 025123456', 'id card: [ID_REDACTED]'],
        ['identity #025 123 456', 'identity #[ID_REDACTED]'],
      ];
      for (const [input, expected] of cases) {
        assert.equal(sanitizePiiText(input), expected, `Failed for input: ${input}`);
      }
    });

    test('does not match CMND keywords embedded mid-word', () => {
      const cases = [
        'myidentity: 025123456',
        'abcCMND: 025123456',
        '1cccd: 025123456',
        'ácăn cước: 025123456',
      ];
      for (const input of cases) {
        assert.equal(sanitizePiiText(input), input, `Expected mid-word keyword not to redact: ${input}`);
      }
    });

    test('does not merge CCCD or CMND digits across newlines while preserving single-line 4-4-4 matching', () => {
      const multilineCases = [
        '0790\n9912\n3456',
        '079 099\n123 456',
        'CMND: 025\n123\n456',
        'CMND:\n025123456',
      ];
      for (const input of multilineCases) {
        assert.equal(sanitizePiiText(input), input, `Expected multiline digits not to redact: ${input}`);
      }
      assert.equal(sanitizePiiText('Số 0790 9912 3456.'), 'Số [ID_REDACTED].');
      assert.equal(sanitizePiiText('Số 0790-9912-3456.'), 'Số [ID_REDACTED].');
    });

    test('leaves bare 9-digit numbers untouched and does not chop 13-digit numbers', () => {
      assert.equal(sanitizePiiText('Mã hồ sơ 123456789 nhé'), 'Mã hồ sơ 123456789 nhé');
      assert.equal(sanitizePiiText('Giá trị 1234567890123 đồng'), 'Giá trị 1234567890123 đồng');
    });

    test('preserves UUIDs and redacts VN phone and email', () => {
      const uuid = '550e8400-e29b-41d4-a716-446655440000';
      const input = `ID ${uuid}, email test@example.com, SĐT 0912345678, CCCD 079 099 123456`;
      const result = sanitizePiiText(input);
      assert.ok(result.includes(uuid));
      assert.ok(result.includes('[EMAIL_REDACTED]'));
      assert.ok(result.includes('[PHONE_REDACTED]'));
      assert.ok(result.includes('[ID_REDACTED]'));
      assert.equal(result.includes('test@example.com'), false);
      assert.equal(result.includes('0912345678'), false);
      assert.equal(result.includes('079 099 123456'), false);
    });
  });

  describe('sanitizePiiDeep', () => {
    test('strips all 9 new sensitive keys while preserving Property.address', () => {
      const input = {
        address: '123 Võ Văn Ngân, Thủ Đức',
        guestName: 'Trần Văn B',
        permanentAddress: '456 Lê Lợi, Q1',
        avatarUrl: 'https://cdn.example.com/avatar.jpg',
        attachmentUrl: 'https://cdn.example.com/att.pdf',
        photoUrl: 'https://cdn.example.com/photo.png',
        fileUrl: 'https://cdn.example.com/file.pdf',
        bankAccount: '1234567890',
        accountNumber: '9876543210',
        taxCode: '0101234567',
        nested: {
          guest_name: 'Lê Thị C',
          bank_account: '000111222',
          note: 'ok',
        },
      };

      const result = sanitizePiiDeep(input) as Record<string, unknown>;
      assert.equal(result.address, '123 Võ Văn Ngân, Thủ Đức');
      for (const key of [
        'guestName',
        'permanentAddress',
        'avatarUrl',
        'attachmentUrl',
        'photoUrl',
        'fileUrl',
        'bankAccount',
        'accountNumber',
        'taxCode',
      ]) {
        assert.equal(key in result, false, `Expected "${key}" to be stripped`);
      }
      const nested = result.nested as Record<string, unknown>;
      assert.equal('guest_name' in nested, false);
      assert.equal('bank_account' in nested, false);
      assert.equal(nested.note, 'ok');
    });
  });

  describe('maskPersonName', () => {
    test('masks multi-word Vietnamese names safely using Unicode code points', () => {
      assert.equal(maskPersonName('Nguyễn Văn Minh'), 'N*** V*** M***');
      assert.equal(maskPersonName('Đặng Thị Ánh'), 'Đ*** T*** Á***');
      assert.equal(maskPersonName('  Lê   Hoàng  '), 'L*** H***');
    });

    test('masks single-word names and returns null for null/undefined/blank', () => {
      assert.equal(maskPersonName('An'), 'A***');
      assert.equal(maskPersonName(''), null);
      assert.equal(maskPersonName('   '), null);
      assert.equal(maskPersonName(null), null);
      assert.equal(maskPersonName(undefined), null);
    });
  });

  describe('repository mappers mask third-party names', () => {
    test('mapContractRecord masks resident fullName and falls back to Cư dân', () => {
      const record = mapContractRecord({
        id: 'contract-1',
        roomId: 'room-1',
        tenantId: 'tenant-1',
        startDate: new Date('2026-01-01'),
        endDate: new Date('2027-01-01'),
        status: 'ACTIVE',
        pendingMoveout: false,
        rentSnapshot: 3500000 as any,
        depositSnapshot: 3500000 as any,
        electricityRate: 3500 as any,
        waterRate: 15000 as any,
        depositCarried: 0 as any,
        activatedAt: new Date('2026-01-01'),
        room: {
          id: 'room-1',
          roomCode: '101',
          property: {
            id: 'prop-1',
            name: 'Nhà Trọ A',
            address: '123 Đường Số 1',
          },
        },
        contractResidents: [
          {
            userId: 'u-1',
            joinedAt: new Date('2026-01-01'),
            user: { id: 'u-1', fullName: 'Nguyễn Văn Minh' },
          },
          {
            userId: 'u-2',
            joinedAt: new Date('2026-01-02'),
            user: { id: 'u-2', fullName: '   ' },
          },
        ],
      } as any);

      const residents = record.data.residents as Array<{ fullName: string }>;
      assert.equal(residents[0].fullName, 'N*** V*** M***');
      assert.equal(residents[1].fullName, 'Cư dân');
    });

    test('mapLandlordAppRecord masks applicant name in both label and applicantName', () => {
      const record = mapLandlordAppRecord({
        id: 'app-1',
        userId: 'u-1',
        status: 'PENDING',
        rejectionReason: null,
        submittedAt: new Date('2026-01-01'),
        reviewedAt: null,
        user: { id: 'u-1', fullName: 'Trần Thị Hoa' },
      } as any);

      assert.equal(record.label, 'Đơn đăng ký chủ trọ - T*** T*** H***');
      assert.equal(record.data.applicantName, 'T*** T*** H***');

      const blankRecord = mapLandlordAppRecord({
        id: 'app-2',
        userId: 'u-2',
        status: 'PENDING',
        rejectionReason: null,
        submittedAt: new Date('2026-01-01'),
        reviewedAt: null,
        user: { id: 'u-2', fullName: '' },
      } as any);

      assert.equal(blankRecord.label, 'Đơn đăng ký chủ trọ - Ứng viên');
      assert.equal(blankRecord.data.applicantName, 'Ứng viên');
    });

    test('mapAuditLogRecord masks actorName and handles missing actor', () => {
      const record = mapAuditLogRecord({
        id: 'log-1',
        entityType: 'CONTRACT',
        entityId: 'contract-1',
        action: 'UPDATE',
        oldData: null,
        newData: null,
        createdAt: new Date('2026-01-01'),
        actor: { id: 'u-1', fullName: 'Phạm Quốc Bảo', role: 'ADMIN' },
      } as any);

      assert.equal(record.data.actorName, 'P*** Q*** B***');

      const noActorRecord = mapAuditLogRecord({
        id: 'log-2',
        entityType: 'CONTRACT',
        entityId: 'contract-1',
        action: 'UPDATE',
        oldData: null,
        newData: null,
        createdAt: new Date('2026-01-01'),
        actor: null,
      } as any);

      assert.equal(noActorRecord.data.actorName, null);
    });
  });

  describe('get_my_contracts tool', () => {
    test('masks resident names and includes residentCount', async () => {
      const mockDb = {
        contract: {
          findMany: async () => [
            {
              id: '550e8400-e29b-41d4-a716-446655440001',
              roomId: 'room-1',
              status: 'ACTIVE',
              startDate: new Date('2026-01-01'),
              endDate: new Date('2027-01-01'),
              pendingMoveout: false,
              rentSnapshot: 3500000,
              depositSnapshot: 3500000,
              electricityRate: 3500,
              waterRate: 15000,
              room: {
                roomCode: '101',
                property: {
                  name: 'Nhà Trọ A',
                  address: '123 Võ Văn Ngân',
                },
              },
              handoverRecord: null,
              contractResidents: [
                { user: { fullName: 'Nguyễn Văn Minh' } },
                { user: { fullName: '' } },
              ],
            },
          ],
        },
        renewalRequest: { findMany: async () => [] },
        terminationNotice: { findMany: async () => [] },
        liquidation: { findMany: async () => [] },
      };

      const collector = new AssistantToolCollector();
      const executeTool = createTenantToolExecutor({
        user: { id: 'tenant-1', role: 'TENANT' } as CurrentUser,
        collector,
        db: mockDb as any,
      });
      const result = await executeTool('get_my_contracts', {});
      const contracts = result.contracts as Array<{
        residentCount: number;
        residents: string[];
      }>;
      assert.equal(contracts.length, 1);
      assert.equal(contracts[0].residentCount, 2);
      assert.deepEqual(contracts[0].residents, ['N*** V*** M***', 'Cư dân']);
      assert.equal(JSON.stringify(result).includes('Nguyễn Văn Minh'), false);
    });
  });

  describe('AssistantService.streamQuery', () => {
    test('persists sanitized question and passes sanitized question to query for non-tenant', async () => {
      const appended: Array<{ role: string; content: string }> = [];
      let receivedQueryQuestion = '';

      const historyRepo = {
        appendMessage: async (msg: { role: string; content: string }) => {
          appended.push({ role: msg.role, content: msg.content });
          return { id: `msg-${appended.length}` };
        },
        listRecentMessages: async () => [],
        hasMessage: async () => true,
      };

      const service = new AssistantService({
        historyRepository: historyRepo as any,
      });
      (service as any).query = async (_user: CurrentUser, input: { question: string }) => {
        receivedQueryQuestion = input.question;
        return {
          answer: 'Đã xử lý',
          aiStatus: 'OK',
          fallbackUsed: false,
          foundRelevantData: true,
          references: [],
          suggestedLinks: [],
        };
      };

      const rawQuestion = 'SĐT tôi là 0912345678, CCCD 079 099 123456, email a@b.com';
      await service.streamQuery(
        { id: 'landlord-1', role: 'LANDLORD' } as CurrentUser,
        { question: rawQuestion },
      );

      assert.equal(appended[0].role, 'user');
      assert.equal(appended[0].content.includes('0912345678'), false);
      assert.equal(appended[0].content.includes('079 099 123456'), false);
      assert.equal(appended[0].content.includes('a@b.com'), false);
      assert.ok(appended[0].content.includes('[PHONE_REDACTED]'));
      assert.ok(appended[0].content.includes('[ID_REDACTED]'));
      assert.ok(appended[0].content.includes('[EMAIL_REDACTED]'));
      assert.equal(receivedQueryQuestion, appended[0].content);
    });

    test('persists sanitized question and passes sanitized question to runTenantToolCallingStream', async () => {
      const appended: Array<{ role: string; content: string }> = [];
      let receivedTenantQuestion = '';

      const historyRepo = {
        appendMessage: async (msg: { role: string; content: string }) => {
          appended.push({ role: msg.role, content: msg.content });
          return { id: `msg-${appended.length}` };
        },
        listRecentMessages: async () => [],
        hasMessage: async () => true,
      };

      const service = new AssistantService({
        historyRepository: historyRepo as any,
      });
      (service as any).runTenantToolCallingStream = async (params: { question: string }) => {
        receivedTenantQuestion = params.question;
        return {
          answer: 'Đã xử lý',
          aiStatus: 'OK',
          fallbackUsed: false,
          foundRelevantData: true,
          references: [],
          suggestedLinks: [],
          roomCards: [],
          pendingAction: null,
        };
      };

      const rawQuestion = 'CMND: 025 123 456 và email me@example.com';
      await service.streamQuery(
        { id: 'tenant-1', role: 'TENANT' } as CurrentUser,
        { question: rawQuestion },
      );

      assert.equal(appended[0].role, 'user');
      assert.equal(appended[0].content, 'CMND: [ID_REDACTED] và email [EMAIL_REDACTED]');
      assert.equal(receivedTenantQuestion, appended[0].content);
    });
  });
});

function makeInvoiceRow(index: number, overrides: Record<string, unknown> = {}) {
  return {
    id: `inv-${index}`,
    invoiceType: 'MONTHLY',
    billingMonth: new Date('2026-01-01T00:00:00.000Z'),
    status: 'ISSUED',
    baseAmount: 1_000_000,
    oldDebt: 0,
    totalAmount: 1_000_000,
    paidAmount: 0,
    lateFee: 0,
    dueAt: new Date('2099-01-01T00:00:00.000Z'),
    paidAt: null,
    contract: {
      room: {
        roomCode: '101',
        property: { name: 'Nhà Trọ A' },
      },
    },
    ...overrides,
  };
}

function makeRoommateProfile(
  overrides: Partial<MatchExplanationProfileRecord> = {},
): MatchExplanationProfileRecord {
  return {
    id: '550e8400-e29b-41d4-a716-446655440101',
    gender: 'MALE',
    preferredGender: 'MALE',
    districtKeyword: 'Thủ Đức',
    maxBudget: 3_500_000,
    sleepSchedule: 'EARLY',
    smoking: false,
    hasPets: false,
    cookingFrequency: 'OCCASIONALLY',
    noiseLevel: 'QUIET',
    university: 'UIT',
    major: 'SE',
    hometown: 'Đà Nẵng',
    status: 'SEARCHING',
    user: { role: 'TENANT', accountStatus: 'ACTIVE' },
    ...overrides,
  };
}

describe('BE-180 Task 2 — Invoice Cap, Tool Error Logging & Narrow AI Fallback Catches', () => {
  describe('get_my_invoices cap and live lateFee', () => {
    test('passes take: 201 and sets totalsTruncated: false for 200 rows', async () => {
      let capturedArgs: Record<string, unknown> | undefined;
      const rows = Array.from({ length: 200 }, (_, i) => makeInvoiceRow(i + 1));

      const mockDb = {
        contract: {
          findMany: async () => [{ id: 'contract-1' }],
        },
        invoice: {
          findMany: async (args: Record<string, unknown>) => {
            capturedArgs = args;
            return rows;
          },
        },
      };

      const executeTool = createTenantToolExecutor({
        user: { id: 'tenant-1', role: 'TENANT' } as CurrentUser,
        collector: new AssistantToolCollector(),
        db: mockDb as any,
      });

      const result = await executeTool('get_my_invoices', {});
      assert.equal(result.ok, true);
      assert.equal(capturedArgs?.take, 201);
      assert.deepEqual(capturedArgs?.orderBy, [{ billingMonth: 'desc' }, { createdAt: 'desc' }]);
      assert.equal(result.totalsTruncated, false);
      assert.equal(result.truncated, true);
      assert.equal((result.invoices as unknown[]).length, 12);
      const summary = result.summary as Record<string, number>;
      assert.equal(summary.totalCount, 200);
      assert.equal(summary.totalBilled, 200_000_000);
      assert.equal(summary.totalRemainingDebt, 200_000_000);
    });

    test('sets totalsTruncated: true for 201 rows, excludes 201st row, and computes live lateFee exactly', async (t) => {
      t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-04-15T10:00:00+07:00') });
      const overdueDueAt = new Date('2025-01-01T00:00:00.000Z');
      const expectedLateState = computeInvoiceLateState({
        status: 'ISSUED',
        dueAt: overdueDueAt,
        storedLateFee: 0,
        atDate: new Date(),
      });
      assert.ok(expectedLateState.effectiveLateFee > 0, 'Expected overdue invoice to have live lateFee > 0');

      const rows = [
        makeInvoiceRow(1, {
          status: 'ISSUED',
          totalAmount: 2_000_000,
          paidAmount: 500_000,
          lateFee: 0,
          dueAt: overdueDueAt,
        }),
        ...Array.from({ length: 199 }, (_, i) => makeInvoiceRow(i + 2)),
        makeInvoiceRow(201, {
          status: 'ISSUED',
          totalAmount: 99_999_000,
          paidAmount: 1_000_000,
          lateFee: 0,
          dueAt: overdueDueAt,
        }),
      ];

      const mockDb = {
        contract: {
          findMany: async () => [{ id: 'contract-1' }],
        },
        invoice: {
          findMany: async () => rows,
        },
      };

      const executeTool = createTenantToolExecutor({
        user: { id: 'tenant-1', role: 'TENANT' } as CurrentUser,
        collector: new AssistantToolCollector(),
        db: mockDb as any,
      });

      const result = await executeTool('get_my_invoices', {});
      assert.equal(result.ok, true);
      assert.equal(result.totalsTruncated, true);
      assert.equal(result.truncated, true);
      assert.equal((result.invoices as unknown[]).length, 12);

      const summary = result.summary as Record<string, number>;
      assert.equal(summary.totalCount, 200);
      assert.equal(summary.unpaidCount, 200);
      assert.equal(summary.overdueCount, 1);
      assert.equal(summary.totalLateFee, expectedLateState.effectiveLateFee);
      assert.equal(summary.totalPaid, 500_000);
      assert.equal(summary.totalBilled, 201_000_000 + expectedLateState.effectiveLateFee);
      assert.equal(summary.totalRemainingDebt, 200_500_000 + expectedLateState.effectiveLateFee);

      const firstInvoice = (result.invoices as Array<Record<string, unknown>>)[0];
      assert.equal(firstInvoice.lateFee, expectedLateState.effectiveLateFee);
      assert.equal(firstInvoice.status, expectedLateState.effectiveStatus);
    });
  });

  describe('tool executor error logging', () => {
    test('logs structured JSON with toolName and errorName without leaking args or PII', async () => {
      const logged: string[] = [];
      const origError = console.error;
      console.error = (...args: unknown[]) => {
        logged.push(args.map(String).join(' '));
      };

      try {
        const dbErr = Object.assign(new Error('DB failure 0912345678 secret@example.com'), {
          code: 'P2022',
        });
        const mockDb = {
          contract: {
            findMany: async () => {
              throw dbErr;
            },
          },
        };

        const executeTool = createTenantToolExecutor({
          user: { id: 'tenant-1', role: 'TENANT' } as CurrentUser,
          collector: new AssistantToolCollector(),
          db: mockDb as any,
        });

        const result = await executeTool('get_my_invoices', {
          billingMonth: '2026-01',
          secretPhone: '0987654321',
          secretEmail: 'private@example.com',
        } as Record<string, unknown>);

        assert.deepEqual(result, { ok: false, error: 'Không thể tra cứu dữ liệu lúc này.' });
        assert.equal(logged.length, 1);
        const parsed = JSON.parse(logged[0]) as Record<string, unknown>;
        assert.equal(parsed.scope, 'ai.tool');
        assert.equal(parsed.toolName, 'get_my_invoices');
        assert.equal(parsed.errorName, 'Error');
        assert.equal(parsed.errorCode, 'P2022');
        assert.equal(logged[0].includes('0987654321'), false);
        assert.equal(logged[0].includes('private@example.com'), false);
        assert.equal(logged[0].includes('0912345678'), false);
        assert.equal(logged[0].includes('secret@example.com'), false);
      } finally {
        console.error = origError;
      }
    });
  });

  describe('MatchExplanationService & RoomSearchService narrow catch', () => {
    test('MatchExplanationService falls back on AiServiceUnavailableError and rethrows TypeError', async () => {
      const myProfile = makeRoommateProfile();
      const candidateProfile = makeRoommateProfile({
        id: '550e8400-e29b-41d4-a716-446655440102',
      });
      const mockRepo: MatchExplanationRepository = {
        async findProfileByUserId() {
          return myProfile;
        },
        async findProfileById() {
          return candidateProfile;
        },
        async hasContactUnlockRelation() {
          return false;
        },
      };

      const warns: string[] = [];
      const errors: string[] = [];
      const origWarn = console.warn;
      const origError = console.error;
      console.warn = (...args: unknown[]) => warns.push(args.map(String).join(' '));
      console.error = (...args: unknown[]) => errors.push(args.map(String).join(' '));

      try {
        const unavailableAi: AiClient = {
          async generateText() {
            return '';
          },
          async generateJson() {
            throw new AiServiceUnavailableError('RATE_LIMITED', '429', 429);
          },
        };
        const degradedService = new MatchExplanationService({
          aiClient: unavailableAi,
          repository: mockRepo,
        });
        const res = await degradedService.explain('u-1', {
          candidateProfileId: candidateProfile.id,
        });
        assert.equal(res.aiStatus, AI_DEGRADED_STATUS);
        assert.equal(res.fallbackUsed, true);
        assert.equal(warns.length, 1);
        const warnJson = JSON.parse(warns[0]) as Record<string, unknown>;
        assert.equal(warnJson.errorName, 'AiServiceUnavailableError');
        assert.equal(warnJson.reason, 'RATE_LIMITED');

        const bugAi: AiClient = {
          async generateText() {
            return '';
          },
          async generateJson() {
            throw new TypeError('Cannot read properties of undefined');
          },
        };
        const bugService = new MatchExplanationService({
          aiClient: bugAi,
          repository: mockRepo,
        });
        await assert.rejects(
          () => bugService.explain('u-1', { candidateProfileId: candidateProfile.id }),
          TypeError,
        );
        assert.equal(errors.length, 1);
        const errJson = JSON.parse(errors[0]) as Record<string, unknown>;
        assert.equal(errJson.errorName, 'TypeError');
      } finally {
        console.warn = origWarn;
        console.error = origError;
      }
    });

    test('RoomSearchService falls back on AiServiceUnavailableError and rethrows TypeError', async () => {
      const mockRepo: RoomSearchRepository = {
        async findAllAmenities() {
          return [];
        },
        async searchPublicRooms() {
          return { records: [], totalItems: 0 };
        },
      };

      const warns: string[] = [];
      const errors: string[] = [];
      const origWarn = console.warn;
      const origError = console.error;
      console.warn = (...args: unknown[]) => warns.push(args.map(String).join(' '));
      console.error = (...args: unknown[]) => errors.push(args.map(String).join(' '));

      try {
        const unavailableAi: AiClient = {
          async generateText() {
            return '';
          },
          async generateJson() {
            throw new AiServiceUnavailableError('TIMEOUT', 'timeout');
          },
        };
        const degradedService = new RoomSearchService({
          aiClient: unavailableAi,
          repository: mockRepo,
        });
        const res = await degradedService.search({
          query: 'Tìm phòng Thủ Đức dưới 3tr',
          page: 1,
          pageSize: 10,
        });
        assert.equal(res.aiStatus, AI_DEGRADED_STATUS);
        assert.equal(res.fallbackUsed, true);
        assert.equal(warns.length, 1);
        const warnJson = JSON.parse(warns[0]) as Record<string, unknown>;
        assert.equal(warnJson.errorName, 'AiServiceUnavailableError');
        assert.equal(warnJson.reason, 'TIMEOUT');

        const bugAi: AiClient = {
          async generateText() {
            return '';
          },
          async generateJson() {
            throw new TypeError('Unexpected undefined access');
          },
        };
        const bugService = new RoomSearchService({
          aiClient: bugAi,
          repository: mockRepo,
        });
        await assert.rejects(
          () => bugService.search({ query: 'Tìm phòng Thủ Đức', page: 1, pageSize: 10 }),
          TypeError,
        );
        assert.equal(errors.length, 1);
        const errJson = JSON.parse(errors[0]) as Record<string, unknown>;
        assert.equal(errJson.errorName, 'TypeError');
      } finally {
        console.warn = origWarn;
        console.error = origError;
      }
    });
  });
});

describe('BE-180 Task 3 — Row-Level Lock in updateMessageActionStatus', () => {
  const userId = '550e8400-e29b-41d4-a716-446655440201';
  const messageId = '550e8400-e29b-41d4-a716-446655440202';

  function makeDraftRow() {
    return {
      id: messageId,
      role: 'assistant',
      content: 'Thẻ xác nhận đặt lịch',
      metadata: {
        pendingAction: {
          type: 'CREATE_VIEWING_APPOINTMENT',
          status: 'DRAFT',
          payload: {
            roomId: '550e8400-e29b-41d4-a716-446655440203',
            scheduledAt: '2026-05-01T09:00:00.000Z',
            contactPhone: '0912345678',
          },
        },
      },
      createdAt: new Date('2026-04-01T00:00:00.000Z'),
    };
  }

  test('executes FOR UPDATE OF m query before findUnique and update, transitions DRAFT and blanks contactPhone', async () => {
    const callOrder: string[] = [];
    let capturedSql = '';
    let capturedParams: unknown[] = [];
    let updatedData: Record<string, unknown> | undefined;

    const tx = {
      $queryRaw: async (strings: TemplateStringsArray, ...values: unknown[]) => {
        callOrder.push('$queryRaw');
        capturedSql = strings.join('?');
        capturedParams = values;
        return [{ id: messageId }];
      },
      aiMessage: {
        findFirst: async () => {
          callOrder.push('findFirst');
          return makeDraftRow();
        },
        findUnique: async (args: { where: { id: string } }) => {
          callOrder.push('findUnique');
          assert.equal(args.where.id, messageId);
          return makeDraftRow();
        },
        update: async (args: { where: { id: string }; data: Record<string, unknown> }) => {
          callOrder.push('update');
          updatedData = args.data;
          return {
            ...makeDraftRow(),
            metadata: args.data.metadata,
          };
        },
      },
    };

    const mockDb = {
      $transaction: async <T>(fn: (client: typeof tx) => Promise<T>) => fn(tx),
    };

    const repo = createAssistantHistoryRepository(mockDb as any);
    const updated = await repo.updateMessageActionStatus(userId, messageId, {
      status: 'CONFIRMED',
      resultId: 'appt-1',
      resultPath: '/appointments/appt-1',
    });

    assert.deepEqual(callOrder, ['$queryRaw', 'findUnique', 'update']);
    assert.match(capturedSql, /FOR UPDATE OF m/i);
    assert.match(capturedSql, /INNER JOIN/i);
    assert.match(capturedSql, /ai_messages/i);
    assert.match(capturedSql, /ai_conversations/i);
    assert.match(capturedSql, /conversation_id/i);
    assert.match(capturedSql, /user_id/i);
    assert.match(capturedSql, /m\.id\s*=\s*\?::uuid/i);
    assert.match(capturedSql, /c\.user_id\s*=\s*\?::uuid/i);
    assert.deepEqual(capturedParams, [messageId, userId]);

    const nextMeta = updatedData?.metadata as {
      pendingAction: {
        status: string;
        resultId?: string;
        resultPath?: string;
        payload: { contactPhone: string };
      };
    };
    assert.equal(nextMeta.pendingAction.status, 'CONFIRMED');
    assert.equal(nextMeta.pendingAction.resultId, 'appt-1');
    assert.equal(nextMeta.pendingAction.resultPath, '/appointments/appt-1');
    assert.equal(nextMeta.pendingAction.payload.contactPhone, '');
    assert.equal(updated.metadata?.pendingAction?.status, 'CONFIRMED');
  });

  test('throws ApiError 404 NOT_FOUND without calling findUnique or update when lock query returns empty array', async () => {
    const callOrder: string[] = [];

    const tx = {
      $queryRaw: async () => {
        callOrder.push('$queryRaw');
        return [];
      },
      aiMessage: {
        findFirst: async () => {
          callOrder.push('findFirst');
          return makeDraftRow();
        },
        findUnique: async () => {
          callOrder.push('findUnique');
          return makeDraftRow();
        },
        update: async () => {
          callOrder.push('update');
          return makeDraftRow();
        },
      },
    };

    const mockDb = {
      $transaction: async <T>(fn: (client: typeof tx) => Promise<T>) => fn(tx),
    };

    const repo = createAssistantHistoryRepository(mockDb as any);
    await assert.rejects(
      () => repo.updateMessageActionStatus(userId, messageId, { status: 'CANCELLED' }),
      (err: unknown) => {
        assert.ok(err instanceof ApiError);
        assert.equal(err.statusCode, 404);
        assert.equal(err.code, 'NOT_FOUND');
        assert.equal(err.message, 'Không tìm thấy tin nhắn trợ lý AI');
        return true;
      },
    );
    assert.deepEqual(callOrder, ['$queryRaw']);
  });
});
