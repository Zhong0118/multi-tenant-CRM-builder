import { setTimeout as sleep } from 'node:timers/promises';
import { ApiException } from '../../common/errors/api.exception';
import { pollWorker } from '../../import-worker-runtime';
import {
  kinds,
  type Claim,
  type JobData,
  type Kind,
} from './background-jobs.repository';
import type { BackgroundJobsService, Commit } from './background-jobs.service';

type Outcome =
  | { action: 'complete'; commit?: Commit }
  | { action: 'pause' | 'fail' | 'requeue'; code: string };
export type Handler = (
  claim: Claim,
  data: JobData,
  signal: AbortSignal,
) => Promise<Outcome>;
export type Handlers = Partial<Record<Kind, Handler>>;
// Future replicas can share a tenant admission limit around this callback.
type TenantSlot = (
  tenantId: string,
  work: () => Promise<Outcome>,
) => Promise<Outcome>;

export class BackgroundJobWorker {
  private readonly allowed: Kind[];

  constructor(
    private readonly jobs: BackgroundJobsService,
    private readonly handlers: Handlers,
    private readonly heartbeat: () => Promise<void>,
    private readonly withTenantSlot: TenantSlot = (_, work) => work(),
  ) {
    this.allowed = kinds.filter((kind) => handlers[kind]);
  }

  run(stop: AbortSignal) {
    if (!this.allowed.length)
      throw new Error('No background handlers registered');
    return pollWorker(
      () => this.runOnce(stop),
      stop,
      (retryMs) => console.error({ event: 'background.poll_failed', retryMs }),
    );
  }

  async runOnce(stop: AbortSignal) {
    if (stop.aborted || !this.allowed.length) return false;
    const claim = await this.jobs.claim(this.allowed);
    await this.heartbeat();
    if (!claim) return false;
    const controller = new AbortController();
    const signal = AbortSignal.any([stop, controller.signal]);
    const timer = new AbortController();
    const renewing = this.renew(
      claim,
      controller,
      AbortSignal.any([signal, timer.signal]),
    );
    try {
      await this.process(claim, signal);
    } finally {
      timer.abort();
      await renewing;
    }
    return true;
  }

  private async renew(
    c: Claim,
    controller: AbortController,
    signal: AbortSignal,
  ) {
    try {
      while (!signal.aborted) {
        await sleep(20000, undefined, { signal });
        if (signal.aborted) return;
        if (!(await this.jobs.renewLease(c))) {
          controller.abort();
          return;
        }
        await this.heartbeat();
      }
    } catch {
      if (signal.aborted) return;
      controller.abort();
      console.error({
        event: 'background.renew_failed',
        jobId: c.jobId,
        kind: c.kind,
      });
    }
  }

  private async process(c: Claim, signal: AbortSignal) {
    let accepted = false;
    try {
      if (!signal.aborted) {
        const result = await this.withTenantSlot(c.tenantId, async () => {
          const data = await this.jobs.prepare(c);
          signal.throwIfAborted();
          if (!data) return { action: 'fail', code: 'LEASE_LOST' };
          return this.handlers[c.kind]!(c, data, signal);
        });
        if (!signal.aborted) {
          accepted =
            result.action === 'complete'
              ? await this.jobs.complete(c, result.commit)
              : await this.jobs[result.action](c, result.code);
        }
      }
    } catch (error) {
      if (!signal.aborted) {
        console.warn({
          event: 'background.attempt_failed',
          jobId: c.jobId,
          kind: c.kind,
          attempt: c.attempts,
        });
        accepted =
          error instanceof ApiException && error.getStatus() < 500
            ? await this.jobs.fail(c, 'ACCESS_DENIED')
            : await this.jobs.requeue(c, 'HANDLER_FAILED');
      }
    }
    // Cancellation may have committed just before the final write. Only the
    // current lease with an actual request can acknowledge it, even on abort.
    if (!accepted) await this.jobs.cancel(c);
  }
}
