import type { TenantContext } from '../../../common/tenancy/tenant-context';
import { InMemoryRateLimiter } from '../../../infrastructure/rate-limit/rate-limiter';
import type { AiLedgerService } from './ai-ledger.service';
import { KnowledgeRerankService } from './knowledge-rerank.service';
import type { ModelConfigurationStore } from './model-configuration.store';

const actor = { tenantId: 'tenant', memberId: 'member' } as TenantContext;
const snapshot = {
  provider: 'fixture',
  providerId: 'p',
  model: 'rank',
  revisionId: 'r',
  assignmentVersion: 1,
  baseURL: 'https://example.com/v1',
  apiKey: 'test-secret',
  purpose: 'rerank',
  inputPrice: '0.25',
  currency: 'CNY',
};
async function fixture() {
  const models = {
    rerankIdentity: jest.fn().mockResolvedValue(snapshot),
    resolve: jest.fn().mockResolvedValue(snapshot),
  };
  const ledger = {
    reserve: jest.fn<Promise<void>, Parameters<AiLedgerService['reserve']>>(),
    settle: jest.fn<Promise<void>, Parameters<AiLedgerService['settle']>>(),
    assertFeature: jest.fn(),
  };
  const service = new KnowledgeRerankService(
    models as unknown as ModelConfigurationStore,
    ledger as unknown as AiLedgerService,
    new InMemoryRateLimiter(),
  );
  const key = (await service.current(actor))!.rerankKey;
  const network = jest
    .spyOn(globalThis, 'fetch')
    .mockRejectedValue(new Error('test-secret'));
  const check = jest.fn().mockResolvedValue(undefined);
  const rank = () =>
    service.rank(actor, key, '条款', ['甲', '乙'.repeat(2000)], check);
  return { network, models, ledger, rank, check };
}
afterEach(() => jest.restoreAllMocks());

it('bounds wire passages, rechecks after reservation and stamps input-only rates', async () => {
  const { network, ledger, rank, check } = await fixture();
  network.mockResolvedValueOnce(
    Response.json({
      results: [
        { index: 1, relevance_score: 1 },
        { index: 0, relevance_score: 0 },
      ],
      usage: { input_tokens: 50 },
    }),
  );
  expect(await rank()).toEqual([1, 0]);
  expect(JSON.parse(network.mock.calls[0][1]?.body as string)).toMatchObject({
    documents: ['甲', '乙'.repeat(1024)],
  });
  expect(ledger.reserve.mock.invocationCallOrder[0]).toBeLessThan(
    check.mock.invocationCallOrder[0],
  );
  expect(ledger.reserve.mock.calls[0][1]).toMatchObject({
    feature: 'knowledge_rerank',
    outputTokens: 0,
    snapshot: { purpose: 'rerank', inputPrice: '0.25', outputPrice: null },
  });
  expect(ledger.settle.mock.calls[0][1]).toMatchObject({
    status: 'success',
    inputTokens: 50,
    outputTokens: 0,
  });
});

it.each([
  [0, 0],
  [0, 2],
  [1, -1],
  [1, 0.1],
])('rejects invalid permutation %s %s', async (a, b) => {
  const { network, ledger, rank } = await fixture();
  network.mockResolvedValueOnce(
    Response.json({
      results: [a, b].map((index) => ({ index, relevance_score: 1 })),
    }),
  );
  expect(await rank()).toBeUndefined();
  expect(ledger.settle.mock.calls[0][1]).toMatchObject({ status: 'failed' });
});

it('never dispatches after model, consent, source or budget changes', async () => {
  const { network, ledger, rank, check, models } = await fixture();
  models.rerankIdentity.mockResolvedValueOnce({
    ...snapshot,
    assignmentVersion: 2,
  });
  expect(await rank()).toBeUndefined();
  check.mockRejectedValueOnce(new Error('permission changed'));
  expect(await rank()).toBeUndefined();
  ledger.reserve.mockRejectedValueOnce(new Error('quota'));
  expect(await rank()).toBeUndefined();
  expect(network).not.toHaveBeenCalled();
  expect(ledger.settle).toHaveBeenCalledTimes(2);
  expect(ledger.settle.mock.calls[0][1]).toMatchObject({ status: 'unsent' });
});
