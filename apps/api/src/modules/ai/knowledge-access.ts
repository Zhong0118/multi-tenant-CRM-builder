import { Inject, Injectable } from '@nestjs/common';
import { ApiException } from '../../common/errors/api.exception';
import type { TenantContext } from '../../common/tenancy/tenant-context';
import { DatabaseContextRunner } from '../../infrastructure/database/context-runner';
import type { AttachmentMeta } from '../attachments/attachments.repository';
import { fileTextEnabled } from '../attachments/file-text';
import { AuditService } from '../audit/audit.service';
import { recordRolledBackDenial } from './ai-governance-error';
import { AI_PROVIDER, type AiProvider } from './ai-provider';
import { lockActiveMember } from './conversation.repository';
import type { KnowledgeConfigDto } from './dto/knowledge.dto';
import { AiLedgerService } from './governance/ai-ledger.service';

const changed = () =>
  new ApiException('VALIDATION_FAILED', 409, {
    message: '知识库问答授权或文字模型已变化，请刷新后重新确认。',
  });

@Injectable()
export class KnowledgeAccessService {
  constructor(
    @Inject(AI_PROVIDER) private readonly models: AiProvider,
    private readonly db: DatabaseContextRunner,
    private readonly ledger: AiLedgerService,
    private readonly audit: AuditService,
  ) {}

  private grant(ctx: TenantContext, key: string) {
    return this.db.withTenant(ctx, async (tx) => {
      const [row] = await tx.$queryRaw<{ id: string }[]>`SELECT grant_id AS id
        FROM file_answer_access WHERE tenant_id=${ctx.tenantId}::uuid AND model_key=${key}`;
      return row?.id;
    });
  }

  async config(ctx: TenantContext): Promise<KnowledgeConfigDto> {
    const canManage = ctx.role === 'TENANT_ADMIN';
    const off = { enabled: false, canManage };
    if (
      !fileTextEnabled() ||
      !(await this.ledger.features(ctx)).includes('assistant')
    )
      return off;
    const provider = await this.models.resolveText?.(ctx);
    if (
      !provider?.modelKey ||
      !provider.knowledgeModelKey ||
      !provider.generateKnowledge
    )
      return off;
    const modelKey = provider.knowledgeModelKey;
    const enabled = Boolean(await this.grant(ctx, modelKey));
    if (!enabled && !canManage) return off;
    return {
      enabled,
      canManage,
      modelKey,
      provider: provider.providerKey,
      model: provider.modelKey,
    };
  }

  private async current(ctx: TenantContext, modelKey: string) {
    if (!fileTextEnabled()) throw changed();
    const provider = await this.models.resolveText?.(ctx);
    if (
      !provider?.modelKey ||
      provider.knowledgeModelKey !== modelKey ||
      !provider.generateKnowledge
    )
      throw changed();
    return provider;
  }

  async require(ctx: TenantContext, modelKey: string) {
    await this.ledger.assertFeature(ctx, 'assistant');
    const provider = await this.current(ctx, modelKey);
    const grantId = await this.grant(ctx, modelKey);
    if (!grantId) throw changed();
    return { provider, grantId };
  }

  async set(
    ctx: TenantContext,
    dto: { enabled: boolean; modelKey: string },
    meta: AttachmentMeta,
  ) {
    if (ctx.role !== 'TENANT_ADMIN')
      throw new ApiException('OBJECT_ACTION_FORBIDDEN', 403);
    if (dto.enabled) await this.current(ctx, dto.modelKey);
    return this.db
      .withTenant(ctx, async (tx) => {
        await lockActiveMember(tx, ctx);
        if (dto.enabled) await this.ledger.assertFeature(ctx, 'assistant', tx);
        const affected = dto.enabled
          ? await tx.$executeRaw`INSERT INTO file_answer_access AS a(tenant_id,model_key)
            VALUES (${ctx.tenantId}::uuid,${dto.modelKey}) ON CONFLICT (tenant_id) DO UPDATE
            SET model_key=excluded.model_key,grant_id=excluded.grant_id WHERE a.model_key<>excluded.model_key`
          : await tx.$executeRaw`DELETE FROM file_answer_access WHERE tenant_id=${ctx.tenantId}::uuid AND model_key=${dto.modelKey}`;
        if (affected)
          await this.audit.append(tx, {
            ...meta,
            tenantId: ctx.tenantId,
            actorType: 'USER',
            actorId: ctx.userId,
            resourceType: 'tenant',
            resourceId: ctx.tenantId,
            action: 'file.answer_access',
            after: { enabled: dto.enabled, modelKey: dto.modelKey },
          });
      })
      .catch((error: unknown) =>
        recordRolledBackDenial(this.ledger, ctx, 'assistant', error),
      );
  }
}
