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
import {
  AssistantToolCollector,
  createTenantToolExecutor,
} from '../../src/modules/ai/assistant.tools';
import type { CurrentUser } from '../../src/common/middleware/require-role';

describe('BE-180 Task 1 — AI PII Hardening', () => {
  describe('sanitizePiiText', () => {
    test('redacts contiguous, space-separated, dash-separated, and mixed 12-digit CCCD numbers', () => {
      const cases = [
        '079099123456',
        '079 099 123 456',
        '079-099-123-456',
        '079 099 123456',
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
