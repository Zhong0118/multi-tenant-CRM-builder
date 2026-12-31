import {
  Injectable,
  Logger,
  type OnModuleDestroy,
  type OnModuleInit,
} from '@nestjs/common';
import { ApiException } from '../../../common/errors/api.exception';
import { inRecoveryMode } from '../../../config/recovery-mode';
import { DatabaseContextRunner } from '../../../infrastructure/database/context-runner';
import { TelephonyLine } from './telephony-line';
import { TELEPHONY_SYSTEM_USER, TelephonyService } from './telephony.service';

@Injectable()
export class TelephonyReconciliationScheduler
  implements OnModuleInit, OnModuleDestroy
{
  private readonly logger = new Logger(TelephonyReconciliationScheduler.name);
  private timer?: ReturnType<typeof setInterval>;
  private running = false;

  constructor(
    private readonly runner: DatabaseContextRunner,
    private readonly line: TelephonyLine,
    private readonly telephony: TelephonyService,
  ) {}

  onModuleInit() {
    if (
      inRecoveryMode() ||
      !this.line.liveEnabled() ||
      process.env.NODE_ENV === 'test'
    )
      return;
    this.timer = setInterval(() => void this.sweep(), 60_000);
    this.timer.unref();
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
  }

  async sweep() {
    if (this.running || inRecoveryMode() || !this.line.liveEnabled()) return;
    this.running = true;
    try {
      const due = await this.runner.withUser(
        TELEPHONY_SYSTEM_USER,
        (tx) =>
          tx.$queryRaw<Array<{ tenant_id: string; call_id: string }>>`
          SELECT tenant_id, call_id FROM public.claim_telephony_reconciliation()`,
      );
      // Sequential, at most ten requests per sweep. No phone numbers or supplier
      // errors in logs. A missing final detail is normal during a long call.
      for (const row of due) {
        try {
          await this.telephony.reconcileScheduledCall(
            row.tenant_id,
            row.call_id,
          );
        } catch (error) {
          if (
            error instanceof ApiException &&
            (error.getStatus() === 429 ||
              error.fieldErrors.call?.includes('TELEPHONY_DETAIL_PENDING'))
          )
            continue;
          this.logger.warn('Telephony reconciliation could not verify a call');
        }
      }
    } catch {
      this.logger.error('Telephony reconciliation sweep failed');
    } finally {
      this.running = false;
    }
  }
}
