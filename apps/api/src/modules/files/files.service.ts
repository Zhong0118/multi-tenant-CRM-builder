import { Injectable } from '@nestjs/common';
import { Prisma } from '@crm/database';
import { randomUUID } from 'node:crypto';
import { readFile, rm } from 'node:fs/promises';
import { ApiException } from '../../common/errors/api.exception';
import type { TenantContext } from '../../common/tenancy/tenant-context';
import { DatabaseContextRunner } from '../../infrastructure/database/context-runner';
import { AuditService } from '../audit/audit.service';
import { AttachmentsService } from '../attachments/attachments.service';
import type { AttachmentMeta } from '../attachments/attachments.repository';
import {
  attachmentFilename,
  validateAttachment,
  MAX_WORKSPACE_FILE_BYTES,
} from '../attachments/attachment-policy';
import { extractFileText } from '../attachments/file-text';
import { indexDocument, storeChunks } from './lexical-index';
import {
  attachmentStorageRoot,
  workspaceStorageKey,
  workspaceStoragePath,
  writePrivateFile,
} from '../attachments/attachment-storage';
import { lockMembers } from '../records/record-ownership-locks';
import { lockRuntimeObjectConfiguration } from '../objects/object-configuration-lock';
import {
  filePage,
  objectGrants,
  versionEntry,
  versionFields,
  visibleVersion,
} from './file-visibility';
import {
  FileQueryDto,
  type FileItemDto,
  type CopyToRecordDto,
  type FileVersionDto,
  type Library,
  type UploadFileDto,
  type PublishDto,
} from './files.dto';

type Tx = Prisma.TransactionClient;
export type Upload = { originalname: string; buffer: Buffer };
const missing = () => new ApiException('RECORD_NOT_FOUND', 404);
const forbidden = () => new ApiException('OBJECT_ACTION_FORBIDDEN', 403);
const invalid = (message: string) =>
  new ApiException('VALIDATION_FAILED', 400, { message });
type KeyRow = { id: string; storageKey: string };

function editableKnowledge(version: FileVersionDto, repair: boolean) {
  const knowledge = version.knowledge;
  if (!knowledge) throw invalid('只能收录有正文的当前有效版本');
  if (!knowledge.canManage) throw forbidden();
  if (repair && !knowledge.category) throw missing();
  return knowledge;
}

