import { Inject, Injectable } from '@nestjs/common';
import { Prisma } from '@crm/database';
import { randomUUID } from 'node:crypto';
import { ApiException } from '../../common/errors/api.exception';
import { assertCurrentSession } from '../../common/tenancy/assert-current-session';
import type { TenantContext } from '../../common/tenancy/tenant-context';
import { resolveReadablePublishedObjectInTransaction } from '../objects/published-object-transaction';
import type { ResolvedObjectSchema } from '../objects/published-object.service';
import type {
  CreateImportJobDto,
  ImportJobControlDto,
  ImportJobPartDto,
  ImportJobResultDto,
} from './dto/import-job.dto';
import { inputHash } from './record-import';
import { importRecordBatch } from './record-import-command';
import {
  assertImportAccess,
  auditJob,
  checkVersion,
  invalid,
  jobsOf,
  rowsOf,
  summary,
  type Job,
} from './record-import-job';
import type {
  RecordsRepository,
  RecordsTransaction,
} from './records.repository';
import { RECORDS_REPOSITORY } from './records.service';

type Scope = { context: TenantContext; sessionId: string; code: string };

// Serialize new admissions per member before locking any job. Count in the
// next statement so a waiter sees the previous admission after it commits.
async function lockQuota(tx: Prisma.TransactionClient, c: TenantContext) {
  await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${'import-job:' + c.memberId},0))::text`;
}

function hasJobSlot(c: TenantContext) {
  return Prisma.sql`(SELECT count(*) FROM record_import_jobs WHERE ${jobsOf(c)} AND status IN ('STAGING','QUEUED','RUNNING','PAUSED') AND expires_at>now())<5`;
}

@Injectable()
export class RecordImportJobsService {
  constructor(
    @Inject(RECORDS_REPOSITORY) private readonly repository: RecordsRepository,
  ) {}

  private authorized<T>(
    { context, sessionId, code }: Scope,
    fn: (s: RecordsTransaction, r: ResolvedObjectSchema) => Promise<T>,
  ) {
    return this.repository.withTenantTransaction(context, async (s) => {
      const resolved = await resolveReadablePublishedObjectInTransaction(
        s.tx,
        context,
        code,
      );
      assertImportAccess(resolved);
      await assertCurrentSession(s.tx, context, sessionId);
      return fn(s, resolved);
    });
  }

  private async find(
    tx: Prisma.TransactionClient,
    c: TenantContext,
    objectId: string,
    id: string,
    lock = true,
  ) {
    const [job] = await tx.$queryRaw<Job[]>`
      SELECT * FROM record_import_jobs WHERE ${jobsOf(c)}
      AND object_id=${objectId}::uuid AND id=${id}::uuid AND expires_at>now() ${lock ? Prisma.sql`FOR UPDATE` : Prisma.empty}`;
    if (!job)
      throw new ApiException('RECORD_NOT_FOUND', 404, {
        message: '未找到任务，或任务已过期。',
      });
    return job;
  }

  list(scope: Scope) {
    return this.authorized(scope, async ({ tx }, r) =>
      (
        await tx.$queryRaw<Job[]>`
          SELECT * FROM record_import_jobs
          WHERE ${jobsOf(scope.context)} AND object_id=${r.schema.object.id}::uuid AND expires_at>now()
          ORDER BY (status IN ('QUEUED','RUNNING','PAUSED','STAGING')) DESC,created_at DESC,id DESC LIMIT 20`
      ).map(summary),
    );
  }

  create(scope: Scope, input: CreateImportJobDto) {
    const c = scope.context;
    return this.authorized(scope, async ({ tx }, r) => {
      if (input.publicationNumber !== r.schema.publication.number)
        invalid('业务表已发布新版本，请刷新后重新检查。');
      const object = r.schema.object.id;
      await lockQuota(tx, c);
      const [job] = await tx.$queryRaw<Job[]>`
        INSERT INTO record_import_jobs
        (tenant_id,user_id,member_id,actor_role,tenant_code,object_id,publication_id,id,batch_id,mapping,match_fields,total)
        SELECT ${c.tenantId}::uuid,${c.userId}::uuid,${c.memberId}::uuid,${c.role}::"MemberRole",${c.tenantCode},${object}::uuid,
        ${r.schema.publication.id}::uuid,${input.jobId}::uuid,${input.batchId}::uuid,${input.mapping}::text[],${input.matchFields}::text[],${input.total}
        WHERE ${hasJobSlot(c)}
        ON CONFLICT DO NOTHING RETURNING *`;
      if (job) return summary(job);
      const [existing] = await tx.$queryRaw<Job[]>`
        SELECT * FROM record_import_jobs WHERE ${jobsOf(c)}
        AND id=${input.jobId}::uuid AND batch_id=${input.batchId}::uuid AND object_id=${object}::uuid
        AND mapping=${input.mapping}::text[] AND match_fields=${input.matchFields}::text[] AND total=${input.total} AND expires_at>now()`;
      if (!existing)
        invalid('任务标识已占用或同时进行的任务已达 5 个，请检查后台任务。');
      checkVersion(existing, r, c);
      return summary(existing);
    });
  }

  stage(scope: Scope, id: string, part: ImportJobPartDto) {
    const c = scope.context;
    return this.authorized(scope, async (session, r) => {
      const { tx } = session;
      const job = await this.find(tx, c, r.schema.object.id, id);
      checkVersion(job, r, c);
      const hash = inputHash(part);
      if (part.part < job.parts) {
        const [receipt] = await tx.$queryRaw<{ part_hash: string }[]>`
          SELECT part_hash FROM record_import_job_rows
          WHERE ${rowsOf(c, id)} AND part=${part.part} LIMIT 1`;
        if (receipt?.part_hash !== hash)
          invalid('此批次内容已变化，请重新检查。');
        return summary(job);
      }
      const { rows, ownerMemberId, importToPool } = part;
      const bytes = Buffer.byteLength(JSON.stringify(part));
      if (
        job.status !== 'STAGING' ||
        part.part !== job.parts ||
        job.staged + rows.length > job.total ||
        rows.some((row) => row.rowNumber > 2147483647)
      )
        invalid('任务已提交或行号、批次顺序有误，请检查任务进度。');
      if (job.staged_bytes + bytes > 64 * 1024 * 1024)
        invalid('映射后数据超过 64 MiB，请拆分文件。');
      const excluded = rows.every(
        (row) => row.excluded && Object.keys(row.values).length === 0,
      );
      if (!excluded) {
        if (rows.some((row) => row.excluded)) invalid('已排除的行应单独提交。');
        const check = await importRecordBatch(
          session,
          c,
          r,
          {
            rows,
            ownerMemberId,
            importToPool,
            batchId: job.batch_id,
            matchFields: job.match_fields,
            dryRun: true,
            verifyReplay: true,
          },
          { requestId: job.id },
          () => new Date(),
          randomUUID,
        );
        if (check.failed)
          invalid('暂存时校验未通过，请重新检查文件、字段和负责人。');
      }
      const inserted = await tx.$executeRaw`
        INSERT INTO record_import_job_rows
        (tenant_id,user_id,job_id,row_number,part,part_hash,placement,payload,status,message)
        SELECT ${c.tenantId}::uuid,${c.userId}::uuid,${id}::uuid,x."rowNumber",${part.part},${hash},
        ${JSON.stringify({ ownerMemberId, importToPool })}::jsonb,CASE WHEN x.excluded IS NULL THEN x."values" END,
        coalesce(x.excluded,'PENDING'),CASE x.excluded WHEN 'SKIPPED' THEN '预检跳过或手动排除' WHEN 'FAILED' THEN '文件预检未通过' END
        FROM jsonb_to_recordset(${JSON.stringify(rows)}::jsonb) AS x("rowNumber" integer,"values" jsonb,excluded text)
        ON CONFLICT DO NOTHING`;
      if (inserted !== rows.length) invalid('源行号重复，请检查文件。');
      const [next] = await tx.$queryRaw<Job[]>`
        UPDATE record_import_jobs SET staged=staged+${inserted},parts=parts+1,
        expires_at=now()+interval '24 hours',staged_bytes=staged_bytes+${bytes},updated_at=now(),skipped=skipped+${rows.filter((x) => x.excluded === 'SKIPPED').length},
        failed=failed+${rows.filter((x) => x.excluded === 'FAILED').length}
        WHERE ${jobsOf(c)} AND id=${id}::uuid RETURNING *`;
      return summary(next);
    });
  }

  control(scope: Scope, id: string, { action }: ImportJobControlDto) {
    const c = scope.context;
    return this.authorized(scope, async ({ tx, store }, r) => {
      if (action === 'resume') await lockQuota(tx, c);
      const job = await this.find(tx, c, r.schema.object.id, id);
      const { status } = job;
      if (action === 'submit' && status !== 'STAGING') return summary(job);
      const running = status === 'QUEUED' || status === 'RUNNING';
      if (
        (action === 'pause' && status === 'PAUSED') ||
        (action === 'resume' && running) ||
        (action === 'cancel' && status === 'CANCELLED')
      )
        return summary(job);
      if (
        action === 'submit' &&
        (job.staged !== job.total || job.skipped + job.failed === job.total)
      )
        invalid('暂存尚未完成或没有可导入的行。');
      if (
        (action === 'pause' && !running) ||
        (action === 'resume' &&
          status !== 'PAUSED' &&
          !(status === 'FAILED' && job.retryable)) ||
        (action === 'cancel' &&
          (status === 'COMPLETED' || (status === 'FAILED' && !job.retryable)))
      )
        invalid('任务状态已变化，请刷新任务。');
      if (action === 'submit' || action === 'resume') {
        checkVersion(job, r, c);
        const keys = await tx.$queryRaw<
          { key: string }[]
        >`SELECT DISTINCT jsonb_object_keys(payload) AS key FROM record_import_job_rows WHERE ${rowsOf(c, id)} AND status='PENDING'`;
        assertImportAccess(
          r,
          keys.map((k) => k.key),
        );
      }
      const target =
        action === 'cancel'
          ? 'CANCELLED'
          : action === 'pause'
            ? 'PAUSED'
            : 'QUEUED';
      if (action === 'cancel')
        await tx.$executeRaw`UPDATE record_import_job_rows SET payload=NULL WHERE ${rowsOf(c, id)} AND payload IS NOT NULL`;
      const [updated] = await tx.$queryRaw<Job[]>`
        UPDATE record_import_jobs SET status=${target},message=NULL,retryable=false,
        token=NULL,lease_until=NULL,attempts=0,due_at=now(),updated_at=now(),
        expires_at=now()+CASE WHEN ${action}='cancel' THEN interval '7 days' ELSE interval '24 hours' END
        WHERE ${jobsOf(c)} AND id=${id}::uuid
          ${action === 'resume' && status === 'FAILED' ? Prisma.sql`AND ${hasJobSlot(c)}` : Prisma.empty}
        RETURNING *`;
      if (!updated)
        invalid('同时进行的任务已达 5 个，请先完成或取消其他任务。');
      await auditJob(store, c, updated, action, job);
      return summary(updated);
    });
  }

  results(scope: Scope, id: string) {
    const c = scope.context;
    return this.authorized(scope, async ({ tx }, r) => {
      const job = await this.find(tx, c, r.schema.object.id, id, false);
      if (job.staged !== job.total) invalid('暂存尚未完成。');
      const results = await tx.$queryRaw<
        Array<Omit<ImportJobResultDto, 'message'> & { message: string | null }>
      >`
        SELECT row_number AS "rowNumber",status,message FROM record_import_job_rows WHERE ${rowsOf(c, id)} ORDER BY row_number`;
      if (results.length !== job.total) invalid('结果不完整，请刷新任务。');
      await assertCurrentSession(tx, c, scope.sessionId);
      return results.map(({ rowNumber, status, message }) => ({
        rowNumber,
        status,
        ...(message ? { message } : {}),
      }));
    });
  }
}
