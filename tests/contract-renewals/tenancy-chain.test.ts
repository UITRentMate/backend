import { Prisma } from '@prisma/client';
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { resolveTenancyContractChain } from '../../src/modules/contracts/contract.repository';

type MockContractNode = {
  id: string;
  tenantId: string;
  renewedFromId: string | null;
  handoverRecord: {
    electricityE0: Prisma.Decimal;
    waterW0: Prisma.Decimal;
  } | null;
};

function makeFakeClient(records: MockContractNode[]) {
  const byId = new Map(records.map((r) => [r.id, r]));
  const queriedIds: string[] = [];
  const selectCalls: Array<Record<string, unknown> | undefined> = [];

  const client = {
    contract: {
      findUnique: async (args: { where: { id: string }; select?: Record<string, unknown> }) => {
        queriedIds.push(args.where.id);
        selectCalls.push(args.select);
        return byId.get(args.where.id) ?? null;
      },
    },
  } as unknown as Parameters<typeof resolveTenancyContractChain>[0];

  return { client, queriedIds, selectCalls };
}

function makeHandover(e0: string, w0: string) {
  return {
    electricityE0: new Prisma.Decimal(e0),
    waterW0: new Prisma.Decimal(w0),
  };
}

describe('resolveTenancyContractChain', () => {
  test('single contract with no renewedFromId returns its own id and handoverRecord', async () => {
    const handover = makeHandover('120.5', '15.25');
    const c1: MockContractNode = {
      id: 'c1',
      tenantId: 'tenant-1',
      renewedFromId: null,
      handoverRecord: handover,
    };
    const { client, queriedIds } = makeFakeClient([c1]);

    const resultWithHandover = await resolveTenancyContractChain(client, c1);
    assert.deepEqual(resultWithHandover.ids, ['c1']);
    assert.equal(resultWithHandover.rootHandover?.electricityE0.toString(), '120.5');
    assert.equal(resultWithHandover.rootHandover?.waterW0.toString(), '15.25');
    assert.equal(queriedIds.length, 0);

    const cNoHandover: MockContractNode = {
      id: 'c-null',
      tenantId: 'tenant-1',
      renewedFromId: null,
      handoverRecord: null,
    };
    const resultWithoutHandover = await resolveTenancyContractChain(client, cNoHandover);
    assert.deepEqual(resultWithoutHandover.ids, ['c-null']);
    assert.equal(resultWithoutHandover.rootHandover, null);
  });

  test('3-hop chain C3 -> C2 -> C1 returns newest->oldest ids and root handover from C1', async () => {
    const c1Handover = makeHandover('100', '10');
    const c2Handover = makeHandover('250', '25');
    const c1: MockContractNode = {
      id: 'c1',
      tenantId: 'tenant-1',
      renewedFromId: null,
      handoverRecord: c1Handover,
    };
    const c2WithHandover: MockContractNode = {
      id: 'c2',
      tenantId: 'tenant-1',
      renewedFromId: 'c1',
      handoverRecord: c2Handover,
    };
    const c3NullHandover: MockContractNode = {
      id: 'c3',
      tenantId: 'tenant-1',
      renewedFromId: 'c2',
      handoverRecord: null,
    };

    const { client, selectCalls } = makeFakeClient([c1, c2WithHandover, c3NullHandover]);
    const result = await resolveTenancyContractChain(client, c3NullHandover);

    assert.deepEqual(result.ids, ['c3', 'c2', 'c1']);
    assert.equal(result.rootHandover?.electricityE0.toString(), '100');
    assert.equal(result.rootHandover?.waterW0.toString(), '10');
    assert.ok(selectCalls.length > 0);
    for (const sel of selectCalls) {
      assert.deepEqual(sel, {
        id: true,
        tenantId: true,
        renewedFromId: true,
        handoverRecord: { select: { electricityE0: true, waterW0: true } },
      });
    }

    // Also verify when C2 has null handover and C3 has its own handover -> root C1 still wins
    const c2NullHandover: MockContractNode = {
      id: 'c2',
      tenantId: 'tenant-1',
      renewedFromId: 'c1',
      handoverRecord: null,
    };
    const c3WithHandover: MockContractNode = {
      id: 'c3',
      tenantId: 'tenant-1',
      renewedFromId: 'c2',
      handoverRecord: makeHandover('300', '30'),
    };
    const { client: client2 } = makeFakeClient([c1, c2NullHandover, c3WithHandover]);
    const result2 = await resolveTenancyContractChain(client2, c3WithHandover);

    assert.deepEqual(result2.ids, ['c3', 'c2', 'c1']);
    assert.equal(result2.rootHandover?.electricityE0.toString(), '100');
    assert.equal(result2.rootHandover?.waterW0.toString(), '10');
  });

  test('stops before ancestor with mismatched tenantId and ignores its handoverRecord', async () => {
    const c1OtherTenant: MockContractNode = {
      id: 'c1',
      tenantId: 'tenant-other',
      renewedFromId: null,
      handoverRecord: makeHandover('999', '99'),
    };
    const c2: MockContractNode = {
      id: 'c2',
      tenantId: 'tenant-1',
      renewedFromId: 'c1',
      handoverRecord: null,
    };
    const { client } = makeFakeClient([c1OtherTenant, c2]);

    const result = await resolveTenancyContractChain(client, c2);

    assert.deepEqual(result.ids, ['c2']);
    assert.equal(result.rootHandover, null);
  });

  test('handles cycles safely without infinite loop or duplicate ids', async () => {
    const c1: MockContractNode = {
      id: 'c1',
      tenantId: 'tenant-1',
      renewedFromId: 'c2',
      handoverRecord: makeHandover('10', '1'),
    };
    const c2: MockContractNode = {
      id: 'c2',
      tenantId: 'tenant-1',
      renewedFromId: 'c1',
      handoverRecord: null,
    };
    const { client, queriedIds } = makeFakeClient([c1, c2]);

    const result = await resolveTenancyContractChain(client, c1);

    assert.deepEqual(result.ids, ['c1', 'c2']);
    assert.deepEqual(queriedIds, ['c2']);
    assert.equal(result.rootHandover?.electricityE0.toString(), '10');
  });

  test('respects maxDepth limit', async () => {
    const c1: MockContractNode = {
      id: 'c1',
      tenantId: 'tenant-1',
      renewedFromId: null,
      handoverRecord: makeHandover('1', '1'),
    };
    const c2: MockContractNode = {
      id: 'c2',
      tenantId: 'tenant-1',
      renewedFromId: 'c1',
      handoverRecord: makeHandover('2', '2'),
    };
    const c3: MockContractNode = {
      id: 'c3',
      tenantId: 'tenant-1',
      renewedFromId: 'c2',
      handoverRecord: makeHandover('3', '3'),
    };
    const c4: MockContractNode = {
      id: 'c4',
      tenantId: 'tenant-1',
      renewedFromId: 'c3',
      handoverRecord: makeHandover('4', '4'),
    };
    const { client } = makeFakeClient([c1, c2, c3, c4]);

    const result = await resolveTenancyContractChain(client, c4, 1);

    assert.deepEqual(result.ids, ['c4', 'c3']);
    assert.equal(result.rootHandover?.electricityE0.toString(), '3');
    assert.equal(result.rootHandover?.waterW0.toString(), '3');
  });
});
