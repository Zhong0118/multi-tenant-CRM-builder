import { KnowledgeRetrievalService } from '../files/knowledge-retrieval.service';
import { KnowledgeAccessService } from './knowledge-access';
import { verifyKnowledgeCommit } from './knowledge-evidence';
import type { WritingOptions } from '@crm/contracts';
import { Inject, Injectable, Optional } from '@nestjs/common';
import { z } from 'zod';
import { createHash } from 'node:crypto';
import { ApiException } from '../../common/errors/api.exception';
import type { TenantContext } from '../../common/tenancy/tenant-context';
import type { RecordsRepository } from '../records/records.repository';
import { RECORDS_REPOSITORY } from '../records/records.service';
import { AI_PROVIDER, type AiProvider } from './ai-provider';
import { AiLedgerService } from './governance/ai-ledger.service';
import { requireVisibleRecord } from '../records/record-command';
import { readTarget } from './assistant-question-data';
import { reportFacts, writingFacts } from './sales-draft-facts';
import {
  reportSystem,
  writingSystem,
  reportSchema,
  validateReport,
  validateWriting,
  writingOptions,
  writingTopics,
  writingSchema,
} from './sales-draft-output';

@Injectable()
export class SalesDraftsService {
  constructor(
    @Inject(RECORDS_REPOSITORY) private readonly records: RecordsRepository,
    private readonly ledger: AiLedgerService,
    @Inject(AI_PROVIDER) private readonly provider: AiProvider,
    @Optional() private readonly access?: KnowledgeAccessService,
    @Optional() private readonly retrieval?: KnowledgeRetrievalService,
  ) {}

  private async writingKnowledge(
    actor: TenantContext,
    options: WritingOptions,
    key?: string,
    signal?: AbortSignal,
  ) {
    const { supplement = '', knowledgeLibrary } = options;
    // Automatic searches use only topic keywords, never record fields.
    const topics = supplement.match(writingTopics);
    const query =
      topics?.join(' ') ||
      (options.purpose === 'quote'
        ? '报价'
        : knowledgeLibrary
          ? supplement.slice(0, 180)
          : '');
    if (!query && knowledgeLibrary)
      throw new ApiException('VALIDATION_FAILED', 400, {
        message: '请在补充中填写希望查阅的主题。',
      });
    if (!query) return;
    const access = this.access;
    const grant =
      key && access ? await access.assistantGrant(actor, key) : undefined;
    if (
      !grant ||
      !key ||
      !access ||
      !this.retrieval ||
      !(await this.ledger.features(actor)).includes('assistant')
    ) {
      if (knowledgeLibrary)
        throw new ApiException('OBJECT_ACTION_FORBIDDEN', 403);
      return;
    }
    const library =
      knowledgeLibrary ?? (grant.personal ? undefined : 'COMPANY');
    if (library === 'PERSONAL' && !grant.personal)
      throw new ApiException('OBJECT_ACTION_FORBIDDEN', 403);
    const authorize = () =>
      access.checkAssistant(actor, key, grant.grantId, library !== 'COMPANY');
    await authorize();
    const items = await this.retrieval.search(
      actor,
      {
        query: query.slice(0, 180),
        library,
        limit: 3,
        rerankKey: grant.rerankKey,
      },
      authorize,
      signal,
    );
    await authorize();
    if (!items.length) return;
    return { items, grantId: grant.grantId, authorize };
  }

