import type { Prisma } from '@crm/database';
import { ApiException } from '../../common/errors/api.exception';
import type { TenantContext } from '../../common/tenancy/tenant-context';
import type { VisionIdentity } from '../ai/governance/document-ocr.service';
import { fileTextEnabled } from '../attachments/file-text';
import { visionRevision } from '../attachments/vision-parser';
import { BackgroundJobsService } from '../background-jobs/background-jobs.service';
import { hash } from './embedding-queue';
import { textVersion } from './file-version-access';
import type {
  FileIndexControlDto,
  FileOcrStatusDto,
  FileVersionDto,
} from './files.dto';
import { changed } from './vector-index';

type Tx = Prisma.TransactionClient;
const active = ['RUNNING', 'QUEUED', 'PAUSED'];

export async function ocrConfig(tx: Tx, c: TenantContext, v: FileVersionDto) {
  if (
    !fileTextEnabled() ||
    process.env.FILE_OCR_ENABLED !== 'true' ||
    v.parseQueued ||
    !(
      /\.(jpe?g|png|webp)$/i.test(v.filename) ||
      (/\.pdf$/i.test(v.filename) &&
        (v.parserRevision === visionRevision ||
          (v.parseStatus === 'FAILED' &&
            v.parseError?.startsWith('未发现文字层'))))
    )
  )
    return;
  const [model] = await tx.$queryRaw<(VisionIdentity & { plan: string })[]>`
    SELECT i.*,c.plan_id AS plan FROM document_ocr_identity(${c.tenantId}::uuid,${c.memberId}::uuid) i
    JOIN tenant_ai_configs c ON c.tenant_id=${c.tenantId}::uuid
    WHERE ai_feature_gate(c.tenant_id,${c.memberId}::uuid,'document_ocr') IS NULL`;
  if (!model) return;
  const modelKey = hash(
    visionRevision,
    v.id,
    model.providerId,
    model.revisionId,
    model.assignmentVersion,
    model.model,
    model.plan,
  );
  return { model, modelKey };
}

export async function fileOcr(
  tx: Tx,
  c: TenantContext,
  id: string,
  sourceId: string,
  command?: string | FileIndexControlDto,
): Promise<FileOcrStatusDto> {
  const { version } = await textVersion(tx, c, id, sourceId, 'parse');
  const access = await ocrConfig(tx, c, version);
  const where = {
    tenantId: c.tenantId,
    userId: c.userId,
    kind: 'FILE_OCR',
    resourceId: id,
    sourceId,
  };
  if (typeof command === 'string') {
    if (!access) throw new ApiException('OBJECT_ACTION_FORBIDDEN', 403);
    if (command !== access.modelKey) throw changed();
    await BackgroundJobsService.enqueue(tx, c, {
      kind: 'FILE_OCR',
      resourceId: id,
      sourceId,
      inputRevision: visionRevision,
      modelKey: command,
      grantId: access.model.plan,
      dedupeKey: sourceId,
    });
  } else if (command) {
    const resume = command.action === 'resume';
    const cancel = command.action === 'cancel';
    if (resume && !access) throw changed();
    const now = new Date();
    const { count } = await tx.backgroundJob.updateMany({
      where: {
        ...where,
        id: command.jobId,
        status: {
          in: cancel ? active : resume ? ['PAUSED'] : ['QUEUED', 'RUNNING'],
        },
        modelKey: resume ? access?.modelKey : undefined,
      },
      data: {
        status: cancel ? 'CANCELLED' : resume ? 'QUEUED' : 'PAUSED',
        leaseToken: null,
        leaseUntil: null,
        attempts: 0,
        updatedAt: now,
        lastErrorCode: null,
        retryable: false,
        dueAt: now,
        ...(cancel
          ? {
              cancelRequestedAt: now,
              finishedAt: now,
              expiresAt: new Date(now.getTime() + 7 * 86400000),
            }
          : {}),
      },
    });
    if (!count) throw changed();
  }
  const job = await tx.backgroundJob.findFirst({
    where,
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
  });
  return {
    config: access && {
      provider: access.model.provider,
      model: access.model.model,
      modelKey: access.modelKey,
    },
    jobId: job?.id,
    jobStatus: job?.status,
    errorCode: job?.lastErrorCode ?? undefined,
    total: job?.ocrTotal ?? 0,
    completed: job?.ocrCompleted ?? 0,
  };
}
