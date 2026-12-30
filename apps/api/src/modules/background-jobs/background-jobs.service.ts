import type { Prisma } from '@crm/database';
import type { TenantContext } from '../../common/tenancy/tenant-context';
import { DatabaseContextRunner } from '../../infrastructure/database/context-runner';
import { DatabaseService } from '../../infrastructure/database/database.service';
import { lockRuntimeObjectConfiguration } from '../objects/object-configuration-lock';
import { lockMembers } from '../records/record-ownership-locks';
import {
  BackgroundJobsRepository,
  type Claim,
  type JobInput,
  type JobData,
  type Kind,
} from './background-jobs.repository';

type Tx = Prisma.TransactionClient;
export type Commit = (tx: Tx) => Promise<void>;

export class BackgroundJobsService {
  private readonly runner: DatabaseContextRunner;
  private readonly jobs: BackgroundJobsRepository;

  constructor(db: DatabaseService) {
    this.runner = new DatabaseContextRunner(db);
    this.jobs = new BackgroundJobsRepository(db);
  }

  readonly enqueue = BackgroundJobsService.enqueue;

  static enqueue(this: void, tx: Tx, ctx: TenantContext, input: JobInput) {
    return BackgroundJobsRepository.enqueue(tx, ctx, input);
  }

  status(ctx: TenantContext, id: string) {
    return this.runner.withTenant(ctx, (tx) => this.jobs.status(tx, id));
  }

  requestCancel(ctx: TenantContext, id: string) {
    return this.runner.withTenant(ctx, (tx) => this.jobs.requestCancel(tx, id));
  }

  resume(ctx: TenantContext, id: string) {
    return this.runner.withTenant(ctx, (tx) => this.jobs.resume(tx, id));
  }

  claim(allowed: Kind[]) {
    return this.jobs.claim(allowed);
  }

  lockLease(tx: Tx, c: Claim) {
    return this.jobs.lockLease(tx, c);
  }

  renewLease(c: Claim) {
    return this.runner.withTenant(c, (tx) => this.jobs.renewLease(tx, c));
  }

  prepare(c: Claim): Promise<JobData | undefined>;
  prepare<T>(
    c: Claim,
    load: (tx: Tx, c: Claim, data: JobData) => Promise<T>,
  ): Promise<T | undefined>;
  async prepare<T>(
    c: Claim,
    load?: (tx: Tx, c: Claim, data: JobData) => Promise<T>,
  ) {
    return this.runner.withTenant(c, async (tx) => {
      if (c.kind === 'FILE_PARSE' || c.kind === 'KNOWLEDGE_EMBED')
        await lockRuntimeObjectConfiguration(tx, c.tenantId);
      await lockMembers(tx, c);
      const data = await this.jobs.readInput(tx, c);
      return data && load ? load(tx, c, data) : data;
    });
  }

  complete(c: Claim, commit?: Commit, failure?: string) {
    return this.runner.withTenant(c, async (tx) => {
      if (c.kind === 'FILE_PARSE' || c.kind === 'KNOWLEDGE_EMBED')
        await lockRuntimeObjectConfiguration(tx, c.tenantId);
      await lockMembers(tx, c);
      // The fenced update locks the job through the domain write. Any error rolls both back.
      if (
        !(await this.jobs.transition(
          tx,
          c,
          failure ? 'FAILED' : 'SUCCEEDED',
          failure ?? null,
        ))
      )
        return false;
      await commit?.(tx);
      return true;
    });
  }

  defer(c: Claim) {
    return this.runner.withTenant(c, (tx) => this.jobs.defer(tx, c));
  }

  async batch(c: Claim, commit: (tx: Tx) => Promise<boolean>) {
    // Take source locks before the job, matching deletion/transfer. Losing the
    // lease at any point must roll back both the vectors and the audit.
    return this.prepare(c, async (tx) => {
      const ready = await commit(tx);
      const accepted = ready
        ? await this.jobs.transition(tx, c, 'SUCCEEDED', null)
        : await this.jobs.defer(tx, c, true);
      if (!accepted) throw new Error('Lost batch lease');
      return true;
    }).then(Boolean);
  }

  requeue(c: Claim, code: string) {
    return this.runner.withTenant(c, (tx) =>
      this.jobs.transition(tx, c, 'QUEUED', code),
    );
  }

  pause(c: Claim, code: string) {
    return this.runner.withTenant(c, (tx) =>
      this.jobs.transition(tx, c, 'PAUSED', code),
    );
  }

  fail(c: Claim, code: string) {
    return this.runner.withTenant(c, (tx) =>
      this.jobs.transition(tx, c, 'FAILED', code),
    );
  }

  cancel(c: Claim) {
    return this.runner.withTenant(c, (tx) =>
      this.jobs.transition(tx, c, 'CANCELLED', null),
    );
  }
}
