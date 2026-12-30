import type { Prisma } from '@crm/database';
import { ApiException } from '../../common/errors/api.exception';
import type { DocumentOcrService } from '../ai/governance/document-ocr.service';
import { VisionParser, visionRevision } from '../attachments/vision-parser';
import type {
  Claim,
  JobData,
} from '../background-jobs/background-jobs.repository';
import type { PreparedHandler } from '../background-jobs/background-job-worker';
import type { BackgroundJobsService } from '../background-jobs/background-jobs.service';
import { ocrConfig } from './file-ocr';
import { prepareDocument } from './file-parse';
import { textVersion } from './file-version-access';
import { changed } from './vector-index';

export function ocrHandler(
  jobs: BackgroundJobsService,
  service: DocumentOcrService,
): PreparedHandler {
  async function recheck(
    tx: Prisma.TransactionClient,
    c: Claim,
    { resourceId: id, sourceId, inputRevision, modelKey }: JobData,
  ) {
    if (!id || !sourceId || inputRevision !== visionRevision || !modelKey)
      throw changed();

    const { version } = await textVersion(tx, c, id, sourceId, 'parse');
    const access = await ocrConfig(tx, c, version);
    if (access?.modelKey !== modelKey || !(await jobs.lockLease(tx, c)))
      throw changed();
    return access.model;
  }
  return {
    recheck,
    async prepare(tx, c, data) {
      const { resourceId: id, sourceId } = data;
      if (!id || !sourceId) throw changed();
      const verify = (tx: Prisma.TransactionClient) => recheck(tx, c, data);
      const model = await verify(tx);
      const original = await prepareDocument(tx, c, id, sourceId);
      const jobId = c.jobId;
      const pages = await tx.documentOcrPage.findMany({
        where: { jobId },
        orderBy: { page: 'asc' },
      });
      const page = pages.length + 1;
      return async (signal) => {
        const parser = new VisionParser(page, (image, total) =>
          service.transcribe(
            c,
            model,
            image,
            async () => {
              const valid = await jobs.prepare(c, async (tx) => {
                await verify(tx);
                const { count } = await tx.backgroundJob.updateMany({
                  where: {
                    id: jobId,
                    ocrCompleted: page - 1,
                    ocrTotal: { in: [0, total] },
                  },
                  data: { ocrTotal: total },
                });
                return count === 1;
              });
              if (!valid) throw changed();
            },
            signal,
          ),
        );
        const bytes = await original.read(signal);
        if (bytes.length !== original.version.byteSize) throw changed();
        let result;
        try {
          result = await parser.parse(original.version.filename, bytes, signal);
        } catch (error) {
          if (error instanceof ApiException) {
            if (
              [
                'AI_MEMBER_QUOTA_EXHAUSTED',
                'AI_TENANT_QUOTA_EXHAUSTED',
                'AI_REQUEST_BUDGET_INSUFFICIENT',
                'AI_BUDGET_RESERVED',
              ].includes(error.code)
            )
              return { action: 'pause', code: error.code };
            if (error.getStatus() === 429)
              return { action: 'requeue', code: 'RATE_LIMITED' };
            if (error.getStatus() === 400)
              return { action: 'fail', code: 'OCR_INVALID_TEXT' };
          }
          throw error;
        }
        if (result.status !== 'READY')
          return { action: 'fail', code: result.error ?? 'OCR_INVALID_TEXT' };
        const body = result.text;
        const done = page === parser.total;
        const text = done ? [...pages.map((p) => p.body), body].join('\f') : '';
        if (done && !text.trim()) return { action: 'fail', code: 'OCR_EMPTY' };
        const save = done
          ? original.result({ ...result, text }, signal)
          : undefined;
        return {
          action: 'batch',
          commit: async (tx) => {
            await verify(tx);
            signal.throwIfAborted();
            if (save) await save(tx);
            else
              await tx.documentOcrPage.create({ data: { jobId, page, body } });
            await tx.backgroundJob.update({
              where: { id: jobId },
              data: { ocrCompleted: page },
            });
            return done;
          },
        };
      };
    },
  };
}
