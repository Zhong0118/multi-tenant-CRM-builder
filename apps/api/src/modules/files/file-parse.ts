import { Prisma } from '@crm/database';
import { readFile } from 'node:fs/promises';
import { isDeepStrictEqual } from 'node:util';
import { ApiException } from '../../common/errors/api.exception';
import { AuditService } from '../audit/audit.service';
import { AuditRepository } from '../audit/audit.repository';
import {
  attachmentStorageKey,
  attachmentStorageRoot,
  attachmentStoragePath,
  workspaceStoragePath,
} from '../attachments/attachment-storage';
import { parserRevision } from '../attachments/parse-queue';
import { fileTextEnabled } from '../attachments/file-text';
import {
  offlineParser,
  type DocumentResult,
} from '../attachments/document-parser';
import type { Claim } from '../background-jobs/background-jobs.repository';
import type { Block } from '../attachments/document-body';
import type {
  PreparedHandler,
  Handlers,
} from '../background-jobs/background-job-worker';
import { enqueueAutomatic } from './embedding-queue';
import { textVersion } from './file-version-access';
import { indexDocument, storeChunks } from './lexical-index';

const audit = new AuditService(new AuditRepository());
const missing = () => new ApiException('RECORD_NOT_FOUND', 404);

type Original = {
  content: Uint8Array | null;
  key: string | null;
  text: string | null;
  metadata: Block[] | null;
};

export async function prepareDocument(
  tx: Prisma.TransactionClient,
  c: Claim,
  id: string,
  sourceId: string,
) {
  const { item, version } = await textVersion(tx, c, id, sourceId, 'parse');
  const attachment = item.scope === 'RECORD';
  const target = attachment
    ? Prisma.sql`record_attachments`
    : Prisma.sql`workspace_file_versions`;
  const source = Prisma.sql`tenant_id=${c.tenantId}::uuid AND id=${sourceId}::uuid AND deleted_at IS NULL`;
  const [original] = await tx.$queryRaw<Original[]>(
    Prisma.sql`SELECT content,storage_key AS key,extracted_text AS text,parse_metadata AS metadata FROM ${target} WHERE ${source}`,
  );
  if (!original) throw missing();
  async function read(signal: AbortSignal) {
    if (original.content) return Buffer.from(original.content);
    const root = attachmentStorageRoot();
    const key = original.key;
    if (
      !root ||
      !key ||
      (attachment && key !== attachmentStorageKey(c.tenantId, sourceId))
    )
      throw missing();
    const path = attachment
      ? attachmentStoragePath(root, key)
      : workspaceStoragePath(root, key, c.tenantId, sourceId);
    return readFile(path, { signal });
  }

  function result(parsed: DocumentResult, signal: AbortSignal) {
    const metadata = parsed.status === 'READY' ? parsed.metadata : null;
    const changed =
      parsed.status === 'READY' &&
      (original.text !== parsed.text ||
        !isDeepStrictEqual(original.metadata, metadata));
    // New uploads cannot be collected until READY. Only re-parses can
    // have an index or acquire one while parsing outside the transaction.
    const missingIndex =
      version.knowledge?.category && !version.knowledge.indexed;
    const chunks =
      (changed || missingIndex) &&
      original.text !== null &&
      parsed.text !== null
        ? indexDocument(version.filename, parsed.text, metadata)
        : undefined;

    return async (tx: Prisma.TransactionClient) => {
      signal.throwIfAborted();
      const current = await textVersion(tx, c, id, sourceId, 'parse');
      if (
        !fileTextEnabled() ||
        current.item.scope !== item.scope ||
        current.version.filename !== version.filename
      )
        throw missing();
      const keep = parsed.status === 'FAILED' && original.text !== null;
      const nextMetadata = keep ? original.metadata : metadata;
      const updated = await tx.$executeRaw(Prisma.sql`UPDATE ${target}
        SET parse_error=${parsed.error},parse_status=${keep ? 'READY' : parsed.status},
          parser_revision=${keep ? (version.parserRevision ?? null) : parsed.parserRevision},
          extracted_text=${keep ? original.text : parsed.text},
          parse_metadata=${nextMetadata ? JSON.stringify(nextMetadata) : null}::jsonb
        WHERE ${source} AND storage_key IS NOT DISTINCT FROM ${original.key}
          AND extracted_text IS NOT DISTINCT FROM ${original.text}
          AND parse_metadata IS NOT DISTINCT FROM ${original.metadata ? JSON.stringify(original.metadata) : null}::jsonb`);
      if (!updated) throw missing();
      if (chunks && (changed || !current.version.knowledge?.indexed)) {
        const removed =
          await tx.$executeRaw`DELETE FROM file_search_chunks WHERE tenant_id=${c.tenantId}::uuid AND source_id=${sourceId}::uuid`;
        if (removed || current.version.knowledge?.category)
          await storeChunks(tx, c, item, sourceId, chunks);
        const knowledge = current.version.knowledge;
        if (knowledge?.category && knowledge.canManage)
          await enqueueAutomatic(
            tx,
            c,
            id,
            sourceId,
            knowledge,
            parsed.parserRevision,
          );
      }
      await audit.append(tx, {
        tenantId: c.tenantId,
        actorType: 'USER',
        actorId: c.userId,
        requestId: c.jobId,
        resourceId: id,
        resourceType:
          item.scope === 'PERSONAL'
            ? 'personal_workspace_file'
            : 'workspace_file',
        action: 'file.parsed',
        after: {
          versionId: sourceId,
          parseStatus: parsed.status,
          parserRevision: parsed.parserRevision,
        },
      });
    };
  }
  return { read, version, result };
}

const prepare: PreparedHandler['prepare'] = async (
  tx,
  c,
  { resourceId: id, sourceId, inputRevision },
) => {
  if (
    !id ||
    !sourceId ||
    inputRevision !== parserRevision ||
    !fileTextEnabled()
  )
    throw missing();
  const { read, version, result } = await prepareDocument(tx, c, id, sourceId);
  return async (signal) => {
    let parsed: DocumentResult;
    try {
      const bytes = await read(signal);
      if (bytes.length !== version.byteSize) throw missing();
      parsed = await offlineParser.parse(version.filename, bytes, signal);
    } catch {
      parsed = {
        status: 'FAILED',
        metadata: null,
        parserRevision,
        text: null,
        error: '无法读取原件，请检查文件存储后重试。',
      };
    }
    signal.throwIfAborted();
    if (parsed.status !== 'READY' && parsed.status !== 'FAILED')
      return { action: 'fail', code: 'INVALID_INPUT' };
    return {
      action: 'complete',
      failure: parsed.status === 'FAILED' ? 'PARSE_FAILED' : undefined,
      commit: result(parsed, signal),
    };
  };
};

export function offlineHandlers(): Handlers {
  return fileTextEnabled() ? { FILE_PARSE: { prepare } } : {};
}