  async write(
    actor: TenantContext,
    objectCode: string,
    recordId: string,
    input: unknown,
    signal?: AbortSignal,
    beforeDelivery?: (check: () => Promise<void>) => void,
  ) {
    await this.ledger.assertFeature(actor, 'writing');
    const options = writingOptions
      .extend({
        rewrite: z
          .strictObject({
            mode: z.enum(['regenerate', 'shorter', 'formal']),
            basis: z.string().length(64),
            refs: z.array(z.string().regex(/^F\d+$/)).max(100),
            previousLength: z.number().int().min(1).max(64000),
          })
          .optional(),
      })
      .safeParse(input);
    if (!options.success) throw new ApiException('VALIDATION_FAILED', 400);
    const { title, canLog, facts, truncated, timeZone } =
      await this.records.withTenantTransaction(actor, (db) =>
        writingFacts(db, actor, objectCode, recordId, options.data.supplement),
      );
    const provider = await (this.provider.resolveText?.(actor) ??
      this.provider);
    const knowledge = await this.writingKnowledge(
      actor,
      options.data,
      provider.knowledgeModelKey,
      signal,
    );
    const recordFacts = JSON.stringify(facts);
    const cited = (knowledge?.items ?? []).map(
      ({
        expandedText,
        entryId,
        library,
        fileId,
        versionId,
        versionNumber,
        title,
        filename,
        hit,
      }) => {
        const id = 'F' + (facts.length + 1);
        facts.push({ id, text: expandedText, source: '知识库' });
        return {
          id,
          source: {
            kind: 'KNOWLEDGE' as const,
            entryId,
            library,
            fileId,
            versionId,
            versionNumber,
            title,
            filename,
            hit,
          },
        };
      },
    );
    const verify = knowledge
      ? async () => {
          await knowledge.authorize();
          await this.records.withTenantTransaction(actor, async (db) => {
            await verifyKnowledgeCommit(
              db.tx,
              actor,
              knowledge.items,
              knowledge.grantId,
            );
            const current = await writingFacts(
              db,
              actor,
              objectCode,
              recordId,
              options.data.supplement,
            );
            if (JSON.stringify(current.facts) !== recordFacts)
              throw new ApiException('RECORD_VERSION_CONFLICT', 409);
          });
        }
      : undefined;
    const basis = createHash('sha256')
      .update(
        JSON.stringify([
          actor.tenantId,
          actor.memberId,
          objectCode,
          recordId,
          facts,
          ...(knowledge
            ? [
                knowledge.grantId,
                knowledge.items.map((item) => item.digest),
                cited,
              ]
            : []),
        ]),
      )
      .digest('hex');
    const { rewrite, ...preferences } = options.data;
    if (
      rewrite &&
      (basis !== rewrite.basis ||
        rewrite.refs.some((ref) => !facts.some((f) => f.id === ref)))
    )
      throw new ApiException('RECORD_VERSION_CONFLICT', 409, {
        message: '记录资料已变化，请按当前选项重新生成。',
      });
    await verify?.();
    const raw = await this.generate(
      actor,
      'writing',
      writingSchema,
      writingSystem +
        (rewrite
          ? ' 这是当前草稿的改写。保留 priorFactRefs 指定的事实；shorter 目标为之前字数的一半，formal 使用正式书面语，regenerate 在同一事实范围内重新措辞。'
          : ''),
      {
        options: preferences,
        facts,
        truncated,
        timeZone,
        ...(rewrite
          ? {
              mode: rewrite.mode,
              priorFactRefs: rewrite.refs,
              previousLength: rewrite.previousLength,
            }
          : {}),
      },
      signal,
      provider,
      verify,
    );
    const draft = validateWriting(raw, options.data, facts);
    const sources = cited
      .filter((c) => draft.blocks.some((b) => b.factRefs.includes(c.id)))
      .map((c) => c.source);
    await verify?.();
    if (verify) beforeDelivery?.(verify);
    return {
      title,
      canLog,
      timeZone,
      basis,
      ...draft,
      ...(sources.length ? { sources } : {}),
      generatedAt: new Date().toISOString(),
    };
  }
  async checkActivity(
    actor: TenantContext,
    objectCode: string,
    recordId: string,
  ) {
    await this.ledger.assertFeature(actor, 'writing');
    await this.records.withTenantTransaction(actor, async (db) => {
      const target = await readTarget(db, actor, { objectCode, recordId });
      await requireVisibleRecord(
        db.store,
        target.resolved,
        actor,
        recordId,
        'UPDATE',
      );
    });
    return { allowed: true };
  }
  async report(actor: TenantContext, workDate: string, signal?: AbortSignal) {
    await this.ledger.assertFeature(actor, 'daily_report');
    const { facts, truncated, timeZone } =
      await this.records.withTenantTransaction(actor, (db) =>
        reportFacts(db, actor, workDate),
      );
    if (!facts.length) return { empty: true as const };
    const raw = await this.generate(
      actor,
      'daily_report',
      reportSchema,
      reportSystem,
      { workDate, facts, truncated },
      signal,
    );
    return {
      empty: false as const,
      sections: validateReport(raw, facts),
      timeZone,
      generatedAt: new Date().toISOString(),
    };
  }
  private async generate(
    actor: TenantContext,
    feature: 'writing' | 'daily_report',
    schema: z.ZodType,
    system: string,
    data: unknown,
    signal?: AbortSignal,
    resolved?: AiProvider,
    onSend?: () => Promise<void>,
  ) {
    await this.ledger.assertFeature(actor, feature);
    signal?.throwIfAborted();
    try {
      const provider =
        resolved ??
        (await (this.provider.resolveText?.(actor) ?? this.provider));
      if (!provider.generateSalesDaily)
        throw new ApiException('AI_PROVIDER_UNAVAILABLE', 503);
      return await provider.generateSalesDaily({
        actor,
        feature,
        schema,
        system,
        prompt: JSON.stringify(data),
        onSend,
        signal,
      });
    } catch (error) {
      if (error instanceof ApiException) throw error;
      throw new ApiException('AI_PROVIDER_UNAVAILABLE', 503);
    }
  }
}
