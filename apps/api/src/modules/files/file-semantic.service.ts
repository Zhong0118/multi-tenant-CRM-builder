import { enqueueEmbedding, lockConsent } from './embedding-queue';
import { Injectable } from '@nestjs/common';
import { ApiException } from '../../common/errors/api.exception';
import type { TenantContext } from '../../common/tenancy/tenant-context';
import { KnowledgeEmbeddingService } from '../ai/governance/knowledge-embedding.service';
import type { AttachmentMeta } from '../attachments/attachments.repository';
import { AuditService } from '../audit/audit.service';
import { FilesService, managedEntry } from './files.service';
import { searchIdentifier } from './knowledge-search';
import {
  FileQueryDto,
  type FilesPageDto,
  type FileSemanticQueryDto,
  type FileSemanticStatusDto,
  type FileIndexControlDto,
} from './files.dto';
import { indexKey, SemanticAccessService } from './semantic-access';
import { changed, indexStatus, vectorStorage } from './vector-index';
import { canSearchVectors, searchVectors } from './vector-search';

@Injectable()
export class FileSemanticService {
  constructor(
    private readonly files: FilesService,
    private readonly access: SemanticAccessService,
    private readonly embeddings: KnowledgeEmbeddingService,
    private readonly audit: AuditService,
  ) {}

  async list(ctx: TenantContext, query: FileQueryDto): Promise<FilesPageDto> {
    const page = await this.files.list(ctx, query);
    if (!query.library || !page.textEnabled) return page;
    const access = await this.access
      .resolve(ctx, query.library)
      .catch(() => undefined);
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
        const job = await tx.backgroundJob.findFirst({
          where: {
            tenantId: ctx.tenantId,
            kind: 'KNOWLEDGE_EMBED',
            entryId,
            sourceId: versionId,
            modelKey: access?.config.modelKey,
            grantId: access?.grantId,
          },
          orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
          select: { id: true, status: true, lastErrorCode: true },
        });
        return {
          ...status,
          config,
          jobId: job?.id,
          jobStatus: job?.status,
          errorCode: job?.lastErrorCode ?? undefined,
        };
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
        await tx.$executeRaw`DELETE FROM file_vector_indexes WHERE tenant_id=${ctx.tenantId}::uuid AND entry_id=${entryId}::uuid`;
        await tx.$executeRaw`UPDATE file_knowledge_entries SET auto_index_excluded=true,vector_epoch=crm_uuid_v7()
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
      },
    );
  }

  async build(
    ctx: TenantContext,
    id: string,
    versionId: string,
    confirmation: string,
  ) {
    const access = await this.access.resolve(ctx);
    if (!access?.grantId || !access.config.canIndex) throw changed();
    const grantId = access.grantId;
    await this.files.run(ctx, async (tx) => {
      await lockConsent(tx, ctx);
      const entry = await managedEntry(tx, ctx, id, versionId);
      if (confirmation !== (await indexKey(tx, access, entry.id)))
        throw changed();
      await this.access.check(tx, ctx, access, 'knowledge_index');
      const { completed, total } = await indexStatus(
        tx,
        { tenantId: ctx.tenantId, entryId: entry.id, sourceId: versionId },
        access.config.modelKey,
      );
      if (completed < total)
        await enqueueEmbedding(
          tx,
          ctx,
          id,
          versionId,
          entry,
          access.config.modelKey,
          grantId,
        );
    });
    return this.status(ctx, id, versionId);
  }

  async control(
    ctx: TenantContext,
    id: string,
    versionId: string,
    { jobId, action }: FileIndexControlDto,
  ) {
    await this.files.withManagedEntry(
      ctx,
      id,
      versionId,
      async (tx, entryId) => {
        const where = {
          tenantId: ctx.tenantId,
          id: jobId,
          entryId,
          sourceId: versionId,
          kind: 'KNOWLEDGE_EMBED',
        };
        if (action === 'cancel') {
          const job = await tx.backgroundJob.findFirst({
            where: {
              ...where,
              status: { in: ['QUEUED', 'RUNNING', 'PAUSED'] },
            },
          });
          if (!job) throw changed();
          await tx.$executeRaw`UPDATE file_knowledge_entries SET vector_epoch=crm_uuid_v7() WHERE id=${entryId}::uuid`;
          return;
        }
        const resume = action === 'resume';
        const { count } = await tx.backgroundJob.updateMany({
          where: {
            ...where,
            status: { in: resume ? ['PAUSED'] : ['QUEUED', 'RUNNING'] },
            cancelRequestedAt: null,
          },
          data: {
            status: resume ? 'QUEUED' : 'PAUSED',
            leaseToken: null,
            leaseUntil: null,
            updatedAt: new Date(),
            retryable: false,
            lastErrorCode: null,
            ...(resume ? { attempts: 0, dueAt: new Date() } : {}),
          },
        });
        if (!count) throw changed();
      },
    );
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
    return this.searchPage(
      ctx,
      query,
      input.mode ?? 'semantic',
      input.modelKey,
    );
  }

  async searchPage(
    ctx: TenantContext,
    query: FileQueryDto & { q: string },
    mode: 'semantic' | 'hybrid',
    confirmedKey?: string,
    beforeSend?: () => Promise<void>,
  ): Promise<FilesPageDto> {
    const fallback = async (reason: string): Promise<FilesPageDto> => ({
      ...(await this.files.list(ctx, query)),
      semanticMode: 'keyword',
      semanticReason: reason,
    });

    if (mode === 'hybrid' && searchIdentifier(query.q))
      return fallback('识别到完整编号，已按编号精确查找，未调用模型。');
    try {
      const access = await this.access.resolve(ctx);
      const key = confirmedKey ?? access?.config.modelKey;
      if (!access?.grantId || !key || access.config.modelKey !== key)
        return fallback('语义检索未启用或模型已变更，已按关键词查找。');
      const available = () =>
        this.files.run(ctx, async (tx) => {
          await this.access.check(tx, ctx, access, 'knowledge_search');
          return canSearchVectors(tx, ctx, query, key);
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
          await beforeSend?.();
        },
      );
      if ((await this.access.resolve(ctx))?.config.modelKey !== key)
        throw changed();
      const result = await this.files.run(ctx, async (tx) => {
        await this.access.check(tx, ctx, access, 'knowledge_search');
        return searchVectors(tx, ctx, query, key, vector, mode);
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
