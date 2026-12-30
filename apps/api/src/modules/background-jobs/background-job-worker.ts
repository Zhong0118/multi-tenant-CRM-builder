import type { Prisma } from '@crm/database';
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
  | {
      action: 'batch';
      commit: (tx: Prisma.TransactionClient) => Promise<boolean>;
    }
  | { action: 'defer' }
  | { action: 'complete'; commit?: Commit; failure?: string }
  | { action: 'pause' | 'fail' | 'requeue'; code: string };
export type Handler = (
  claim: Claim,
  data: JobData,
  signal: AbortSignal,
) => Promise<Outcome>;
export type PreparedHandler = {
  recheck?: (
    tx: Prisma.TransactionClient,
    claim: Claim,
    data: JobData,
  ) => Promise<unknown>;
  prepare: (
    tx: Prisma.TransactionClient,
    claim: Claim,
    data: JobData,
  ) => Promise<(signal: AbortSignal) => Promise<Outcome>>;
};
export type Handlers = Partial<Record<Kind, Handler | PreparedHandler>>;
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
        await sleep(
          typeof this.handlers[c.kind] === 'object' ? 1000 : 20000,
          undefined,
          { signal },
        );
        if (signal.aborted) return;
        const handler = this.handlers[c.kind];
        if (typeof handler === 'object' && handler.recheck) {
          try {
            if (!(await this.jobs.prepare(c, handler.recheck))) {
              controller.abort();
              return;
            }
          } catch (error) {
            controller.abort();
            if (error instanceof ApiException && error.getStatus() < 500) {
              await this.jobs.fail(c, 'ACCESS_DENIED');
              return;
            }
            throw error;
          }
        }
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
          const handler = this.handlers[c.kind]!;
          if (typeof handler !== 'function') {
            const run = await this.jobs.prepare(c, handler.prepare);
            signal.throwIfAborted();
            return run ? run(signal) : { action: 'fail', code: 'LEASE_LOST' };
          }
          const data = await this.jobs.prepare(c);
          signal.throwIfAborted();
          if (!data) return { action: 'fail', code: 'LEASE_LOST' };
          return handler(c, data, signal);
        });
        if (!signal.aborted) {
          accepted =
            result.action === 'batch'
              ? await this.jobs.batch(c, result.commit)
              : result.action === 'defer'
                ? await this.jobs.defer(c)
                : result.action === 'complete'
                  ? await this.jobs.complete(c, result.commit, result.failure)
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
