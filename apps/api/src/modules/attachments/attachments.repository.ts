import {
  recordOwnerFilter,
  recordOwnerIds,
  type RecordOwnerFilter,
} from '../objects/record-read-scope';
import { canReadPublicPool } from '../records/record-list-query';
import { lockRuntimeObjectConfiguration } from '../objects/object-configuration-lock';
import { resolveReadableObjectByIdInTransaction } from '../objects/published-object-transaction';
import { Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { readFile, unlink } from 'node:fs/promises';
import {
  attachmentStorageRoot,
  attachmentStorageKey,
  attachmentStoragePath,
  writeAttachmentFile,
} from './attachment-storage';
import type { Prisma } from '@crm/database';
import { DatabaseContextRunner } from '../../infrastructure/database/context-runner';
import type { TenantContext } from '../../common/tenancy/tenant-context';
import { ApiException } from '../../common/errors/api.exception';
import { AuditService } from '../audit/audit.service';
import { extractFileText } from './file-text';
export interface AttachmentScope {
  objectId: string;
  recordId: string;
  ownerId?: RecordOwnerFilter;
}
export interface AttachmentRow {
  id: string;
  filename: string;
  byteSize: number;
  createdAt: Date;
  content?: Buffer;
  storageKey?: string;
}
export interface AttachmentMeta {
  requestId: string;
  ip?: string;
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
    const ownerIds = recordOwnerIds(
      recordOwnerFilter(resolved.access, c.memberId, write),
    );
    const actors = await tx.$queryRaw<
      Array<{ role: string }>
    >`SELECT m.role FROM tenant_members m JOIN users u ON u.id=m.user_id WHERE m.tenant_id=${c.tenantId}::uuid AND m.id=${c.memberId}::uuid AND m.status='ACTIVE' AND u.status='ACTIVE' FOR NO KEY UPDATE OF m`;
    if (!actors.length || actors[0].role !== c.role)
      throw new ApiException('WORKSPACE_FORBIDDEN', 403);
    const rows = await tx.$queryRaw<
      Array<{ id: string; inPublicPool: boolean }>
    >`SELECT id, in_public_pool AS "inPublicPool" FROM records WHERE tenant_id=${c.tenantId}::uuid AND object_id=${s.objectId}::uuid AND id=${s.recordId}::uuid AND deleted_at IS NULL AND ((${!write && canReadPublicPool(resolved)} AND in_public_pool) OR (${ownerIds}::uuid[] IS NULL OR owner_member_id=ANY(${ownerIds}::uuid[]))) FOR UPDATE`;
    if (!rows.length) throw new ApiException('RECORD_NOT_FOUND', 404);
    if (write && rows[0].inPublicPool && c.role !== 'TENANT_ADMIN')
      throw new ApiException('OBJECT_ACTION_FORBIDDEN', 403);
  }
  list(c: TenantContext, s: AttachmentScope) {
    return this.runner.withTenant(c, async (tx) => {
      await this.lock(tx, c, s);
      return tx.$queryRaw<
        AttachmentRow[]
      >`SELECT id,filename,byte_size AS "byteSize",created_at AS "createdAt" FROM record_attachments WHERE tenant_id=${c.tenantId}::uuid AND record_id=${s.recordId}::uuid AND deleted_at IS NULL ORDER BY created_at DESC,id LIMIT 10`;
    });
  }
  async create(
    c: TenantContext,
    s: AttachmentScope,
    filename: string,
    content: Buffer,
    meta: AttachmentMeta,
  ) {
    const root = attachmentStorageRoot();
    const id = randomUUID();
    const key = root ? attachmentStorageKey(c.tenantId, id) : undefined;
    const parsed = await extractFileText(filename, content);
    const work = this.runner.withTenant(c, async (tx) => {
      await this.lock(tx, c, s, true);
      const [quota] = await tx.$queryRaw<
        Array<{ count: number; bytes: number }>
      >`SELECT count(*)::int AS count,coalesce(sum(byte_size),0)::int AS bytes FROM record_attachments WHERE tenant_id=${c.tenantId}::uuid AND record_id=${s.recordId}::uuid AND deleted_at IS NULL`;
      if (quota.count >= 10 || quota.bytes + content.length > 25 * 1024 * 1024)
        throw new ApiException('VALIDATION_FAILED', 400, {
          message: '每条记录最多 10 个附件，总计不超过 25 MB。',
        });
      if (root) await writeAttachmentFile(root, key!, content);
      const [row] = await tx.$queryRaw<
        AttachmentRow[]
      >`INSERT INTO record_attachments(id,tenant_id,record_id,filename,byte_size,content,storage_key,created_by_member_id,parse_status,parse_error,extracted_text)
        VALUES (${id}::uuid,${c.tenantId}::uuid,${s.recordId}::uuid,${filename},${content.length},${root ? null : content},${key ?? null},${c.memberId}::uuid,${parsed.status},${parsed.error},${parsed.text})
        RETURNING id,filename,byte_size AS "byteSize",created_at AS "createdAt"`;
      await this.audit.append(tx, {
        tenantId: c.tenantId,
        actorId: c.userId,
        actorType: 'USER',
        action: 'attachment.created',
        resourceType: 'record_attachment',
        resourceId: id,
        after: { recordId: s.recordId, filename, byteSize: content.length },
        ...meta,
      });
      return row;
    });
    try {
      return await work;
    } catch (error) {
      if (root)
        await unlink(attachmentStoragePath(root, key!)).catch(() => undefined);
      throw error;
    }
  }
  download(c: TenantContext, s: AttachmentScope, id: string) {
    return this.runner.withTenant(c, async (tx) => {
      await this.lock(tx, c, s);
      const [row] = await tx.$queryRaw<
        AttachmentRow[]
      >`SELECT id,filename,byte_size AS "byteSize",created_at AS "createdAt",content,storage_key AS "storageKey" FROM record_attachments WHERE id=${id}::uuid AND tenant_id=${c.tenantId}::uuid AND record_id=${s.recordId}::uuid AND deleted_at IS NULL`;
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
  async remove(
    c: TenantContext,
    s: AttachmentScope,
    id: string,
    meta: AttachmentMeta,
  ) {
    const root = attachmentStorageRoot();
    const storageKey = await this.runner.withTenant(c, async (tx) => {
      await this.lock(tx, c, s, true);
      const [existing] = await tx.$queryRaw<
        Array<{ storageKey?: string }>
      >`SELECT storage_key AS "storageKey" FROM record_attachments WHERE id=${id}::uuid AND tenant_id=${c.tenantId}::uuid AND record_id=${s.recordId}::uuid AND deleted_at IS NULL FOR UPDATE`;
      if (!existing) throw new ApiException('RECORD_NOT_FOUND', 404);
      const count =
        await tx.$executeRaw`UPDATE record_attachments SET content=NULL,storage_key=NULL,extracted_text=NULL,parse_error=NULL,deleted_at=now() WHERE id=${id}::uuid AND tenant_id=${c.tenantId}::uuid AND record_id=${s.recordId}::uuid AND deleted_at IS NULL`;
      if (count !== 1) throw new ApiException('RECORD_NOT_FOUND', 404);
      await tx.$executeRaw`DELETE FROM file_search_chunks WHERE tenant_id=${c.tenantId}::uuid AND attachment_id=${id}::uuid`;
      await this.audit.append(tx, {
        tenantId: c.tenantId,
        actorId: c.userId,
        actorType: 'USER',
        action: 'attachment.deleted',
        resourceType: 'record_attachment',
        resourceId: id,
        after: { recordId: s.recordId },
        ...meta,
      });
      return existing.storageKey;
    });
    if (root && storageKey)
      await unlink(attachmentStoragePath(root, storageKey)).catch(
        () => undefined,
      );
  }
}
