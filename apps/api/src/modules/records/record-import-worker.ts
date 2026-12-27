import { randomUUID } from 'node:crypto';
import type { Prisma } from '@crm/database';
import { ApiException } from '../../common/errors/api.exception';
import type { TenantContext } from '../../common/tenancy/tenant-context';
import type { DatabaseService } from '../../infrastructure/database/database.service';
import { resolveReadableObjectByIdInTransaction } from '../objects/published-object-transaction';
import {
  importRecordBatch,
  type ImportBatchInput,
} from './record-import-command';
import {
  assertImportAccess,
  auditJob,
  checkVersion,
  jobsOf,
  rowsOf,
  type Job,
} from './record-import-job';
import { lockMembers } from './record-ownership-locks';
import type { RecordsRepository } from './records.repository';
import type { RecordImportRowInput } from './records.service';

type Claim = TenantContext & { jobId: string; token: string };
type Pending = RecordImportRowInput & {
  part: number;
  placement: Pick<ImportBatchInput, 'ownerMemberId' | 'importToPool'>;
};
const attempts = 3;

// Polling owns a short lease. The transaction owns a row lock through commit.
// Neither a late callback nor the failure path may write through a newer lease.
async function held(tx: Prisma.TransactionClient, c: Claim) {
  const [job] = await tx.$queryRaw<Job[]>`
    SELECT * FROM record_import_jobs WHERE ${jobsOf(c)}
    AND id=${c.jobId}::uuid AND status='RUNNING' AND token=${c.token}::uuid
    AND lease_until>clock_timestamp() AND expires_at>clock_timestamp() FOR UPDATE`;
  return job;
}

export class RecordImportWorker {
  constructor(
    private readonly db: DatabaseService,
    private readonly repository: RecordsRepository,
  ) {}

  async runOnce() {
    const [claim] = await this.db.client.$queryRaw<
      Claim[]
    >`SELECT * FROM public.claim_record_import_job()`;
    if (!claim) return false;
    await this.processClaim(claim);
    return true;
  }

  async processClaim(c: Claim) {
    try {
      await this.repository.withTenantTransaction(c, async (session) => {
        const { tx, store } = session;
        const job = await held(tx, c);
        if (!job) return;
        if (job.attempts > attempts)
          throw new Error('Import lease retry limit');
        const pending = await tx.$queryRaw<Pending[]>`
          SELECT part,placement,row_number AS "rowNumber",payload AS "values"
          FROM record_import_job_rows WHERE ${rowsOf(c, job.id)} AND status='PENDING'
          AND part=(SELECT min(part) FROM record_import_job_rows WHERE ${rowsOf(c, job.id)} AND status='PENDING')
          ORDER BY row_number`;
        const batch = pending[0];
        if (!batch) throw new Error('Missing pending import rows');
        await lockMembers(tx, c, batch.placement.ownerMemberId ?? undefined);
        const r = await resolveReadableObjectByIdInTransaction(
          tx,
          c,
          job.object_id,
        );
        checkVersion(job, r, c);
        assertImportAccess(
          r,
          pending.flatMap((row) => Object.keys(row.values)),
        );
        const result = await importRecordBatch(
          session,
          c,
          r,
          {
            ...batch.placement,
            rows: pending,
            batchId: job.batch_id,
            verifyReplay: true,
            matchFields: job.match_fields,
          },
          { requestId: job.id },
          () => new Date(),
          randomUUID,
        );
        const outcomes = result.items.map(
          ({ rowNumber, status, reason, error }) => ({
            rowNumber,
            status,
            message: error?.message ?? reason,
          }),
        );
        const count = await tx.$executeRaw`
            UPDATE record_import_job_rows r SET status=x.status,payload=NULL,message=x.message
            FROM jsonb_to_recordset(${JSON.stringify(outcomes)}::jsonb) AS x("rowNumber" int,status text,message text)
            WHERE ${rowsOf(c, job.id)} AND r.row_number=x."rowNumber" AND r.status='PENDING'`;
        if (count !== pending.length) throw new Error('Incomplete batch');
        const done =
          job.created + job.skipped + job.failed + count === job.total;
        const [next] = await tx.$queryRaw<Job[]>`
          UPDATE record_import_jobs SET
          created=created+${result.created},skipped=skipped+${result.skipped ?? 0},failed=failed+${result.failed},
          status=${done ? 'COMPLETED' : 'QUEUED'},attempts=0,lease_until=NULL,token=NULL,message=NULL,
          due_at=clock_timestamp(),updated_at=clock_timestamp(),
          expires_at=clock_timestamp()+CASE WHEN ${done} THEN interval '7 days' ELSE interval '24 hours' END
          WHERE ${jobsOf(c)} AND id=${job.id}::uuid AND token=${c.token}::uuid AND lease_until>clock_timestamp() RETURNING *`;
        if (!next) throw new Error('Import lease lost');
        await auditJob(store, c, next, done ? 'completed' : 'batch', job);
      });
    } catch (error) {
      await this.failure(c, error);
    }
  }

  private failure(c: Claim, error: unknown) {
    return this.repository.withTenantTransaction(c, async ({ tx, store }) => {
      const job = await held(tx, c);
      if (!job) return;
      const blocked = error instanceof ApiException && error.getStatus() < 500;
      const retry = !blocked && job.attempts < attempts;
      const message = blocked
        ? '权限、负责人或业务配置已变化，请重新预检剩余行。'
        : retry
          ? '本批未提交，正在自动重试。'
          : '本批多次未能提交，可从上次进度重试。';
      if (blocked)
        await tx.$executeRaw`UPDATE record_import_job_rows SET payload=NULL WHERE ${rowsOf(c, job.id)} AND payload IS NOT NULL`;
      const [updated] = await tx.$queryRaw<Job[]>`
        UPDATE record_import_jobs SET status=${retry ? 'QUEUED' : 'FAILED'},
        updated_at=clock_timestamp(),due_at=clock_timestamp()+make_interval(secs=>power(2,attempts)),
        lease_until=NULL,token=NULL,message=${message},retryable=${!blocked && !retry}
        WHERE ${jobsOf(c)} AND id=${job.id}::uuid AND token=${c.token}::uuid RETURNING *`;
      await auditJob(store, c, updated, retry ? 'retry' : 'failed', job);
    });
  }
}
