import {
  hash,
  embeddingKey,
  consentScope,
  lockConsent,
} from './embedding-queue';
import { Injectable } from '@nestjs/common';
import type { Prisma } from '@crm/database';
import { ApiException } from '../../common/errors/api.exception';
import type { TenantContext } from '../../common/tenancy/tenant-context';
import { DatabaseContextRunner } from '../../infrastructure/database/context-runner';
import { AiLedgerService } from '../ai/governance/ai-ledger.service';
import {
  KnowledgeEmbeddingService,
  type KnowledgeEmbeddingModel,
} from '../ai/governance/knowledge-embedding.service';
import type { AttachmentMeta } from '../attachments/attachments.repository';
import { fileTextEnabled } from '../attachments/file-text';
import { AuditService } from '../audit/audit.service';
import type {
  FileSemanticAccessDto,
  FileSemanticConfigDto,
  FileAutomationDto,
  Library,
} from './files.dto';
import { FilesService } from './files.service';
import { changed, vectorStorage } from './vector-index';

type Tx = Prisma.TransactionClient;
export type SemanticAccess = {
  model: KnowledgeEmbeddingModel;
  config: FileSemanticConfigDto;
  grantId?: string;
};
const enabled = () =>
  fileTextEnabled() && process.env.FILE_VECTOR_ENABLED === 'true';
// Index consent binds to this exact bookmark and tenant authorization. A
// removed/re-added bookmark or deleted index cannot resume an earlier batch.
export async function indexKey(
  tx: Tx,
  access: SemanticAccess,
  entryId: string,
) {
  const [entry] = await tx.$queryRaw<{ epoch: string | null }[]>`
    SELECT vector_epoch AS epoch FROM file_knowledge_entries WHERE id=${entryId}::uuid`;
  if (!entry) throw changed();
  return hash(
    access.config.modelKey,
    access.grantId,
    entryId,
    entry.epoch ?? undefined,
  );
}

@Injectable()
export class SemanticAccessService {
  constructor(
    private readonly db: DatabaseContextRunner,
    private readonly files: FilesService,
    private readonly ledger: AiLedgerService,
    private readonly embeddings: KnowledgeEmbeddingService,
    private readonly audit: AuditService,
  ) {}

  private async grant(tx: Tx, ctx: TenantContext, key: string) {
    const [row] = await tx.$queryRaw<
      { id: string }[]
    >`SELECT grant_id AS id FROM file_semantic_access
      WHERE tenant_id=${ctx.tenantId}::uuid AND model_key=${key}`;
    return row?.id;
  }

  async resolve(
    ctx: TenantContext,
    library?: Library,
  ): Promise<SemanticAccess | undefined> {
    if (!enabled()) return;
    const features = await this.ledger.features(ctx);
    if (
      !features.includes('knowledge_search') ||
      !(await this.db.withTenant(ctx, vectorStorage))
    )
      return;
    const model = await this.embeddings.current(ctx);
    if (!model) return;
    // Version the chunk format and input template alongside the assignment.
    const modelKey = embeddingKey(model);
    const grantId = await this.db.withTenant(ctx, (tx) =>
      this.grant(tx, ctx, modelKey),
    );
    return {
      model,
      grantId,
      config: {
        modelKey,
        automatic:
          library && grantId
            ? !!(await this.db.withTenant(ctx, (tx) =>
                tx.knowledgeAutomationConsent.findFirst({
                  where: { ...consentScope(ctx, library), grantId, modelKey },
                }),
              ))
            : undefined,
        enabled: Boolean(grantId),
        provider: model.provider,
        model: model.model,
        canIndex: features.includes('knowledge_index'),
      },
    };
  }

  async check(
    tx: Tx,
    ctx: TenantContext,
    access: SemanticAccess,
    feature: 'knowledge_index' | 'knowledge_search',
  ) {
    if (
      !enabled() ||
      !access.grantId ||
      (await this.grant(tx, ctx, access.config.modelKey)) !== access.grantId
    )
      throw changed();
    await this.ledger.assertFeature(ctx, feature, tx);
  }

