import type { Prisma } from '@crm/database';
import { Inject, Injectable } from '@nestjs/common';
import { ApiException } from '../../../common/errors/api.exception';
import type { TenantContext } from '../../../common/tenancy/tenant-context';
import {
  RATE_LIMITER,
  type CallRateLimiter,
} from '../../../infrastructure/rate-limit/rate-limiter';
import { AiLedgerService } from './ai-ledger.service';
import type { EmbeddingFeature } from './feature-catalog';
import { ModelConfigurationStore } from './model-configuration.store';
import { failureStatus, ModelMeter } from './model-meter';
import type { RuntimeModelSnapshot } from './model-runtime';
import { runtime } from './model-runtime.loader';

export type KnowledgeEmbeddingModel = Pick<
  RuntimeModelSnapshot,
  'revisionId' | 'assignmentVersion' | 'model' | 'provider'
>;
const dimensions = 1024;
const unavailable = () => new ApiException('AI_PROVIDER_UNAVAILABLE', 503);

function sameModel(
  a: KnowledgeEmbeddingModel | null,
  b: KnowledgeEmbeddingModel,
) {
  return (
    a?.revisionId === b.revisionId &&
    a.assignmentVersion === b.assignmentVersion &&
    a.model === b.model &&
    a.provider === b.provider
  );
}

@Injectable()
export class KnowledgeEmbeddingService {
  constructor(
    private readonly models: ModelConfigurationStore,
    private readonly ledger: AiLedgerService,
    @Inject(RATE_LIMITER) private readonly limiter: CallRateLimiter,
  ) {}

  private async resolve(ctx: TenantContext, tx?: Prisma.TransactionClient) {
    const s = await this.models.resolve(ctx, 'embedding', tx).catch(() => null);
    return s?.purpose === 'embedding' && s.dimensions === dimensions ? s : null;
  }

  async current(
    ctx: TenantContext,
    tx?: Prisma.TransactionClient,
  ): Promise<KnowledgeEmbeddingModel | null> {
    const s = await this.resolve(ctx, tx);
    if (!s) return null;
    const { revisionId, assignmentVersion, model, provider } = s;
    return { revisionId, assignmentVersion, model, provider };
  }

  async embed(
    ctx: TenantContext,
    expected: KnowledgeEmbeddingModel,
    feature: EmbeddingFeature,
    inputs: string[],
    beforeSend: () => Promise<void>,
    stop?: AbortSignal,
  ): Promise<number[][]> {
    if (
      !inputs.length ||
      inputs.length > (feature === 'knowledge_search' ? 1 : 10) ||
      inputs.some((value) => !value.trim())
    )
      throw new ApiException('VALIDATION_FAILED', 400);
    const s = await this.resolve(ctx);
    if (!s || !sameModel(s, expected)) throw unavailable();
    const meter = new ModelMeter(
      this.ledger,
      this.limiter,
      ctx,
      feature,
      s.provider,
      s.model,
      {
        configSource: 'platform',
        purpose: 'embedding',
        providerId: s.providerId,
        revisionId: s.revisionId,
        assignmentVersion: s.assignmentVersion,
        inputPrice: s.inputPrice,
        outputPrice: null,
        currency: s.currency,
      },
    );
    const timeout = AbortSignal.timeout(30_000);
    const signal = stop ? AbortSignal.any([stop, timeout]) : timeout;
    // Budget admission can wait behind other calls. Recheck the model, plan
    // and source after admission. A rejected dispatch settles as unsent.
    meter.onSend = async () => {
      if (!sameModel(await this.current(ctx), expected)) throw unavailable();
      await this.ledger.assertFeature(ctx, feature);
      await beforeSend();
      signal.throwIfAborted();
    };
    let inputTokens: number | undefined;
    try {
      const result = await runtime().embedKnowledgeBatch(
        s,
        meter,
        inputs,
        signal,
      );
      inputTokens = result.inputTokens;
      if (result.dimensions !== dimensions) throw unavailable();
      await meter.finish('success', { inputTokens, outputTokens: 0 });
      return result.embeddings;
    } catch (error) {
      await meter.finish(failureStatus(signal), {
        inputTokens,
        outputTokens: 0,
      });
      // An SDK error may include the wire request, API key or arbitrary
      // upstream content. Only return our own safe governance errors.
      if (meter.denial) throw meter.denial;
      if (meter.rateLimited) throw new ApiException('RATE_LIMITED', 429);
      if (error instanceof ApiException) throw error;
      throw unavailable();
    }
  }
}
