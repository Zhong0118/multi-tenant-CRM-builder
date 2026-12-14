import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { ApiException } from '../../common/errors/api.exception';
import type { TenantContext } from '../../common/tenancy/tenant-context';
import { DatabaseContextRunner } from '../../infrastructure/database/context-runner';
import { KnowledgeEmbeddingService } from '../ai/governance/knowledge-embedding.service';
import type { AttachmentMeta } from '../attachments/attachments.repository';
import { AuditService } from '../audit/audit.service';
import { FilesService } from './files.service';
import { searchIdentifier } from './knowledge-search';
import {
  FileQueryDto,
  type FilesPageDto,
  type FileSemanticQueryDto,
  type FileSemanticStatusDto,
} from './files.dto';
import { indexKey, SemanticAccessService } from './semantic-access';
import {
  assertLease,
  changed,
  claimBatch,
  indexStatus,
  releaseLease,
  saveBatch,
  vectorStorage,
  type VectorLease,
} from './vector-index';
import { canSearchVectors, searchVectors } from './vector-search';

@Injectable()
export class FileSemanticService {
  constructor(
    private readonly files: FilesService,
    private readonly db: DatabaseContextRunner,
    private readonly access: SemanticAccessService,
    private readonly embeddings: KnowledgeEmbeddingService,
    private readonly audit: AuditService,
  ) {}

  async list(ctx: TenantContext, query: FileQueryDto): Promise<FilesPageDto> {
    const page = await this.files.list(ctx, query);
    if (!query.library || !page.textEnabled) return page;
    const access = await this.access.resolve(ctx).catch(() => undefined);
    return access && (access.grantId || ctx.role === 'TENANT_ADMIN')
      ? { ...page, semantic: access.config }
      : page;
  }

  async status(
    ctx: TenantContext,
    id: string,
    versionId: string,
  ): Promise<FileSemanticStatusDto> {
    const access = await this.access.resolve(ctx).catch(() => undefined);
    return this.files.withManagedEntry(
      ctx,
      id,
      versionId,
      async (tx, entryId) => {
        if (!(await vectorStorage(tx)))
          return { total: 0, completed: 0, hasVectors: false, busy: false };
        const config =
          access?.grantId && access.config.canIndex
            ? {
                ...access.config,
                modelKey: await indexKey(tx, access, entryId),
              }
            : undefined;
        const status = await indexStatus(
          tx,
          { tenantId: ctx.tenantId, entryId, sourceId: versionId },
          access?.config.modelKey,
        );
        return { ...status, config };
      },
    );
  }

  async remove(
    ctx: TenantContext,
    id: string,
    versionId: string,
    meta: AttachmentMeta,
  ) {
    await this.files.withManagedEntry(
      ctx,
      id,
      versionId,
      async (tx, entryId, library) => {
        if (!(await vectorStorage(tx))) return;
        const count =
          await tx.$executeRaw`DELETE FROM file_vector_indexes WHERE tenant_id=${ctx.tenantId}::uuid AND entry_id=${entryId}::uuid`;
        if (count) {
          await tx.$executeRaw`UPDATE file_knowledge_entries SET vector_epoch=crm_uuid_v7()
            WHERE tenant_id=${ctx.tenantId}::uuid AND id=${entryId}::uuid`;
          await this.audit.append(tx, {
            ...meta,
            tenantId: ctx.tenantId,
            actorType: 'USER',
            actorId: ctx.userId,
            action: 'file.semantic_removed',
            resourceId: id,
            resourceType:
              library === 'PERSONAL'
                ? 'personal_workspace_file'
                : 'workspace_file',
            after: { versionId },
          });
        }
      },
    );
  }