  async automate(
    ctx: TenantContext,
    dto: FileAutomationDto,
    meta: AttachmentMeta,
  ) {
    if (dto.library === 'COMPANY' && ctx.role !== 'TENANT_ADMIN')
      throw new ApiException('OBJECT_ACTION_FORBIDDEN', 403);
    const access = await this.resolve(ctx);
    if (!access?.grantId || access.config.modelKey !== dto.modelKey)
      throw changed();
    const grantId = access.grantId;
    await this.files.run(ctx, async (tx) => {
      await lockConsent(tx, ctx, true);
      if (dto.enabled) await this.check(tx, ctx, access, 'knowledge_index');
      const scope = consentScope(ctx, dto.library);
      const current = await tx.knowledgeAutomationConsent.findFirst({
        where: scope,
      });
      if (
        dto.enabled &&
        current?.grantId === grantId &&
        current.modelKey === dto.modelKey
      )
        return;
      await tx.knowledgeAutomationConsent.deleteMany({ where: scope });
      if (dto.enabled)
        await tx.knowledgeAutomationConsent.create({
          data: { ...scope, grantId, modelKey: dto.modelKey },
        });
      await this.audit.append(tx, {
        ...meta,
        tenantId: ctx.tenantId,
        actorType: 'USER',
        actorId: ctx.userId,
        resourceType:
          dto.library === 'COMPANY' ? 'tenant' : 'personal_workspace_file',
        resourceId: scope.ownerUserId ?? ctx.tenantId,
        action: 'file.semantic_automation',
        after: {
          library: dto.library,
          enabled: dto.enabled,
          modelKey: dto.modelKey,
        },
      });
    });
  }

  async set(
    ctx: TenantContext,
    dto: FileSemanticAccessDto,
    meta: AttachmentMeta,
  ) {
    if (ctx.role !== 'TENANT_ADMIN')
      throw new ApiException('OBJECT_ACTION_FORBIDDEN', 403);
    if (
      dto.enabled &&
      (await this.resolve(ctx))?.config.modelKey !== dto.modelKey
    )
      throw changed();
    await this.files.run(ctx, async (tx) => {
      await lockConsent(tx, ctx, true);
      if (!(await vectorStorage(tx))) throw changed();
      if (dto.enabled)
        await this.ledger.assertFeature(ctx, 'knowledge_search', tx);
      const affected = dto.enabled
        ? await tx.$executeRaw`INSERT INTO file_semantic_access AS a (tenant_id,model_key)
            VALUES (${ctx.tenantId}::uuid,${dto.modelKey}) ON CONFLICT (tenant_id) DO UPDATE
            SET model_key=excluded.model_key,grant_id=excluded.grant_id WHERE a.model_key<>excluded.model_key`
        : await tx.$executeRaw`DELETE FROM file_semantic_access WHERE tenant_id=${ctx.tenantId}::uuid AND model_key=${dto.modelKey}`;
      if (affected) {
        await tx.$executeRaw`UPDATE background_jobs SET status='CANCELLED',lease_until=NULL,lease_token=NULL,
          finished_at=clock_timestamp(),expires_at=clock_timestamp()+interval '7 days',updated_at=clock_timestamp(),retryable=false
          WHERE tenant_id=${ctx.tenantId}::uuid AND kind='KNOWLEDGE_EMBED' AND status IN ('QUEUED','RUNNING','PAUSED')`;
        await this.audit.append(tx, {
          ...meta,
          tenantId: ctx.tenantId,
          actorType: 'USER',
          actorId: ctx.userId,
          resourceType: 'tenant',
          resourceId: ctx.tenantId,
          action: 'file.semantic_access',
          after: { enabled: dto.enabled, modelKey: dto.modelKey },
        });
      }
    });
  }
}
