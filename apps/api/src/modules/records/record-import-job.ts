import { Prisma } from '@crm/database';
import { ApiException } from '../../common/errors/api.exception';
import type { TenantContext } from '../../common/tenancy/tenant-context';
import { recordTransferActions } from '../objects/effective-access';
import type { ResolvedObjectSchema } from '../objects/published-object.service';
import type { ImportJobDto } from './dto/import-job.dto';
import type { RecordsStore } from './records.repository';

export type Job = Pick<
  ImportJobDto,
  | 'id'
  | 'status'
  | 'total'
  | 'staged'
  | 'created'
  | 'skipped'
  | 'failed'
  | 'retryable'
> & {
  object_id: string;
  publication_id: string;
  actor_role: TenantContext['role'];
  created_at: Date;
  updated_at: Date;
  batch_id: string;
  match_fields: string[];
  message: string | null;
  staged_bytes: number;
  parts: number;
  attempts: number;
};

export function summary(job: Job): ImportJobDto {
  const { id, status, total, staged, created, skipped, failed, retryable } =
    job;
  return {
    id,
    status,
    total,
    staged,
    created,
    skipped,
    failed,
    retryable,
    createdAt: job.created_at.toISOString(),
    updatedAt: job.updated_at.toISOString(),
    ...(job.message ? { message: job.message } : {}),
  };
}

export function invalid(message: string): never {
  throw new ApiException('RECORD_IMPORT_INVALID', 409, { message });
}

export function assertImportAccess(
  resolved: ResolvedObjectSchema,
  fields: string[] = [],
) {
  if (
    !recordTransferActions(resolved.access).canImport ||
    fields.some(
      (key) => !['EDIT', 'CREATE_ONLY'].includes(resolved.access.fields[key]),
    )
  )
    throw new ApiException('OBJECT_ACTION_FORBIDDEN', 403);
}

export function checkVersion(
  job: Job,
  resolved: ResolvedObjectSchema,
  context: TenantContext,
) {
  if (
    job.publication_id !== resolved.schema.publication.id ||
    job.object_id !== resolved.schema.object.id ||
    job.actor_role !== context.role
  )
    invalid('业务表版本或身份已变化，请重新选择文件并检查。');
}

// A client may only mutate its own job, even when another member is an administrator.
export function jobsOf(c: TenantContext) {
  return Prisma.sql`tenant_id=${c.tenantId}::uuid AND user_id=${c.userId}::uuid AND member_id=${c.memberId}::uuid`;
}
export function rowsOf(c: TenantContext, id: string) {
  return Prisma.sql`tenant_id=${c.tenantId}::uuid AND user_id=${c.userId}::uuid AND job_id=${id}::uuid`;
}

export async function auditJob(
  store: RecordsStore,
  c: TenantContext,
  job: Job,
  action:
    | 'submit'
    | 'pause'
    | 'resume'
    | 'cancel'
    | 'retry'
    | 'failed'
    | 'batch'
    | 'completed',
  previous: Job,
) {
  const snapshot = (state: Job) => ({
    objectId: state.object_id,
    publicationId: state.publication_id,
    total: state.total,
    created: state.created,
    skipped: state.skipped,
    failed: state.failed,
    status: state.status,
  });
  await store.appendAudit({
    tenantId: c.tenantId,
    actorId: c.userId,
    actorType: 'USER',
    action: 'record.import_' + action,
    resourceType: 'record_import_job',
    resourceId: job.id,
    requestId: job.id,
    before: snapshot(previous),
    after: snapshot(job),
  });
}
