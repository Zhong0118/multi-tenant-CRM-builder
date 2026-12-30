import { Prisma } from '@crm/database';
import type { TenantContext } from '../../common/tenancy/tenant-context';
import type { DatabaseService } from '../../infrastructure/database/database.service';

type Tx = Prisma.TransactionClient;
export const kinds = ['FILE_PARSE', 'KNOWLEDGE_EMBED', 'FILE_OCR'] as const;
export type Kind = (typeof kinds)[number];
export type Claim = Required<TenantContext> & {
  jobId: string;
  token: string;
  kind: Kind;
  attempts: number;
};
export interface JobInput {
  kind: Kind;
  dedupeKey: string;
  resourceId?: string;
  sourceId?: string;
  entryId?: string;
  inputRevision: string;
  modelKey?: string;
  grantId?: string;
  consentEpoch?: string;
  payloadMeta?: { pageFrom: number; pageTo: number };
  maxAttempts?: number;
}

const summary = Prisma.sql`id,kind,status,attempts,retryable,last_error_code AS "lastErrorCode",
  cancel_requested_at AS "cancelRequestedAt",updated_at AS "updatedAt",finished_at AS "finishedAt"`;
type Row = Prisma.BackgroundJobGetPayload<true>;
type Summary = Pick<
  Row,
  | 'id'
  | 'kind'
  | 'status'
  | 'attempts'
  | 'retryable'
  | 'lastErrorCode'
  | 'cancelRequestedAt'
  | 'updatedAt'
  | 'finishedAt'
>;
export type JobData = Pick<
  Row,
  | 'resourceId'
  | 'sourceId'
  | 'entryId'
  | 'inputRevision'
  | 'modelKey'
  | 'grantId'
  | 'consentEpoch'
  | 'payloadMeta'
>;

const held = (c: Claim) => Prisma.sql`
  id=${c.jobId}::uuid AND tenant_id=${c.tenantId}::uuid AND user_id=${c.userId}::uuid
  AND lease_token=${c.token}::uuid AND status='RUNNING' AND lease_until>clock_timestamp()`;

export class BackgroundJobsRepository {
  constructor(private readonly database: DatabaseService) {}

  static async enqueue(tx: Tx, c: TenantContext, input: JobInput) {
    if (!c.sessionCreatedAt) throw new Error('Missing original session');
    // A no-op conflict update also returns a concurrent winner under READ COMMITTED.
    const [job] = await tx.$queryRaw<Summary[]>`
      INSERT INTO background_jobs (tenant_id,tenant_code,user_id,member_id,actor_role,session_created_at,
        kind,resource_id,source_id,entry_id,input_revision,model_key,grant_id,consent_epoch,payload_meta,dedupe_key,max_attempts)
      VALUES (${c.tenantId}::uuid,${c.tenantCode},${c.userId}::uuid,${c.memberId}::uuid,${c.role}::"MemberRole",${c.sessionCreatedAt},
        ${input.kind},${input.resourceId ?? null}::uuid,${input.sourceId ?? null}::uuid,${input.entryId ?? null}::uuid,
        ${input.inputRevision},${input.modelKey ?? null},${input.grantId ?? null}::uuid,${input.consentEpoch ?? null}::uuid,
        ${JSON.stringify(input.payloadMeta ?? {})}::jsonb,${input.dedupeKey},${input.maxAttempts ?? 3}::int)
      ON CONFLICT (tenant_id,user_id,kind,dedupe_key) WHERE status IN ('QUEUED','RUNNING','PAUSED')
      DO UPDATE SET updated_at=background_jobs.updated_at RETURNING ${summary}`;
    return job;
  }

  async status(tx: Tx, id: string) {
    const [job] = await tx.$queryRaw<
      Summary[]
    >`SELECT ${summary} FROM background_jobs WHERE id=${id}::uuid`;
    return job ?? null;
  }

