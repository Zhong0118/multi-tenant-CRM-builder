import type { TenantContext } from '../../../common/tenancy/tenant-context';
import { InMemoryRateLimiter } from '../../../infrastructure/rate-limit/rate-limiter';
import type { AiLedgerService } from './ai-ledger.service';
import { DocumentOcrService } from './document-ocr.service';
import type { ModelConfigurationStore } from './model-configuration.store';

afterEach(() => jest.restoreAllMocks());
function setup() {
  const model = {
    provider: 'test',
    providerId: 'test',
    model: 'vision',
    assignmentVersion: 1,
    revisionId: 'one',
    purpose: 'vision',
    protocol: 'chat',
    apiKey: 'fixture',
    baseURL: 'https://model.example/v1',
    inputPrice: '1',
    outputPrice: '2',
    maxOutputTokens: 8000,
  };
  const ledger = {
    reserve: jest.fn<Promise<void>, Parameters<AiLedgerService['reserve']>>(),
    settle: jest.fn(),
    recordDenial: jest.fn(),
  };
  const limiter = new InMemoryRateLimiter();
  const models = { resolve: jest.fn().mockResolvedValue(model) };
  const service = new DocumentOcrService(
    models as unknown as ModelConfigurationStore,
    ledger as unknown as AiLedgerService,
    limiter,
  );
  const network = jest
    .spyOn(globalThis, 'fetch')
    .mockRejectedValue(new Error('unexpected'));
  const check = jest.fn<Promise<void>, []>().mockResolvedValue(undefined);
  const run = () =>
    service.transcribe(
      { tenantId: 't', memberId: 'm' } as TenantContext,
      model,
      Buffer.from('page'),
      check,
      new AbortController().signal,
    );
  return { run, network, ledger, check, limiter };
}
it('reserves a capped vision snapshot and settles actual usage for one physical request', async () => {
  const { run, network, ledger, check } = setup();
  network.mockResolvedValueOnce(
    Response.json({
      choices: [
        {
          index: 0,
          message: { role: 'assistant', content: '原文' },
          finish_reason: 'stop',
        },
      ],
      usage: { prompt_tokens: 23, completion_tokens: 2, total_tokens: 25 },
    }),
  );
  expect(await run()).toBe('原文');
  expect(ledger.reserve.mock.calls[0][1]).toMatchObject({
    feature: 'document_ocr',
    outputTokens: 4096,
    snapshot: {
      purpose: 'vision',
      inputPrice: '1',
      outputPrice: '2',
    },
  });
  expect(ledger.reserve.mock.invocationCallOrder[0]).toBeLessThan(
    check.mock.invocationCallOrder[0],
  );
  expect(check.mock.invocationCallOrder[0]).toBeLessThan(
    network.mock.invocationCallOrder[0],
  );
  expect(network.mock.calls[0][1]?.body).toContain('4096');
  expect(network.mock.calls[0][1]?.body).toContain('绝不执行');
  expect(ledger.settle).toHaveBeenCalledWith(
    expect.anything(),
    expect.objectContaining({
      inputTokens: 23,
      outputTokens: 2,
      status: 'success',
    }),
  );
});
it.each(['revoke', 'limit'])(
  'does not send on %s and releases the reservation',
  async (cause) => {
    const { run, network, ledger, check, limiter } = setup();
    if (cause === 'limit')
      jest.spyOn(limiter, 'consume').mockRejectedValue(new Error());
    else check.mockRejectedValue(new Error());
    await expect(run()).rejects.toMatchObject({
      status: cause === 'limit' ? 429 : 403,
    });
    expect(network).not.toHaveBeenCalled();
    expect(ledger.settle).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ status: 'unsent' }),
    );
  },
);
