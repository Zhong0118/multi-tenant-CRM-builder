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
import type {
  AssistantKnowledgeAccessDto,
  KnowledgeConfigDto,
} from './dto/knowledge.dto';
import { KnowledgeRerankService } from './governance/knowledge-rerank.service';
import { AiLedgerService } from './governance/ai-ledger.service';

const changed = () =>
  new ApiException('VALIDATION_FAILED', 409, {
    message: '知识库问答授权或模型已变化，请刷新后重新确认。',
  });

@Injectable()
export class KnowledgeAccessService {
  constructor(
    @Inject(AI_PROVIDER) private readonly models: AiProvider,
    private readonly db: DatabaseContextRunner,
    private readonly ledger: AiLedgerService,
    private readonly audit: AuditService,
    private readonly rerank: KnowledgeRerankService,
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
    const off = {
      enabled: false,
      assistantEnabled: false,
      personalEnabled: false,
      canManage,
    };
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
    const assistant = await this.assistantGrant(ctx, modelKey);
    if (!enabled && !canManage && !assistant) return off;
    return {
      ...(await this.rerank.current(ctx)),
      enabled,
      assistantEnabled: !!assistant,
      personalEnabled: !!assistant?.personal,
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

  async assistantGrant(ctx: TenantContext, modelKey: string) {
    if (!fileTextEnabled()) return;
    return this.db.withTenant(ctx, async (tx) => {
      const [row] = await tx.$queryRaw<
        { grantId: string; personal: boolean; rerankKey: string | null }[]
      >`
        SELECT a.grant_id AS "grantId",a.rerank_key AS "rerankKey",p.member_id IS NOT NULL AS personal
        FROM assistant_knowledge_access a LEFT JOIN assistant_personal_knowledge p
          ON p.tenant_id=a.tenant_id AND p.grant_id=a.grant_id AND p.member_id=${ctx.memberId}::uuid
        WHERE a.tenant_id=${ctx.tenantId}::uuid AND a.model_key=${modelKey}`;
      return row;
    });
  }

  async checkAssistant(
    ctx: TenantContext,
    modelKey: string,
    grantId: string,
    personal: boolean,
  ) {
    await this.ledger.assertFeature(ctx, 'assistant');
    await this.current(ctx, modelKey);
    const grant = await this.assistantGrant(ctx, modelKey);
    if (!grant || grant.grantId !== grantId || (personal && !grant.personal))
      throw new ApiException('OBJECT_ACTION_FORBIDDEN', 403);
  }

  async setAssistant(
    ctx: TenantContext,
    dto: AssistantKnowledgeAccessDto,
    meta: AttachmentMeta,
  ) {
    const company = dto.library === 'COMPANY';
    if (company && ctx.role !== 'TENANT_ADMIN')
      throw new ApiException('OBJECT_ACTION_FORBIDDEN', 403);
    const { tenantId, memberId } = ctx;
    const { modelKey, enabled } = dto;
    return this.db
      .withTenant(ctx, async (tx) => {
        await lockActiveMember(tx, ctx);
        if (enabled) {
          await this.ledger.assertFeature(ctx, 'assistant', tx);
          await this.current(ctx, modelKey);
          // assertFeature holds the shared settings lock until commit. Bind
          // consent to the model actually displayed before the PUT.
          if ((await this.rerank.current(ctx, tx))?.rerankKey !== dto.rerankKey)
            throw changed();
        }
        let affected: number;
        if (company) {
          if (enabled)
            await tx.$executeRaw`DELETE FROM assistant_knowledge_access WHERE tenant_id=${tenantId}::uuid AND model_key<>${modelKey}`;
          affected = enabled
            ? await tx.$executeRaw`INSERT INTO assistant_knowledge_access(tenant_id,model_key,rerank_key) VALUES (${tenantId}::uuid,${modelKey},${dto.rerankKey ?? null}) ON CONFLICT DO NOTHING`
            : await tx.$executeRaw`DELETE FROM assistant_knowledge_access WHERE tenant_id=${tenantId}::uuid AND model_key=${modelKey}`;
        } else {
          const grant = await tx.assistantKnowledgeAccess.findFirst({
            where: { tenantId, modelKey },
          });
          if (!grant) throw changed();
          const where = { tenantId, memberId, grantId: grant.grantId };
          affected = enabled
            ? (
                await tx.assistantPersonalKnowledge.createMany({
                  data: [where],
                  skipDuplicates: true,
                })
              ).count
            : (await tx.assistantPersonalKnowledge.deleteMany({ where })).count;
        }
        if (affected)
          await this.audit.append(tx, {
            ...meta,
            tenantId,
            actorType: 'USER',
            actorId: ctx.userId,
            resourceType: company ? 'tenant' : 'personal_workspace_file',
            resourceId: company ? tenantId : memberId,
            action: company
              ? 'file.assistant_access'
              : 'file.assistant_personal',
            after: { enabled, modelKey, rerankKey: dto.rerankKey },
          });
      })
      .catch((error: unknown) =>
        recordRolledBackDenial(this.ledger, ctx, 'assistant', error),
      );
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