  async requestCancel(tx: Tx, id: string) {
    return (
      (await tx.$executeRaw`
      UPDATE background_jobs SET cancel_requested_at=clock_timestamp(),updated_at=clock_timestamp(),retryable=false,
        status=CASE WHEN status='RUNNING' THEN status ELSE 'CANCELLED' END,
        finished_at=CASE WHEN status<>'RUNNING' THEN clock_timestamp() END,
        expires_at=CASE WHEN status<>'RUNNING' THEN clock_timestamp()+interval '7 days' END
      WHERE id=${id}::uuid AND status IN ('QUEUED','PAUSED','RUNNING') AND cancel_requested_at IS NULL`) ===
      1
    );
  }

  async resume(tx: Tx, id: string) {
    return (
      (await tx.$executeRaw`UPDATE background_jobs SET status='QUEUED',attempts=0,
      due_at=clock_timestamp(),updated_at=clock_timestamp(),last_error_code=NULL,retryable=false
      WHERE id=${id}::uuid AND status='PAUSED'`) === 1
    );
  }

  async claim(allowed: Kind[]): Promise<Claim | undefined> {
    if (!allowed.length) return;
    const [claim] = await this.database.client.$queryRaw<Claim[]>`
      SELECT * FROM public.claim_background_job(${allowed}::text[])`;
    return claim;
  }

  async readInput(tx: Tx, c: Claim): Promise<JobData | undefined> {
    const [data] = await tx.$queryRaw<JobData[]>`
      SELECT resource_id AS "resourceId",source_id AS "sourceId",entry_id AS "entryId",
        input_revision AS "inputRevision",model_key AS "modelKey",grant_id AS "grantId",
        consent_epoch AS "consentEpoch",payload_meta AS "payloadMeta"
      FROM background_jobs WHERE ${held(c)} AND cancel_requested_at IS NULL`;
    return data;
  }

  async lockLease(tx: Tx, c: Claim) {
    const [row] = await tx.$queryRaw<unknown[]>`SELECT 1 FROM background_jobs
      WHERE ${held(c)} AND cancel_requested_at IS NULL FOR UPDATE`;
    return Boolean(row);
  }

  async renewLease(tx: Tx, c: Claim) {
    return (
      (await tx.$executeRaw`UPDATE background_jobs SET lease_until=clock_timestamp()+interval '90 seconds',
      updated_at=clock_timestamp() WHERE ${held(c)} AND cancel_requested_at IS NULL`) ===
      1
    );
  }

  // A busy slot refunds only this claim. A saved batch resets consecutive failures.
  async defer(tx: Tx, c: Claim, progress = false) {
    return (
      (await tx.$executeRaw`UPDATE background_jobs SET status='QUEUED',
      attempts=CASE WHEN ${progress} THEN 0 ELSE attempts-1 END,
      due_at=clock_timestamp()+interval '5 seconds',lease_token=NULL,lease_until=NULL,
      last_error_code=NULL,retryable=false,updated_at=clock_timestamp()
      WHERE ${held(c)} AND cancel_requested_at IS NULL`) === 1
    );
  }

  async transition(
    tx: Tx,
    c: Claim,
    next: 'SUCCEEDED' | 'CANCELLED' | 'FAILED' | 'QUEUED' | 'PAUSED',
    code: string | null,
  ) {
    const retry = next === 'QUEUED';
    const terminal = next !== 'PAUSED' && !retry;
    const cancelled = next === 'CANCELLED';
    return (
      (await tx.$executeRaw`
      UPDATE background_jobs SET
        status=CASE WHEN ${retry} AND attempts>=max_attempts THEN 'FAILED' ELSE ${next} END,
        due_at=CASE WHEN ${retry} THEN clock_timestamp()+make_interval(secs=>power(2,least(attempts,8))) ELSE due_at END,
        finished_at=CASE WHEN ${terminal} OR (${retry} AND attempts>=max_attempts) THEN clock_timestamp() END,
        expires_at=CASE WHEN ${terminal} OR (${retry} AND attempts>=max_attempts) THEN clock_timestamp()+interval '7 days' END,
        lease_token=NULL,lease_until=NULL,updated_at=clock_timestamp(),last_error_code=${code},
        retryable=${retry} AND attempts<max_attempts
      WHERE ${held(c)} AND (cancel_requested_at IS NOT NULL)=${cancelled}`) ===
      1
    );
  }
}
