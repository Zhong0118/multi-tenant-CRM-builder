import { createHash } from 'node:crypto';
import type { Prisma } from '@crm/database';
import { Inject, Injectable } from '@nestjs/common';
import type { TenantContext } from '../../../common/tenancy/tenant-context';
import {
  RATE_LIMITER,
  type CallRateLimiter,
} from '../../../infrastructure/rate-limit/rate-limiter';
import { AiLedgerService } from './ai-ledger.service';
import { ModelConfigurationStore } from './model-configuration.store';
import { failureStatus, ModelMeter } from './model-meter';
import type { RuntimeModelSnapshot } from './model-runtime';
import { rerank, rerankTimeout, rerankWindow } from './rerank';

function identity(
  s: Pick<
    RuntimeModelSnapshot,
    'providerId' | 'revisionId' | 'assignmentVersion' | 'model'
  >,
) {
  return createHash('sha256')
    .update(
      JSON.stringify([
        s.providerId,
        s.revisionId,
        s.assignmentVersion,
        s.model,
      ]),
    )
    .digest('hex');
}

@Injectable()
export class KnowledgeRerankService {
  constructor(
    private readonly models: ModelConfigurationStore,
    private readonly ledger: AiLedgerService,
    @Inject(RATE_LIMITER) private readonly limiter: CallRateLimiter,
  ) {}

  async current(ctx: TenantContext, tx?: Prisma.TransactionClient) {
    const s = await this.models.rerankIdentity(ctx, tx);
    return (
      s && {
        rerankKey: identity(s),
        rerankProvider: s.provider,
        rerankModel: s.model,
      }
    );
  }

  async available(ctx: TenantContext, key: string) {
    return (
      (await this.ledger.features(ctx)).includes('knowledge_rerank') &&
      (await this.current(ctx))?.rerankKey === key
    );
  }

  async rank(
    ctx: TenantContext,
    key: string,
    query: string,
    documents: string[],
    beforeSend: () => Promise<void>,
    stop?: AbortSignal,
  ) {
    if (
      documents.length < 2 ||
      documents.length > rerankWindow ||
      query.length > 180
    )
      return;
    const s = await this.models.resolve(ctx, 'rerank');
    if (!s || identity(s) !== key) return;
    const meter = new ModelMeter(
      this.ledger,
      this.limiter,
      ctx,
      'knowledge_rerank',
      s.provider,
      s.model,
      {
        configSource: 'platform',
        purpose: 'rerank',
        providerId: s.providerId,
        revisionId: s.revisionId,
        assignmentVersion: s.assignmentVersion,
        inputPrice: s.inputPrice,
        outputPrice: null,
        currency: s.currency,
      },
    );
    const timeout = AbortSignal.timeout(rerankTimeout);
    const signal = stop ? AbortSignal.any([timeout, stop]) : timeout;
    meter.onSend = async () => {
      await this.ledger.assertFeature(ctx, 'knowledge_rerank');
      await beforeSend();
      if ((await this.current(ctx))?.rerankKey !== key)
        throw new Error('Assignment changed');
      signal.throwIfAborted();
    };
    try {
      const result = await rerank(
        s,
        query,
        documents.map((d) => Array.from(d).slice(0, 1024).join('')),
        signal,
        meter.fetch,
      );
      signal.throwIfAborted();
      await meter.finish('success', {
        inputTokens: result.inputTokens,
        outputTokens: 0,
      });
      return result.order;
    } catch {
      // Transport and parse errors may contain credentials or untrusted text.
      await meter.finish(failureStatus(signal), { outputTokens: 0 });
      return;
    }
  }
}