@Injectable()
export class FilesService {
  constructor(
    private readonly runner: DatabaseContextRunner,
    private readonly audit: AuditService,
    private readonly attachments: AttachmentsService,
  ) {}
  run<T>(context: TenantContext, work: (tx: Tx) => Promise<T>) {
    return this.runner.withTenant(context, async (tx) => {
      await lockRuntimeObjectConfiguration(tx, context.tenantId);
      await lockMembers(tx, context);
      return work(tx);
    });
  }
  list(context: TenantContext, query: FileQueryDto) {
    return this.run(context, (tx) => filePage(tx, context, query));
  }
  withManagedEntry<T>(
    context: TenantContext,
    id: string,
    versionId: string,
    work: (tx: Tx, entryId: string, library: Library) => Promise<T>,
  ) {
    return this.run(context, async (tx) => {
      const { item, version } = await this.textVersion(
        tx,
        context,
        id,
        versionId,
        'knowledge',
      );
      const knowledge = editableKnowledge(version, true);
      if (!knowledge.indexed) throw invalid('请先补建关键词索引');
      const [entry] = await tx.$queryRaw<
        { id: string }[]
      >`SELECT id FROM file_knowledge_entries
        WHERE tenant_id=${context.tenantId}::uuid
          AND owner_user_id IS NOT DISTINCT FROM ${knowledge.library === 'COMPANY' ? null : context.userId}::uuid
          AND (attachment_id IS NOT NULL)=${item.scope === 'RECORD'}
          AND coalesce(version_id,attachment_id)=${versionId}::uuid FOR UPDATE`;
      if (!entry) throw missing();
      return work(tx, entry.id, knowledge.library);
    });
  }
  private async item(
    tx: Tx,
    context: TenantContext,
    id: string,
    query = new FileQueryDto(),
  ) {
    const [item] = (await filePage(tx, context, query, id)).items;
    if (!item) throw missing();
    return item;
  }
  private async lockedItem(
    tx: Tx,
    context: TenantContext,
    id: string,
    lock: 'read' | 'write',
    query?: FileQueryDto,
  ) {
    // Publishing, replacement and deletion take the same file lock. Its selected
    // version and version history therefore describe one file state.
    await tx.$queryRaw(Prisma.sql`SELECT id FROM workspace_files
      WHERE id=${id}::uuid AND tenant_id=${context.tenantId}::uuid AND deleted_at IS NULL
        AND (scope <> 'PERSONAL' OR owner_member_id=${context.memberId}::uuid)
      ${lock === 'write' ? Prisma.sql`FOR UPDATE` : Prisma.sql`FOR SHARE`}`);
    return this.item(tx, context, id, query);
  }
  private async managed(tx: Tx, context: TenantContext, id: string) {
    const item = await this.lockedItem(tx, context, id, 'write');
    // Record attachment mutations delegate to the original locked write path.
    if (item.scope !== 'RECORD' && !item.canManage) throw forbidden();
    return item;
  }
  private async versions(
    tx: Tx,
    context: TenantContext,
    item: FileItemDto,
    versionId?: string,
  ) {
    if (item.scope === 'RECORD') {
      if (versionId && versionId !== item.id) return [];
      const {
        id,
        filename,
        byteSize,
        status,
        parseStatus,
        parseError,
        knowledge,
        effectiveFrom,
        effectiveUntil,
        versionNumber,
      } = item;
      return [
        {
          id,
          filename,
          byteSize,
          status,
          parseStatus,
          parseError,
          knowledge,
          effectiveFrom,
          effectiveUntil,
          versionNumber,
        },
      ];
    }
    return tx.$queryRaw<
      FileVersionDto[]
    >(Prisma.sql`SELECT v.id,${versionFields(context)} FROM workspace_files f
   JOIN workspace_file_versions v ON v.tenant_id=f.tenant_id AND v.file_id=f.id
   ${versionEntry(context)}
   WHERE f.tenant_id=${context.tenantId}::uuid AND f.id=${item.id}::uuid AND v.deleted_at IS NULL AND ${visibleVersion(context)}
   ${versionId ? Prisma.sql`AND v.id=${versionId}::uuid` : Prisma.empty} ORDER BY v.version_number DESC`);
  }
  detail(context: TenantContext, id: string) {
    return this.run(context, async (tx) => {
      const item = await this.lockedItem(tx, context, id, 'read');
      return { ...item, versions: await this.versions(tx, context, item) };
    });
  }
  private async textVersion(
    tx: Tx,
    context: TenantContext,
    id: string,
    versionId: string,
    operation: 'read' | 'parse' | 'knowledge',
    library?: Library,
  ) {
    const write = operation !== 'read';
    let item = await this.lockedItem(tx, context, id, write ? 'write' : 'read');
    if (item.scope === 'RECORD') {
      // Record ownership and attachment removal are serialized on the record.
      // Re-evaluate file visibility after waiting for a concurrent transfer.
      await tx.$queryRaw(Prisma.sql`SELECT id FROM records
        WHERE tenant_id=${context.tenantId}::uuid AND id=${item.recordId}::uuid
        ${write ? Prisma.sql`FOR UPDATE` : Prisma.sql`FOR SHARE`}`);
      item = await this.item(tx, context, id);
    }
    const [version] = await this.versions(tx, context, item, versionId);
    if (!version || version.status === 'WITHDRAWN') throw missing();
    if (
      operation === 'parse' &&
      !item.canManage &&
      !(item.scope === 'COMPANY' && version.status === 'DRAFT')
    )
      throw forbidden();
    if (
      library &&
      (version.knowledge?.library !== library || !version.knowledge.category)
    )
      throw missing();
    return { item, version };
  }
  private async originalText(
    tx: Tx,
    context: TenantContext,
    item: FileItemDto,
    versionId: string,
  ) {
    const source =
      item.scope === 'RECORD'
        ? Prisma.sql`record_attachments WHERE record_id=${item.recordId}::uuid`
        : Prisma.sql`workspace_file_versions WHERE file_id=${item.id}::uuid`;
    const [row] = await tx.$queryRaw<{ text: string }[]>(Prisma.sql`
      SELECT extracted_text AS text FROM ${source}
      AND id=${versionId}::uuid AND tenant_id=${context.tenantId}::uuid
      AND deleted_at IS NULL AND extracted_text IS NOT NULL`);
    if (!row) throw missing();
    return row;
  }
  private async prepareIndex(
    context: TenantContext,
    id: string,
    versionId: string,
    repair: boolean,
  ) {
    const original = await this.run(context, async (tx) => {
      const { item, version } = await this.textVersion(
        tx,
        context,
        id,
        versionId,
        'read',
      );
      const knowledge = editableKnowledge(version, repair);
      if (knowledge.indexed) return;
      // An uncollected source can already have a shared index. Its existence
      // is never exposed in another user's file or version metadata.
      if (!knowledge.category) {
        const [indexed] = await tx.$queryRaw<
          { exists: boolean }[]
        >`SELECT EXISTS(
          SELECT 1 FROM file_search_chunks WHERE tenant_id=${context.tenantId}::uuid AND source_id=${versionId}::uuid
        )`;
        if (indexed.exists) return;
      }
      const { text } = await this.originalText(tx, context, item, versionId);
      return { text, filename: version.filename };
    });
    // Segment outside the transaction. Source versions are immutable, and
    // collection rechecks the exact version under lock before writing.
    return original && indexDocument(original.filename, original.text);
  }
  async manageKnowledge(
    context: TenantContext,
    id: string,
    versionId: string,
    change: { category: string | null } | 'index',
    meta: AttachmentMeta,
  ) {
    const chunks =
      change !== 'index' && change.category === null
        ? undefined
        : await this.prepareIndex(context, id, versionId, change === 'index');
    return this.run(context, async (tx) => {
      const { item, version } = await this.textVersion(
        tx,
        context,
        id,
        versionId,
        'knowledge',
      );
      const knowledge = editableKnowledge(version, change === 'index');
      if (chunks) await storeChunks(tx, context, item, versionId, chunks);
      // A repair cannot undo a concurrent removal or category edit.
      if (change === 'index') return;

      // The file or parent record is locked. Repeating the same choice has
      // no effect on the original, its version, or the audit trail.
      const { category } = change;
      const value = category === null ? null : category.trim() || '未分类';
      if (value === knowledge.category) return;
      const personal = knowledge.library === 'PERSONAL';
      const owner = personal ? context.userId : null;
      const attachment = item.scope === 'RECORD';
      if (value === null) {
        await tx.$executeRaw`DELETE FROM file_knowledge_entries
          WHERE tenant_id=${context.tenantId}::uuid AND owner_user_id IS NOT DISTINCT FROM ${owner}::uuid
            AND version_id IS NOT DISTINCT FROM ${attachment ? null : versionId}::uuid
            AND attachment_id IS NOT DISTINCT FROM ${attachment ? id : null}::uuid`;
      } else {
        await tx.$executeRaw`INSERT INTO file_knowledge_entries
          (tenant_id,owner_user_id,file_id,version_id,attachment_id,category)
          VALUES (${context.tenantId}::uuid,${owner}::uuid,${attachment ? null : id}::uuid,
            ${attachment ? null : versionId}::uuid,${attachment ? id : null}::uuid,${value})
          ON CONFLICT (tenant_id,owner_user_id,version_id,attachment_id)
          DO UPDATE SET category=EXCLUDED.category`;
      }
      const action =
        value === null
          ? 'file.knowledge_removed'
          : knowledge.category === null
            ? 'file.knowledge_added'
            : 'file.knowledge_updated';
      await this.log(tx, context, id, knowledge.library, action, meta, {
        versionId,
        category: value,
      });
    });
  }
  text(
    context: TenantContext,
    id: string,
    versionId: string,
    library?: Library,
  ) {
    return this.run(context, async (tx) => {
      const { item, version } = await this.textVersion(
        tx,
        context,
        id,
        versionId,
        'read',
        library,
      );
      if (version.parseStatus !== 'READY') throw missing();
      return this.originalText(tx, context, item, versionId);
    });
  }
  async parse(
    context: TenantContext,
    id: string,
    versionId: string,
    meta: AttachmentMeta,
  ) {
    const { version } = await this.run(context, (tx) =>
      this.textVersion(tx, context, id, versionId, 'parse'),
    );
    if (version.parseStatus !== 'PENDING' && version.parseStatus !== 'FAILED')
      return version;
    // Do not hold tenant, record or file locks while running the PDF reader.
    const original = await this.download(context, id, versionId);
    if (!original.content) throw missing();
    const parsed = await extractFileText(original.filename, original.content);
    return this.run(context, async (tx) => {
      const { item, version: current } = await this.textVersion(
        tx,
        context,
        id,
        versionId,
        'parse',
      );
      if (current.parseStatus !== 'PENDING' && current.parseStatus !== 'FAILED')
        return current;
      const target =
        item.scope === 'RECORD'
          ? Prisma.sql`record_attachments`
          : Prisma.sql`workspace_file_versions`;
      const updated = await tx.$executeRaw(Prisma.sql`UPDATE ${target}
        SET parse_status=${parsed.status},parse_error=${parsed.error},extracted_text=${parsed.text}
        WHERE tenant_id=${context.tenantId}::uuid AND id=${versionId}::uuid AND deleted_at IS NULL`);
      if (!updated) throw missing();
      await this.log(tx, context, id, item.scope, 'file.parsed', meta, {
        versionId,
        parseStatus: parsed.status,
      });
      return {
        ...current,
        parseStatus: parsed.status,
        parseError: parsed.error,
      };
    });
  }
  private log(
    tx: Tx,
    context: TenantContext,
    id: string,
    scope: FileItemDto['scope'],
    action: string,
    meta: AttachmentMeta,
    after: Record<string, unknown> = {},
  ) {
    return this.audit.append(tx, {
      actorType: 'USER',
      actorId: context.userId,
      tenantId: context.tenantId,
      resourceType:
        scope === 'PERSONAL' ? 'personal_workspace_file' : 'workspace_file',
      resourceId: id,
      action,
      after,
      ...meta,
    });
  }
  async upload(
    context: TenantContext,
    upload: Upload | undefined,
    meta: AttachmentMeta,
    target: { create: UploadFileDto } | { id: string },
  ) {
    if (!upload) throw invalid('请选择文件');
    const filename = attachmentFilename(upload.originalname);
    validateAttachment(filename, upload.buffer, MAX_WORKSPACE_FILE_BYTES);
    const parsed = await extractFileText(filename, upload.buffer);
    const versionId = randomUUID();
    const root = attachmentStorageRoot();
    const key = root ? workspaceStorageKey(context.tenantId, versionId) : null;
    const path =
      root && key
        ? workspaceStoragePath(root, key, context.tenantId, versionId)
        : undefined;
    let staged = false;
    try {
      return await this.run(context, async (tx) => {
        let id: string;
        let scope: UploadFileDto['scope'];
        let status: 'DRAFT' | 'PUBLISHED';
        if ('create' in target) {
          const data = target.create;
          scope = data.scope;
          if (data.scope === 'OBJECT' && context.role !== 'TENANT_ADMIN')
            throw forbidden();
          if (
            data.scope === 'COMPANY' &&
            data.status === 'PUBLISHED' &&
            context.role !== 'TENANT_ADMIN'
          )
            throw forbidden();
          if (data.scope !== 'COMPANY' && data.status === 'DRAFT')
            throw invalid('仅公司资料可保存草稿');
          if ((data.scope === 'OBJECT') !== Boolean(data.objectCode))
            throw invalid('请选择对应的业务表');
          const object =
            data.scope === 'OBJECT'
              ? (await objectGrants(tx, context)).find(
                  (g) => g.code === data.objectCode,
                )
              : undefined;
          if (data.scope === 'OBJECT' && !object) throw missing();
          const title = (data.title ?? filename).trim();
          if (!title) throw invalid('请输入文件标题');
          id = randomUUID();
          status =
            data.scope === 'COMPANY' ? (data.status ?? 'DRAFT') : 'PUBLISHED';
          await tx.$executeRaw`INSERT INTO workspace_files(id,tenant_id,scope,title,object_id,owner_member_id,created_by_member_id) VALUES
     (${id}::uuid,${context.tenantId}::uuid,${data.scope},${title},${object?.id ?? null}::uuid,${data.scope === 'PERSONAL' ? context.memberId : null}::uuid,${context.memberId}::uuid)`;
          await this.log(tx, context, id, scope, 'file.created', meta, {
            scope: data.scope,
          });
        } else {
          id = target.id;
          const item = await this.managed(tx, context, id);
          if (item.scope === 'RECORD') throw invalid('记录附件不支持换版');
          scope = item.scope;
          status = scope === 'COMPANY' ? 'DRAFT' : 'PUBLISHED';
        }
        if (path) {
          await writePrivateFile(path, upload.buffer);
          staged = true;
        }
        await tx.$executeRaw`INSERT INTO workspace_file_versions(id,tenant_id,file_id,version_number,filename,byte_size,content,storage_key,status,parse_status,parse_error,extracted_text,uploaded_by_member_id,published_by_member_id,published_at)
    SELECT ${versionId}::uuid,${context.tenantId}::uuid,${id}::uuid,COALESCE(max(version_number),0)+1,${filename},${upload.buffer.length},${key ? null : upload.buffer}::bytea,${key},${status},${parsed.status},${parsed.error},${parsed.text},${context.memberId}::uuid,${status === 'PUBLISHED' ? context.memberId : null}::uuid,CASE WHEN ${status}='PUBLISHED' THEN now() END
    FROM workspace_file_versions WHERE tenant_id=${context.tenantId}::uuid AND file_id=${id}::uuid`;
        await tx.$executeRaw`UPDATE workspace_files SET current_version_id=${versionId}::uuid,updated_at=now() WHERE id=${id}::uuid AND tenant_id=${context.tenantId}::uuid`;
        await this.log(tx, context, id, scope, 'file.version_created', meta, {
          versionId,
          filename,
          byteSize: upload.buffer.length,
        });
        if (
          status === 'PUBLISHED' &&
          'create' in target &&
          target.create.scope === 'COMPANY'
        )
          await this.log(tx, context, id, scope, 'file.published', meta, {
            versionId,
          });
        return this.item(tx, context, id);
      });
    } catch (error) {
      if (staged && path) await rm(path, { force: true });
      throw error;
    }
  }
  publication(
    context: TenantContext,
    id: string,
    versionId: string,
    dates: PublishDto | null,
    meta: AttachmentMeta,
  ) {
    return this.run(context, async (tx) => {
      const item = await this.managed(tx, context, id);
      if (item.scope !== 'COMPANY' || context.role !== 'TENANT_ADMIN')
        throw forbidden();
      const from = dates?.effectiveFrom ?? null,
        until = dates?.effectiveUntil ?? null;
      if (from && until && Date.parse(until) <= Date.parse(from))
        throw invalid('失效时间必须晚于生效时间');
      const change = dates
        ? Prisma.sql`status='PUBLISHED',published_at=now(),published_by_member_id=${context.memberId}::uuid,effective_from=${from}::timestamptz,effective_until=${until}::timestamptz`
        : Prisma.sql`status='WITHDRAWN',withdrawn_at=now(),withdrawn_by_member_id=${context.memberId}::uuid`;
      const changed = await tx.$executeRaw(
        Prisma.sql`UPDATE workspace_file_versions SET ${change} WHERE id=${versionId}::uuid AND file_id=${id}::uuid AND tenant_id=${context.tenantId}::uuid AND deleted_at IS NULL AND status=${dates ? 'DRAFT' : 'PUBLISHED'}`,
      );
      if (!changed) throw invalid('版本不存在或当前状态不支持该操作');
      await tx.$executeRaw`UPDATE workspace_files SET updated_at=now() WHERE id=${id}::uuid AND tenant_id=${context.tenantId}::uuid`;
      await this.log(
        tx,
        context,
        id,
        item.scope,
        dates ? 'file.published' : 'file.withdrawn',
        meta,
        { versionId, effectiveFrom: from, effectiveUntil: until },
      );
      return this.item(tx, context, id);
    });
  }
  async copyToRecord(
    context: TenantContext,
    id: string,
    target: CopyToRecordDto,
    meta: AttachmentMeta,
  ) {
    if (target.confirmShare !== true)
      throw invalid('请确认按目标字段权限共享文件副本');
    const { versionId } = target;
    const source = async (tx: Tx) => {
      const query = new FileQueryDto();
      query.copyToRecord = 'true';
      const item = await this.lockedItem(tx, context, id, 'read', query);
      if (item.versionId !== versionId) throw missing();
      return item;
    };
    const original = await this.readOriginal(context, id, versionId, source);
    return this.attachments.copyFromFile(
      context,
      target,
      { filename: original.filename, content: original.content! },
      {
        fileId: id,
        versionId,
        recheck: async (tx) => {
          await source(tx);
        },
      },
      meta,
    );
  }
  async download(
    context: TenantContext,
    id: string,
    versionId?: string,
    library?: Library,
  ) {
    if (library && !versionId) throw invalid('请选择知识库中的文件版本');
    return this.readOriginal(context, id, versionId, async (tx) =>
      library && versionId
        ? (await this.textVersion(tx, context, id, versionId, 'read', library))
            .item
        : this.lockedItem(tx, context, id, 'read'),
    );
  }
  private async readOriginal(
    context: TenantContext,
    id: string,
    versionId: string | undefined,
    authorize: (tx: Tx) => Promise<FileItemDto>,
  ) {
    const result = await this.run(context, async (tx) => {
      const item = await authorize(tx);
      if (item.scope === 'RECORD') {
        if (versionId && versionId !== id) throw missing();
        return { record: item } as const;
      }
      const [version] = await tx.$queryRaw<
        {
          id: string;
          filename: string;
          content: Uint8Array | null;
          storageKey: string | null;
        }[]
      >(Prisma.sql`
    SELECT v.id,v.filename,v.content,v.storage_key AS "storageKey" FROM workspace_files f JOIN workspace_file_versions v ON v.file_id=f.id AND v.tenant_id=f.tenant_id
    WHERE f.id=${id}::uuid AND f.tenant_id=${context.tenantId}::uuid AND v.deleted_at IS NULL AND ${visibleVersion(context)}
    AND ${versionId ? Prisma.sql`v.id=${versionId}::uuid` : Prisma.sql`v.version_number=${item.versionNumber}`} FOR SHARE OF v`);
      if (!version) throw missing();
      if (version.content)
        return {
          filename: version.filename,
          content: Buffer.from(version.content),
        };
      const root = attachmentStorageRoot();
      if (!root || !version.storageKey)
        throw new ApiException('VALIDATION_FAILED', 500);
      return {
        filename: version.filename,
        storagePath: workspaceStoragePath(
          root,
          version.storageKey,
          context.tenantId,
          version.id,
        ),
      };
    });
    if (result.record)
      return this.attachments.download(
        context,
        result.record.objectCode!,
        result.record.recordId!,
        id,
      );
    if (result.content) return result;
    try {
      return {
        filename: result.filename,
        content: await readFile(result.storagePath),
      };
    } catch {
      throw missing();
    }
  }
  async remove(context: TenantContext, id: string, meta: AttachmentMeta) {
    const result = await this.run(context, async (tx) => {
      const item = await this.managed(tx, context, id);
      if (item.scope === 'RECORD') return { record: item };
      const rows = await tx.$queryRaw<
        KeyRow[]
      >`SELECT id,storage_key AS "storageKey" FROM workspace_file_versions WHERE tenant_id=${context.tenantId}::uuid AND file_id=${id}::uuid AND storage_key IS NOT NULL FOR UPDATE`;
      const root = attachmentStorageRoot();
      if (rows.length && !root)
        throw new ApiException('VALIDATION_FAILED', 500);
      const paths = rows.map((row) =>
        workspaceStoragePath(root!, row.storageKey, context.tenantId, row.id),
      );
      await tx.$executeRaw`DELETE FROM file_search_chunks WHERE tenant_id=${context.tenantId}::uuid AND file_id=${id}::uuid`;
      await tx.$executeRaw`UPDATE workspace_file_versions SET deleted_at=now(),content=NULL,storage_key=NULL,extracted_text=NULL,parse_error=NULL WHERE tenant_id=${context.tenantId}::uuid AND file_id=${id}::uuid AND deleted_at IS NULL`;
      await tx.$executeRaw`UPDATE workspace_files SET deleted_at=now(),updated_at=now(),current_version_id=NULL WHERE tenant_id=${context.tenantId}::uuid AND id=${id}::uuid`;
      await this.log(tx, context, id, item.scope, 'file.deleted', meta);
      return { paths };
    });
    if (result.record)
      return this.attachments.remove(
        context,
        result.record.objectCode!,
        result.record.recordId!,
        id,
        meta,
      );
    await Promise.all(result.paths.map((path) => rm(path, { force: true })));
  }
}
