import type { TenantContext } from '../../../common/tenancy/tenant-context';
import { ApiException } from '../../../common/errors/api.exception';
import type { CallRateLimiter } from '../../../infrastructure/rate-limit/rate-limiter';
import type { AiLedgerService } from './ai-ledger.service';
import type { ModelConfigurationStore } from './model-configuration.store';
import { failureStatus, ModelMeter } from './model-meter';
import type { RuntimeModelSnapshot } from './model-runtime';
import { runtime } from './model-runtime.loader';

export type VisionIdentity = Pick<
  RuntimeModelSnapshot,
  'providerId' | 'provider' | 'revisionId' | 'assignmentVersion' | 'model'
>;

export class DocumentOcrService {
  constructor(
    private readonly models: ModelConfigurationStore,
    private readonly ledger: AiLedgerService,
    private readonly limiter: CallRateLimiter,
  ) {}

  async transcribe(
    ctx: TenantContext,
    expected: VisionIdentity,
    image: Buffer,
    beforeSend: () => Promise<void>,
    stop: AbortSignal,
  ) {
    const s = await this.models.resolve(ctx, 'vision');
    if (
      !s ||
      s.purpose !== 'vision' ||
      s.providerId !== expected.providerId ||
      s.revisionId !== expected.revisionId ||
      s.assignmentVersion !== expected.assignmentVersion ||
      s.model !== expected.model
    )
      throw new ApiException('AI_PROVIDER_UNAVAILABLE', 503);
    const {
      providerId,
      revisionId,
      assignmentVersion,
      inputPrice,
      outputPrice,
      currency,
    } = s;
    const meter = new ModelMeter(
      this.ledger,
      this.limiter,
      ctx,
      'document_ocr',
      s.provider,
      s.model,
      {
        configSource: 'platform',
        purpose: 'vision',
        providerId,
        revisionId,
        assignmentVersion,
        inputPrice,
        outputPrice,
        currency,
      },
    );
    const signal = AbortSignal.any([stop, AbortSignal.timeout(45000)]);
    let denied = false;
    meter.onSend = async () => {
      try {
        await beforeSend();
        signal.throwIfAborted();
      } catch (error) {
        denied = true;
        throw error;
      }
    };
    try {
      const { text, complete, usage } = await runtime().transcribeDocument(
        s,
        meter,
        image,
        signal,
      );
      await meter.finish(complete ? 'success' : 'failed', {
        inputTokens: usage.inputTokens,
        outputTokens: usage.outputTokens,
      });
      if (!complete) throw new ApiException('VALIDATION_FAILED', 400);
      return text;
    } catch (error) {
      await meter.finish(failureStatus(signal));
      if (meter.denial) throw meter.denial;
      if (meter.rateLimited) throw new ApiException('RATE_LIMITED', 429);
      if (denied) throw new ApiException('OBJECT_ACTION_FORBIDDEN', 403);
      if (error instanceof ApiException) throw error;
      throw new ApiException('AI_PROVIDER_UNAVAILABLE', 503);
    }
  }
}
