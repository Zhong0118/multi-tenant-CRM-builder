import type { Prisma } from '@crm/database';
import type { TenantContext } from '../../common/tenancy/tenant-context';
import { BackgroundJobsService } from '../background-jobs/background-jobs.service';
import { initialParseStatus } from './attachment-policy';
import { fileTextEnabled } from './file-text';

export const parserRevision = 'office-1';

export async function enqueueParse(
  tx: Prisma.TransactionClient,
  c: TenantContext,
  resourceId: string,
  sourceId: string,
  filename: string,
) {
  if (fileTextEnabled() && initialParseStatus(filename) === 'PENDING')
    await BackgroundJobsService.enqueue(tx, c, {
      kind: 'FILE_PARSE',
      resourceId,
      sourceId,
      inputRevision: parserRevision,
      dedupeKey: sourceId + ':' + parserRevision,
    });
}
