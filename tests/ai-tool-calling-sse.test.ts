import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  AiServiceUnavailableError,
  GeminiAiClient,
  type AiClient,
} from '../src/infrastructure/ai/gemini.client';
import {
  AssistantToolCollector,
  buildTenantToolDeclarations,
  createTenantToolExecutor,
  isSafeInternalAssistantPath,
} from '../src/modules/ai/assistant.tools';
import { AssistantService } from '../src/modules/ai/assistant.service';
import type { AssistantHistoryRepositoryPort } from '../src/modules/ai/assistant-history.repository';
import type { AssistantHistoryMessageDTO } from '../src/modules/ai/assistant.types';
import type { CurrentUser } from '../src/common/middleware/require-role';

function makeSseResponse(chunks: unknown[]): Response {
  const body = chunks.map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`).join('');
  return new Response(body, {
    status: 200,
    headers: { 'content-type': 'text/event-stream; charset=utf-8' },
  });
}

function createInMemoryHistoryRepo(): AssistantHistoryRepositoryPort & {
  store: AssistantHistoryMessageDTO[];
} {
  let seq = 0;
  const store: AssistantHistoryMessageDTO[] = [];
  return {
    store,
    async listRecentMessages(_userId, limit = 30) {
      return store.slice(-limit);
    },
    async appendMessage(input) {
      seq += 1;
      const msg: AssistantHistoryMessageDTO = {
        id: `00000000-0000-4000-8000-${String(seq).padStart(12, '0')}`,
        role: input.role,
        content: input.content,
        metadata: input.metadata ?? null,
        createdAt: new Date().toISOString(),
      };
      store.push(msg);
      return msg;
    },
    async hasMessage(_userId, messageId) {
      return store.some((m) => m.id === messageId);
    },
    async clearHistory() {
      store.length = 0;
    },
    async updateMessageActionStatus(_userId, messageId, input) {
      const idx = store.findIndex((m) => m.id === messageId);
      assert.notEqual(idx, -1);
      const current = store[idx];
      const updated: AssistantHistoryMessageDTO = {
        ...current,
        metadata: {
          ...current.metadata,
          pendingAction: {
            ...current.metadata!.pendingAction!,
            status: input.status,
            ...(input.resultId ? { resultId: input.resultId } : {}),
            ...(input.resultPath ? { resultPath: input.resultPath } : {}),
          },
        },
      };
      store[idx] = updated;
      return updated;
    },
  };
}

const TENANT_USER: CurrentUser = {
  id: '11111111-1111-4111-8111-111111111111',
  role: 'TENANT',
  accountStatus: 'ACTIVE',
  email: 'tenant1@rentmate.local',
};

const LANDLORD_USER: CurrentUser = {
  id: '22222222-2222-4222-8222-222222222222',
  role: 'LANDLORD',
  accountStatus: 'ACTIVE',
  email: 'landlord1@rentmate.local',
};

describe('BE-15 Gemini function calling & SSE streaming', () => {
  it('executes multi-round functionCall and streams final text chunks while preserving thoughtSignature', async () => {
    const requests: Array<Record<string, unknown>> = [];
    const responses = [
      makeSseResponse([
        {
          candidates: [
            {
              content: {
                parts: [
                  {
                    functionCall: {
                      name: 'get_my_invoices',
                      args: { billingMonth: '2026-12' },
                    },
                    thoughtSignature: 'sig-abc',
                  },
                ],
              },
            },
          ],
        },
      ]),
      makeSseResponse([
        { candidates: [{ content: { parts: [{ text: 'Bạn còn nợ ' }] } }] },
        { candidates: [{ content: { parts: [{ text: '3.950.000 đ.' }] } }] },
      ]),
    ];

    const client = new GeminiAiClient({
      apiKey: 'test-key',
      model: 'gemini-test',
      fetchImpl: async (_url, init) => {
        requests.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
        return responses.shift()!;
      },
    });

    const deltas: string[] = [];
    const toolCalls: Array<{ name: string; args: Record<string, unknown> }> = [];
    const result = await client.runToolLoop({
      systemInstruction: 'Test system',
      contents: [{ role: 'user', parts: [{ text: 'Tôi còn nợ bao nhiêu?' }] }],
      tools: buildTenantToolDeclarations(),
      maxToolRounds: 1,
      executeTool: async (name, args) => {
        toolCalls.push({ name, args });
        return { ok: true, totalRemainingDebt: 3950000 };
      },
      onTextDelta: (delta) => deltas.push(delta),
    });

    assert.equal(toolCalls.length, 1);
    assert.equal(toolCalls[0].name, 'get_my_invoices');
    assert.deepEqual(toolCalls[0].args, { billingMonth: '2026-12' });
    assert.equal(result.text, 'Bạn còn nợ 3.950.000 đ.');
    assert.deepEqual(deltas, ['Bạn còn nợ ', '3.950.000 đ.']);
    assert.equal(result.roundsUsed, 2);
    assert.equal(result.toolCallsExecuted, 1);

    // Final turn must disable further tool calls (mode: NONE) and preserve thoughtSignature
    const secondBody = requests[1] as {
      contents: Array<{ role: string; parts: Array<Record<string, unknown>> }>;
      toolConfig: { functionCallingConfig: { mode: string } };
    };
    assert.equal(secondBody.toolConfig.functionCallingConfig.mode, 'NONE');
    assert.equal(secondBody.contents[1].parts[0].thoughtSignature, 'sig-abc');
  });

  it('validates safe internal assistant paths', () => {
    assert.equal(isSafeInternalAssistantPath('/rooms/abc'), true);
    assert.equal(isSafeInternalAssistantPath('/rooms?view=map&keyword=Thủ+Đức'), true);
    assert.equal(isSafeInternalAssistantPath('/invoices'), true);
    assert.equal(isSafeInternalAssistantPath('//evil.com'), false);
    assert.equal(isSafeInternalAssistantPath('https://evil.com'), false);
    assert.equal(isSafeInternalAssistantPath('javascript:alert(1)'), false);
    assert.equal(isSafeInternalAssistantPath('/admin/dashboard'), false);
    assert.equal(isSafeInternalAssistantPath('/rooms/\u0000bad'), false);
  });

  it('calculates exact invoice totals server-side and collects verified references', async (t) => {
    // 2026-12-07 is 2 overdue days past dueAt 2026-12-05 (2 × 50,000 VND/day = 100,000 VND lateFee)
    t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-12-07T10:00:00+07:00') });
    const collector = new AssistantToolCollector();
    const fakeDb = {
      contract: {
        findMany: async () => [
          {
            id: 'c-1',
            roomId: 'r-1',
            tenantId: TENANT_USER.id,
            status: 'ACTIVE',
            startDate: new Date('2026-10-01'),
            endDate: new Date('2027-10-01'),
            pendingMoveout: false,
            rentSnapshot: 3800000,
            depositSnapshot: 3800000,
            electricityRate: 3800,
            waterRate: 18000,
            depositCarried: 0,
            room: {
              id: 'r-1',
              roomCode: 'A101',
              property: { id: 'p-1', name: 'Khu trọ Hòa Hưng', address: 'Q10' },
            },
            handoverRecord: null,
            contractResidents: [],
          },
        ],
      },
      invoice: {
        findMany: async () => [
          {
            id: 'inv-1',
            invoiceType: 'MONTHLY',
            billingMonth: new Date('2026-12-01T00:00:00.000Z'),
            status: 'OVERDUE',
            baseAmount: 3800000,
            oldDebt: 0,
            totalAmount: 4000000,
            paidAmount: 1000000,
            lateFee: 100000,
            dueAt: new Date('2026-12-05'),
            paidAt: null,
            contract: { room: { roomCode: 'A101', property: { name: 'Khu trọ Hòa Hưng' } } },
          },
          {
            id: 'inv-2',
            invoiceType: 'MONTHLY',
            billingMonth: new Date('2026-11-01T00:00:00.000Z'),
            status: 'PAID',
            baseAmount: 3800000,
            oldDebt: 0,
            totalAmount: 3900000,
            paidAmount: 3900000,
            lateFee: 0,
            dueAt: new Date('2026-11-05'),
            paidAt: new Date('2026-11-03'),
            contract: { room: { roomCode: 'A101', property: { name: 'Khu trọ Hòa Hưng' } } },
          },
        ],
      },
    };

    const execute = createTenantToolExecutor({
      user: TENANT_USER,
      collector,
      db: fakeDb as never,
    });
    const out = (await execute('get_my_invoices', {})) as {
      ok: boolean;
      summary: { totalBilled: number; totalPaid: number; totalRemainingDebt: number; totalLateFee: number; unpaidCount: number; overdueCount: number };
    };

    assert.equal(out.ok, true);
    assert.equal(out.summary.totalBilled, 8000000);
    assert.equal(out.summary.totalPaid, 4900000);
    assert.equal(out.summary.totalRemainingDebt, 3100000);
    assert.equal(out.summary.totalLateFee, 100000);
    assert.equal(out.summary.unpaidCount, 1);
    assert.equal(out.summary.overdueCount, 1);
    const refs = collector.getReferences();
    assert.equal(refs.length, 2);
    assert.equal(refs[0].label, 'Hóa đơn 2026-12 · Phòng A101');
  });

  it('keeps tenant phone ONLY in pendingAction card and strips it from tool output sent to LLM', async () => {
    const collector = new AssistantToolCollector();
    const futureSlot = new Date(Date.now() + 2 * 24 * 60 * 60 * 1000).toISOString();
    const fakeDb = {
      room: {
        findFirst: async () => ({
          id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
          roomCode: 'B202',
          property: { name: 'Căn hộ Mini Làng Đại Học', address: 'Thủ Đức' },
        }),
      },
      user: {
        findUnique: async () => ({ phone: '0912345678' }),
      },
    };

    const execute = createTenantToolExecutor({
      user: TENANT_USER,
      collector,
      db: fakeDb as never,
    });
    const out = await execute('draft_viewing_appointment', {
      roomQuery: 'B202',
      proposedSlots: [futureSlot],
      note: 'Em muốn xem buổi chiều',
    });

    assert.equal(out.ok, true);
    assert.equal(JSON.stringify(out).includes('0912345678'), false);

    const pending = collector.getPendingAction();
    assert.ok(pending);
    assert.equal(pending.type, 'CREATE_VIEWING_APPOINTMENT');
    assert.equal(pending.status, 'DRAFT');
    if (pending.type === 'CREATE_VIEWING_APPOINTMENT') {
      assert.equal(
        (pending.payload as { contactPhone: string }).contactPhone,
        '0912345678',
      );
    }
  });

  it('persists chat history on streamQuery for TENANT and falls back gracefully on DEGRADED', async () => {
    const historyRepo = createInMemoryHistoryRepo();
    const mockAiClient: AiClient = {
      generateText: async () => '',
      generateJson: async () => ({ answer: 'legacy ok', foundRelevantData: false, references: [] }),
      runToolLoop: async ({ executeTool, onTextDelta }) => {
        await executeTool('suggest_navigation', {
          label: 'Mở bản đồ Thủ Đức',
          path: '/rooms?view=map&keyword=Thủ+Đức',
        });
        onTextDelta?.('Mình gợi ý mở bản đồ Thủ Đức nhé.');
        return { text: 'Mình gợi ý mở bản đồ Thủ Đức nhé.', roundsUsed: 2, toolCallsExecuted: 1 };
      },
    };

    const service = new AssistantService({
      aiClient: mockAiClient,
      historyRepository: historyRepo,
      tenantToolExecutorFactory: ({ collector }) => async (name, args) => {
        if (name === 'suggest_navigation') {
          collector.addSuggestedLink({
            label: String(args.label),
            path: String(args.path),
          });
        }
        return { ok: true };
      },
    });

    const deltas: string[] = [];
    const done = await service.streamQuery(
      TENANT_USER,
      { question: 'Xem bản đồ phòng Thủ Đức giúp tôi' },
      { onTextDelta: (d) => deltas.push(d) },
    );

    assert.equal(done.aiStatus, 'OK');
    assert.equal(deltas.join(''), 'Mình gợi ý mở bản đồ Thủ Đức nhé.');
    assert.equal(done.suggestedLinks?.[0]?.path, '/rooms?view=map&keyword=Thủ+Đức');
    assert.equal(historyRepo.store.length, 2);
    assert.equal(historyRepo.store[0].role, 'user');
    assert.equal(historyRepo.store[1].role, 'assistant');

    // DEGRADED fallback test
    const degradedService = new AssistantService({
      aiClient: {
        generateText: async () => '',
        generateJson: async () => ({}),
        runToolLoop: async () => {
          throw new AiServiceUnavailableError('RATE_LIMITED', '429');
        },
      },
      historyRepository: historyRepo,
    });
    const fallback = await degradedService.streamQuery(TENANT_USER, { question: 'Hỏi tiếp nhé' });
    assert.equal(fallback.aiStatus, 'DEGRADED');
    assert.equal(fallback.fallbackUsed, true);
    assert.ok((fallback.suggestedLinks ?? []).length > 0);
  });

  it('keeps legacy read-only flow for LANDLORD while saving history', async () => {
    const historyRepo = createInMemoryHistoryRepo();
    const service = new AssistantService({
      aiClient: {
        generateText: async () => '',
        generateJson: async () => ({
          answer: 'Xin chào chủ trọ!',
          foundRelevantData: false,
          references: [],
        }),
      },
      repository: {
        fetchTenantContext: async () => [],
        fetchLandlordContext: async () => [],
        fetchAdminContext: async () => [],
      },
      historyRepository: historyRepo,
    });

    const done = await service.streamQuery(LANDLORD_USER, { question: 'Xin chào bạn' });
    assert.equal(done.aiStatus, 'OK');
    assert.equal(done.answer, 'Xin chào chủ trọ!');
    assert.equal(historyRepo.store.length, 2);
  });
});
