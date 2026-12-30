import { Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { readFile, unlink } from 'node:fs/promises';
import { Prisma } from '@crm/database';
import { DatabaseContextRunner } from '../../infrastructure/database/context-runner';
import type { TenantContext } from '../../common/tenancy/tenant-context';
import {
  matchesLockedActor,
  type LockedMembership,
} from '../../common/tenancy/session-membership';
import { ApiException } from '../../common/errors/api.exception';
import { AuditService } from '../audit/audit.service';
import { isGroupPeer, recordFieldAccess } from '../objects/effective-access';
import { lockRuntimeObjectConfiguration } from '../objects/object-configuration-lock';
import { resolveReadableObjectByIdInTransaction } from '../objects/published-object-transaction';
import {
  recordOwnerFilter,
  recordOwnerIds,
  recordOwnerMatches,
} from '../objects/record-read-scope';
import { canReadPublicPool } from '../records/record-list-query';
import {
  attachmentStorageRoot,
  attachmentStorageKey,
  attachmentStoragePath,
  writeAttachmentFile,
} from './attachment-storage';
import { initialParseStatus, validateAttachment } from './attachment-policy';
import { attachmentThumbnail } from './attachment-thumbnail';
import type {
  AttachmentOrderDto,
  AttachmentUploadQuery,
} from './attachments.dto';
import { enqueueParse } from './parse-queue';

export interface AttachmentScope {
  objectId: string;
  recordId: string;
}
export interface AttachmentRow {
  id: string;
  filename: string;
  byteSize: number;
  createdAt: Date;
  fieldId: string | null;
  isImage: boolean;
  content?: Buffer;
  storageKey?: string;
}
export interface CopySource {
  fileId: string;
  versionId: string;
  recheck: (tx: Prisma.TransactionClient) => Promise<void>;
}
export interface AttachmentMeta {
  requestId: string;
  ip?: string;
}
type StoredAttachment = Pick<
  AttachmentRow,
  'id' | 'fieldId' | 'byteSize' | 'storageKey'
> & { position: number };

function staleCell() {
  return new ApiException('RECORD_VERSION_CONFLICT', 409, {
    message: '附件已变化，请刷新后重试。',
  });
}

async function discardFile(root?: string, key?: string) {
  if (root && key)
    await unlink(attachmentStoragePath(root, key)).catch(() => undefined);
}

@Injectable()
export class AttachmentsRepository {
  constructor(
    private readonly runner: DatabaseContextRunner,
    private readonly audit: AuditService,
  ) {}
  private async lock(
    tx: Prisma.TransactionClient,
    c: TenantContext,
    s: AttachmentScope,
    write = false,
  ) {
    await lockRuntimeObjectConfiguration(tx, c.tenantId);
    const resolved = await resolveReadableObjectByIdInTransaction(
      tx,
      c,
      s.objectId,
      write,
    );
    const { access, schema } = resolved;
    const ownerIds = recordOwnerIds(recordOwnerFilter(access, c.memberId));
    // Concurrent thumbnails for a page share locks. Revocation and ownership
    // changes must still wait for the current read to complete.
    const actors = await tx.$queryRaw<
      LockedMembership[]
    >`SELECT m.role, m.sessions_valid_after AS cutoff FROM tenant_members m JOIN users u ON u.id=m.user_id JOIN tenants t ON t.id=m.tenant_id WHERE m.tenant_id=${c.tenantId}::uuid AND m.id=${c.memberId}::uuid AND m.user_id=${c.userId}::uuid AND m.status='ACTIVE' AND u.status='ACTIVE' AND t.status='ACTIVE'
      ${write ? Prisma.sql`FOR NO KEY UPDATE OF m, u` : Prisma.sql`FOR SHARE OF m`}`;
    if (!actors.length || !matchesLockedActor(c, actors[0]))
      throw new ApiException('WORKSPACE_FORBIDDEN', 403);
    const [record] = await tx.$queryRaw<
      Array<{ ownerMemberId: string | null; inPublicPool: boolean }>
    >`
      SELECT owner_member_id AS "ownerMemberId", in_public_pool AS "inPublicPool" FROM records
      WHERE tenant_id=${c.tenantId}::uuid AND object_id=${s.objectId}::uuid AND id=${s.recordId}::uuid AND deleted_at IS NULL
      AND ((${!write && canReadPublicPool(resolved)} AND in_public_pool)
        OR (${ownerIds}::uuid[] IS NULL OR owner_member_id=ANY(${ownerIds}::uuid[])))
      ${write ? Prisma.sql`FOR UPDATE` : Prisma.sql`FOR SHARE`}`;
    if (!record) throw new ApiException('RECORD_NOT_FOUND', 404);
    const poolPreview = record.inPublicPool && c.role !== 'TENANT_ADMIN';
    if (write && poolPreview)
      throw new ApiException('OBJECT_ACTION_FORBIDDEN', 403);
    const rights = recordFieldAccess(access, record);
    const visible = schema.fields.filter(
      (field) =>
        !poolPreview &&
        field.type === 'ATTACHMENT' &&
        (rights[field.fieldKey] ?? 'HIDDEN') !== 'HIDDEN',
    );
    const wholeRecord = recordOwnerMatches(
      recordOwnerFilter(access, c.memberId, true),
      record.ownerMemberId,
    );
    return {
      visibleIds: visible.map((field) => field.id),
      writable(fieldId: string | null) {
        // An editable peer field never grants ordinary record attachment access.
        if (!fieldId) {
          if (!wholeRecord) throw new ApiException('RECORD_NOT_FOUND', 404);
          return;
        }
        const field = visible.find((item) => item.id === fieldId);
        if (!field) throw new ApiException('RECORD_NOT_FOUND', 404);
        if (
          rights[field.fieldKey] !== 'EDIT' ||
          (!wholeRecord && !isGroupPeer(access, record))
        )
          throw new ApiException('FIELD_READ_ONLY', 403);
        return field;
      },
    };
  }
  list(c: TenantContext, s: AttachmentScope) {
    return this.runner.withTenant(c, async (tx) => {
      const { visibleIds } = await this.lock(tx, c, s);
      return tx.$queryRaw<AttachmentRow[]>`
        SELECT id,filename,byte_size AS "byteSize",created_at AS "createdAt",field_id AS "fieldId",thumbnail IS NOT NULL AS "isImage"
        FROM record_attachments WHERE tenant_id=${c.tenantId}::uuid AND record_id=${s.recordId}::uuid AND deleted_at IS NULL
        AND (field_id IS NULL OR field_id=ANY(${visibleIds}::uuid[])) ORDER BY position,created_at DESC,id LIMIT 10`;
    });
  }
  private async placement(
    tx: Prisma.TransactionClient,
    c: TenantContext,
    s: AttachmentScope,
    { fieldId, replaceId }: AttachmentUploadQuery,
    addedBytes: number,
    isImage: boolean,
    ordinaryId?: string,
  ) {
    const access = await this.lock(tx, c, s, true);
    if (ordinaryId) access.writable(null);
    const field = access.writable(fieldId ?? null);
    if (field?.config.display === 'image' && !isImage)
      throw new ApiException('VALIDATION_FAILED', 400, {
        message: '这个字段仅支持 JPEG、PNG 或 WebP 图片。',
      });
    const items = await tx.$queryRaw<StoredAttachment[]>`
        SELECT id,field_id AS "fieldId",byte_size AS "byteSize",storage_key AS "storageKey",position
        FROM record_attachments WHERE tenant_id=${c.tenantId}::uuid AND record_id=${s.recordId}::uuid AND deleted_at IS NULL FOR UPDATE`;
    if (
      ordinaryId &&
      !items.some((item) => item.id === ordinaryId && item.fieldId === null)
    )
      throw staleCell();
    const cell = items.filter((item) => item.fieldId === fieldId);
    const previous = cell.find((item) => item.id === replaceId);
    if (replaceId && !previous) throw staleCell();
    if (
      field &&
      !previous &&
      cell.length >= Number(field.config.maxFiles ?? 10)
    )
      throw new ApiException('VALIDATION_FAILED', 400, {
        message: '已达到此字段的附件数量上限，请选择已有附件进行替换。',
      });
    const bytes =
      items.reduce((size, item) => size + item.byteSize, 0) -
      (previous?.byteSize ?? 0);
    if (
      (!previous && !ordinaryId && items.length >= 10) ||
      bytes + addedBytes > 25 * 1024 * 1024
    )
      throw new ApiException('VALIDATION_FAILED', 400, {
        message: '每条记录最多 10 个附件，总计不超过 25 MB。',
      });
    const position =
      previous?.position ??
      (field ? Math.max(0, ...cell.map((item) => item.position)) + 1 : 0);
    return { field, previous, position };
  }
  async classify(
    c: TenantContext,
    s: AttachmentScope,
    id: string,
    fieldId: string,
    meta: AttachmentMeta,
  ) {
    // The original is immutable under its id. Decode legacy images outside
    // the write lock, then re-check ownership, ordinary status and quota.
    const original = await this.download(c, s, id);
    if (original.fieldId) throw staleCell();
    const content = Buffer.from(original.content!);
    validateAttachment(original.filename, content);
    const thumbnail = original.isImage
      ? null
      : await attachmentThumbnail(original.filename, content);
    return this.runner.withTenant(c, async (tx) => {
      const { position } = await this.placement(
        tx,
        c,
        s,
        { fieldId },
        0,
        original.isImage || !!thumbnail,
        id,
      );
      const [row] = await tx.$queryRaw<AttachmentRow[]>`
        UPDATE record_attachments
        SET object_id=${s.objectId}::uuid,field_id=${fieldId}::uuid,position=${position},thumbnail=COALESCE(thumbnail,${thumbnail}::bytea)
        WHERE tenant_id=${c.tenantId}::uuid AND record_id=${s.recordId}::uuid AND id=${id}::uuid AND field_id IS NULL AND deleted_at IS NULL
        RETURNING id,filename,byte_size AS "byteSize",created_at AS "createdAt",field_id AS "fieldId",thumbnail IS NOT NULL AS "isImage"`;
      if (!row) throw staleCell();
      await this.audit.append(tx, {
        tenantId: c.tenantId,
        actorId: c.userId,
        actorType: 'USER',
        action: 'attachment.classified',
        resourceType: 'record_attachment',
        resourceId: id,
        before: { fieldId: null },
        after: { recordId: s.recordId, fieldId },
        ...meta,
      });
      return row;
    });
  }
  async create(
    c: TenantContext,
    s: AttachmentScope,
    filename: string,
    content: Buffer,
    meta: AttachmentMeta,
    { fieldId, replaceId }: AttachmentUploadQuery = {},
    source?: CopySource,
  ) {
    if (replaceId && !fieldId)
      throw new ApiException('VALIDATION_FAILED', 400, {
        message: '替换附件时请选择所属字段。',
      });
    const root = attachmentStorageRoot();
    const id = randomUUID();
    const key = root ? attachmentStorageKey(c.tenantId, id) : undefined;
    const thumbnail = await attachmentThumbnail(filename, content);
    const status = initialParseStatus(filename);
    const work = this.runner.withTenant(c, async (tx) => {
      const { field, previous, position } = await this.placement(
        tx,
        c,
        s,
        { fieldId, replaceId },
        content.length,
        !!thumbnail,
      );
      // Parsing happens outside the write transaction. Lock and check the
      // selected source again before persisting any new bytes.
      await source?.recheck(tx);
      if (root) await writeAttachmentFile(root, key!, content);
      // A fresh id prevents stale previews and knowledge entries from silently
      // changing document. Keep the old file until commit succeeds.
      if (previous) await this.retire(tx, c, s, previous.id);
      const [row] = await tx.$queryRaw<AttachmentRow[]>`
        INSERT INTO record_attachments(id,tenant_id,record_id,filename,byte_size,content,storage_key,created_by_member_id,parse_status,parse_error,extracted_text,object_id,field_id,position,thumbnail)
        VALUES (${id}::uuid,${c.tenantId}::uuid,${s.recordId}::uuid,${filename},${content.length},${root ? null : content},${key ?? null},${c.memberId}::uuid,${status},NULL,NULL,${field ? s.objectId : null}::uuid,${fieldId ?? null}::uuid,${position},${thumbnail})
        RETURNING id,filename,byte_size AS "byteSize",created_at AS "createdAt",field_id AS "fieldId",thumbnail IS NOT NULL AS "isImage"`;
      await enqueueParse(tx, c, id, id, filename);
      await this.audit.append(tx, {
        tenantId: c.tenantId,
        actorId: c.userId,
        actorType: 'USER',
        action: source
          ? 'attachment.copied'
          : previous
            ? 'attachment.replaced'
            : 'attachment.created',
        resourceType: 'record_attachment',
        resourceId: id,
        ...(previous ? { before: { attachmentId: previous.id } } : {}),
        after: {
          recordId: s.recordId,
          filename,
          byteSize: content.length,
          ...(source
            ? { sourceFileId: source.fileId, sourceVersionId: source.versionId }
            : {}),
          fieldId: fieldId ?? null,
        },
        ...meta,
      });
      return { row, oldKey: previous?.storageKey };
    });
    const { row, oldKey } = await work.catch(async (error: unknown) => {
      await discardFile(root, key);
      throw error;
    });
    await discardFile(root, oldKey);
    return row;
  }
  order(
    c: TenantContext,
    s: AttachmentScope,
    { fieldId, ids }: AttachmentOrderDto,
    meta: AttachmentMeta,
  ) {
    return this.runner.withTenant(c, async (tx) => {
      const access = await this.lock(tx, c, s, true);
      access.writable(fieldId);
      const current = await tx.$queryRaw<Array<{ id: string }>>`
        SELECT id FROM record_attachments
        WHERE tenant_id=${c.tenantId}::uuid AND record_id=${s.recordId}::uuid AND field_id=${fieldId}::uuid AND deleted_at IS NULL
        ORDER BY position,created_at DESC,id FOR UPDATE`;
      if (
        current.length !== ids.length ||
        current.some((item) => !ids.includes(item.id))
      )
        throw staleCell();
      await tx.$executeRaw`UPDATE record_attachments SET position=array_position(${ids}::uuid[],id)
        WHERE tenant_id=${c.tenantId}::uuid AND record_id=${s.recordId}::uuid AND field_id=${fieldId}::uuid AND deleted_at IS NULL`;
      await this.audit.append(tx, {
        tenantId: c.tenantId,
        actorId: c.userId,
        actorType: 'USER',
        action: 'attachment.reordered',
        resourceType: 'record',
        resourceId: s.recordId,
        before: { fieldId, ids: current.map((item) => item.id) },
        after: { fieldId, ids },
        ...meta,
      });
    });
  }
  thumbnail(c: TenantContext, s: AttachmentScope, id: string) {
    return this.runner.withTenant(c, async (tx) => {
      const { visibleIds } = await this.lock(tx, c, s);
      const [row] = await tx.$queryRaw<Array<{ thumbnail: Buffer | null }>>`
        SELECT thumbnail FROM record_attachments
        WHERE id=${id}::uuid AND tenant_id=${c.tenantId}::uuid AND record_id=${s.recordId}::uuid AND deleted_at IS NULL
        AND (field_id IS NULL OR field_id=ANY(${visibleIds}::uuid[]))`;
      if (!row?.thumbnail) throw new ApiException('RECORD_NOT_FOUND', 404);
      return row.thumbnail;
    });
  }
  download(c: TenantContext, s: AttachmentScope, id: string) {
    return this.runner.withTenant(c, async (tx) => {
      const { visibleIds } = await this.lock(tx, c, s);
      const [row] = await tx.$queryRaw<AttachmentRow[]>`
        SELECT id,filename,byte_size AS "byteSize",created_at AS "createdAt",content,storage_key AS "storageKey",field_id AS "fieldId",thumbnail IS NOT NULL AS "isImage"
        FROM record_attachments WHERE id=${id}::uuid AND tenant_id=${c.tenantId}::uuid AND record_id=${s.recordId}::uuid AND deleted_at IS NULL
        AND (field_id IS NULL OR field_id=ANY(${visibleIds}::uuid[]))`;
      if (!row) throw new ApiException('RECORD_NOT_FOUND', 404);
      if (row.storageKey) {
        const root = attachmentStorageRoot();
        if (!root)
          throw new ApiException('VALIDATION_FAILED', 500, {
            message: '附件存储未配置。',
          });
        try {
          row.content = await readFile(
            attachmentStoragePath(root, row.storageKey),
          );
        } catch {
          throw new ApiException('RECORD_NOT_FOUND', 404);
        }
      }
      return row;
    });
  }
  private async retire(
    tx: Prisma.TransactionClient,
    c: TenantContext,
    s: AttachmentScope,
    id: string,
  ) {
    const count = await tx.$executeRaw`UPDATE record_attachments
      SET content=NULL,storage_key=NULL,thumbnail=NULL,extracted_text=NULL,parse_error=NULL,parse_metadata=NULL,parser_revision=NULL,deleted_at=now()
      WHERE id=${id}::uuid AND tenant_id=${c.tenantId}::uuid AND record_id=${s.recordId}::uuid AND deleted_at IS NULL`;
    if (count !== 1) throw new ApiException('RECORD_NOT_FOUND', 404);
    await tx.$executeRaw`DELETE FROM file_search_chunks WHERE tenant_id=${c.tenantId}::uuid AND attachment_id=${id}::uuid`;
  }
  async remove(
    c: TenantContext,
    s: AttachmentScope,
    id: string,
    meta: AttachmentMeta,
  ) {
    const root = attachmentStorageRoot();
    const storageKey = await this.runner.withTenant(c, async (tx) => {
      const access = await this.lock(tx, c, s, true);
      const [existing] = await tx.$queryRaw<
        Array<Pick<StoredAttachment, 'fieldId' | 'storageKey'>>
      >`
        SELECT field_id AS "fieldId",storage_key AS "storageKey" FROM record_attachments
        WHERE id=${id}::uuid AND tenant_id=${c.tenantId}::uuid AND record_id=${s.recordId}::uuid AND deleted_at IS NULL FOR UPDATE`;
      if (!existing) throw new ApiException('RECORD_NOT_FOUND', 404);
      access.writable(existing.fieldId);
      await this.retire(tx, c, s, id);
      await this.audit.append(tx, {
        tenantId: c.tenantId,
        actorId: c.userId,
        actorType: 'USER',
        action: 'attachment.deleted',
        resourceType: 'record_attachment',
        resourceId: id,
        after: { recordId: s.recordId, fieldId: existing.fieldId },
        ...meta,
      });
      return existing.storageKey;
    });
    await discardFile(root, storageKey);
  }
}
