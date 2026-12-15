import { ApiException } from '../../../common/errors/api.exception';
import type { TenantContext } from '../../../common/tenancy/tenant-context';
import { InMemoryRateLimiter } from '../../../infrastructure/rate-limit/rate-limiter';
import type { AiLedgerService } from './ai-ledger.service';
import { KnowledgeEmbeddingService } from './knowledge-embedding.service';
import type { ModelConfigurationStore } from './model-configuration.store';
import type { RuntimeModelSnapshot } from './model-runtime';

const actor = { tenantId: 'tenant', memberId: 'member' } as TenantContext;
const expected = {
  provider: 'example',
  revisionId: 'r',
  assignmentVersion: 3,
  model: 'trial',
};
const snapshot: RuntimeModelSnapshot = {
  ...expected,
  purpose: 'embedding',
  dimensions: 1024,
  providerId: 'p',
  protocol: 'chat',
  baseURL: 'https://models.example/v1',
  apiKey: 'private-test-key',
  inputPrice: '0.5',
  outputPrice: null,
  currency: 'CNY',
  contextTokens: null,
  maxOutputTokens: null,
};
const vector = (value: number) => Array<number>(1024).fill(value);
const row = (index: number, value: number) => ({
  index,
  embedding: vector(value),
});
function fixture() {
  const models = { resolve: jest.fn().mockResolvedValue(snapshot) };
  const ledger = {
    assertFeature: jest.fn(),
    reserve: jest.fn(),
    settle: jest.fn<
      ReturnType<AiLedgerService['settle']>,
      Parameters<AiLedgerService['settle']>
    >(),
  };
  const service = new KnowledgeEmbeddingService(
    models as unknown as ModelConfigurationStore,
    ledger as unknown as AiLedgerService,
    new InMemoryRateLimiter(),
  );
  const network = jest
    .spyOn(globalThis, 'fetch')
    .mockRejectedValue(new Error('upstream detail'));
  const check = jest.fn<Promise<void>, []>().mockResolvedValue(undefined);
  const embed = () =>
    service.embed(
      actor,
      expected,
      'knowledge_index',
      ['春季报价', '秋季回访'],
      check,
    );
  return { models, ledger, service, network, check, embed };
}
afterEach(() => jest.restoreAllMocks());

it('sends one authorized batch, exposing only its public model identity and settling input-only usage', async () => {
  const { service, network, ledger, check, embed } = fixture();
  expect(await service.current(actor)).toEqual(expected);
  network.mockResolvedValueOnce(
    Response.json({
      data: [row(0, 1), row(1, 2)],
      usage: { prompt_tokens: 12 },
    }),
  );
  expect(await embed()).toEqual([vector(1), vector(2)]);
  expect(network).toHaveBeenCalledTimes(1);
  expect(network.mock.calls[0][0]).toBe(snapshot.baseURL + '/embeddings');
  expect(ledger.reserve).toHaveBeenCalledWith(
    actor,
    expect.objectContaining({
      feature: 'knowledge_index',
      outputTokens: 0,
      snapshot: {
        configSource: 'platform',
        purpose: 'embedding',
        providerId: 'p',
        revisionId: 'r',
        assignmentVersion: 3,
        inputPrice: '0.5',
        outputPrice: null,
        currency: 'CNY',
      },
    }),
  );
  expect(ledger.reserve.mock.invocationCallOrder[0]).toBeLessThan(
    check.mock.invocationCallOrder[0],
  );
  expect(check.mock.invocationCallOrder[0]).toBeLessThan(
    network.mock.invocationCallOrder[0],
  );
  expect(ledger.settle).toHaveBeenCalledWith(
    actor,
    expect.objectContaining({
      status: 'success',
      inputTokens: 12,
      outputTokens: 0,
    }),
  );
});

it('stops if the assignment, feature grant or source permission changes during admission', async () => {
  const { models, network, ledger, check, embed } = fixture();
  models.resolve
    .mockResolvedValueOnce(snapshot)
    .mockResolvedValueOnce({ ...snapshot, assignmentVersion: 4 });
  await expect(embed()).rejects.toMatchObject({
    code: 'AI_PROVIDER_UNAVAILABLE',
  });
  ledger.assertFeature.mockRejectedValueOnce(
    new ApiException('AI_FEATURE_NOT_INCLUDED', 403),
  );
  await expect(embed()).rejects.toMatchObject({
    code: 'AI_FEATURE_NOT_INCLUDED',
  });
  check.mockRejectedValueOnce(new ApiException('RECORD_NOT_FOUND', 404));
  await expect(embed()).rejects.toMatchObject({ code: 'RECORD_NOT_FOUND' });
  expect(network).not.toHaveBeenCalled();
  expect(ledger.settle).toHaveBeenCalledTimes(3);
  for (const call of ledger.settle.mock.calls)
    expect(call[1]).toMatchObject({ status: 'unsent' });
});

it('rejects invalid vectors and strips the upstream error without retrying', async () => {
  const { network, ledger, embed } = fixture();
  for (const data of [
    [row(1, 1), row(0, 1)],
    [row(0, 1), row(1, 0)],
    [
      { index: 0, embedding: [1] },
      { index: 1, embedding: [2] },
    ],
  ]) {
    network.mockResolvedValueOnce(
      Response.json({ data, usage: { prompt_tokens: 9 } }),
    );
    await expect(embed()).rejects.toMatchObject({
      code: 'AI_PROVIDER_UNAVAILABLE',
    });
  }
  await expect(embed()).rejects.toEqual(
    new ApiException('AI_PROVIDER_UNAVAILABLE', 503),
  );
  expect(network).toHaveBeenCalledTimes(4);
  expect(ledger.settle).toHaveBeenCalledTimes(4);
  expect(ledger.settle).toHaveBeenNthCalledWith(
    1,
    actor,
    expect.objectContaining({
      status: 'failed',
      inputTokens: 9,
      outputTokens: 0,
    }),
  );
});