  async build(
    ctx: TenantContext,
    id: string,
    versionId: string,
    confirmation: string,
    meta: AttachmentMeta,
  ) {
    const access = await this.access.resolve(ctx);
    if (!access?.grantId || !access.config.canIndex) throw changed();
    const batch = await this.files.withManagedEntry(
      ctx,
      id,
      versionId,
      async (tx, entryId) => {
        if (confirmation !== (await indexKey(tx, access, entryId)))
          throw changed();
        await this.access.check(tx, ctx, access, 'knowledge_index');
        const lease: VectorLease = {
          tenantId: ctx.tenantId,
          entryId,
          sourceId: versionId,
          key: access.config.modelKey,
          lease: randomUUID(),
        };
        const rows = await claimBatch(tx, lease);
        return { lease, rows };
      },
    );
    const { lease, rows } = batch;
    if (!rows.length) return this.status(ctx, id, versionId);
    const verify = (embeddings?: number[][]) =>
      this.files.withManagedEntry(
        ctx,
        id,
        versionId,
        async (tx, entryId, library) => {
          if (entryId !== lease.entryId) throw changed();
          await this.access.check(tx, ctx, access, 'knowledge_index');
          await assertLease(tx, lease);
          if (!embeddings) return;
          const ready = await saveBatch(
            tx,
            lease,
            rows.map((r) => r.start),
            embeddings,
          );
          if (ready)
            await this.audit.append(tx, {
              ...meta,
              tenantId: ctx.tenantId,
              actorType: 'USER',
              actorId: ctx.userId,
              action: 'file.semantic_indexed',
              resourceId: id,
              resourceType:
                library === 'PERSONAL'
                  ? 'personal_workspace_file'
                  : 'workspace_file',
              after: { versionId, modelKey: lease.key },
            });
        },
      );
    try {
      const vectors = await this.embeddings.embed(
        ctx,
        access.model,
        'knowledge_index',
        rows.map((r) => r.text),
        () => verify(),
      );
      if ((await this.access.resolve(ctx))?.config.modelKey !== lease.key)
        throw changed();
      await verify(vectors);
    } catch (error) {
      // The bounded lease also recovers from a process or connection loss.
      await this.db
        .withTenant(ctx, (tx) => releaseLease(tx, lease))
        .catch(() => undefined);
      throw error;
    }
    return this.status(ctx, id, versionId);
  }

  async search(
    ctx: TenantContext,
    input: FileSemanticQueryDto,
  ): Promise<FilesPageDto> {
    const query = Object.assign(new FileQueryDto(), {
      library: input.library,
      category: input.category,
      q: input.q.trim(),
    });
    const fallback = async (reason: string): Promise<FilesPageDto> => ({
      ...(await this.files.list(ctx, query)),
      semanticMode: 'keyword',
      semanticReason: reason,
    });
    const mode = input.mode ?? 'semantic';
    if (mode === 'hybrid' && searchIdentifier(query.q))
      return fallback('识别到完整编号，已按编号精确查找，未调用模型。');
    try {
      const access = await this.access.resolve(ctx);
      if (!access?.grantId || access.config.modelKey !== input.modelKey)
        return fallback('语义检索未启用或模型已变更，已按关键词查找。');
      const available = () =>
        this.files.run(ctx, async (tx) => {
          await this.access.check(tx, ctx, access, 'knowledge_search');
          return canSearchVectors(tx, ctx, query, input.modelKey);
        });
      if (!(await available()))
        return fallback('当前范围没有已完成的语义索引，已按关键词查找。');
      const [vector] = await this.embeddings.embed(
        ctx,
        access.model,
        'knowledge_search',
        [query.q],
        async () => {
          if (!(await available())) throw changed();
        },
      );
      if ((await this.access.resolve(ctx))?.config.modelKey !== input.modelKey)
        throw changed();
      const result = await this.files.run(ctx, async (tx) => {
        await this.access.check(tx, ctx, access, 'knowledge_search');
        return searchVectors(tx, ctx, query, input.modelKey, vector, mode);
      });
      if (!result.total) return fallback('可用资料已变更，已按关键词查找。');
      return {
        ...result,
        semanticMode: mode,
        page: 1,
        limit: query.limit,
        textEnabled: true,
      };
    } catch (error) {
      if (error instanceof ApiException && error.code === 'WORKSPACE_FORBIDDEN')
        throw error;
      return fallback(
        error instanceof ApiException && error.getStatus() === 429
          ? '已达调用或额度上限，已按关键词查找。'
          : '语义检索暂时不可用，已按关键词查找。',
      );
    }
  }
}
