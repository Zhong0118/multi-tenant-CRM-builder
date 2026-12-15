import { createHmac, timingSafeEqual } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { ApiException } from '../../common/errors/api.exception';
import type { TenantContext } from '../../common/tenancy/tenant-context';
import { FilesService } from '../files/files.service';
import { FileQueryDto, type FilesPageDto } from '../files/files.dto';
import { FileSemanticService } from '../files/file-semantic.service';
import {
  loadKnowledgePassages,
  type KnowledgePassage,
} from '../files/knowledge-passages';
import { ConversationService } from './conversation.service';
import { KnowledgeAccessService } from './knowledge-access';
import {
  citation,
  evidenceRequest,
  knowledgeLabels,
  passageDigest,
} from './knowledge-evidence';
import type {
  KnowledgeAnswerDto,
  KnowledgePreviewDto,
  KnowledgePreviewQueryDto,
  KnowledgeTurnDto,
} from './dto/knowledge.dto';

const expired = () =>
  new ApiException('VALIDATION_FAILED', 409, {
    message: '预览已过期或资料发生变化，请重新查找并确认原文。',
  });

// The random, server-only grant rotates on re-authorization. A confirmation
// cannot be reused for another question, model, reader or re-collected entry.
function confirmation(
  ctx: TenantContext,
  query: KnowledgePreviewQueryDto,
  grantId: string,
  p: KnowledgePassage,
  until: number,
) {
  const digest = createHmac('sha256', grantId)
    .update(
      JSON.stringify([
        ctx.tenantId,
        ctx.memberId,
        ctx.userId,
        query.modelKey,
        query.q.trim(),
        passageDigest(p),
        until,
      ]),
    )
    .digest('hex');
  return until + '.' + digest;
}

@Injectable()
export class KnowledgeAnswerService {
  constructor(
    private readonly access: KnowledgeAccessService,
    private readonly files: FilesService,
    private readonly semantic: FileSemanticService,
    private readonly conversations: ConversationService,
  ) {}

  async preview(
    ctx: TenantContext,
    input: KnowledgePreviewQueryDto,
  ): Promise<KnowledgePreviewDto> {
    const { grantId } = await this.access.require(ctx, input.modelKey);
    const { library, embeddingKey } = input;
    const q = input.q.trim();
    const page: FilesPageDto = embeddingKey
      ? await this.semantic.search(ctx, {
          library,
          q,
          modelKey: embeddingKey,
          mode: 'hybrid',
        })
      : await this.files.list(
          ctx,
          Object.assign(new FileQueryDto(), { q, library }),
        );
    const refs = page.items.map((item) => ({
      fileId: item.id,
      versionId: item.versionId,
      library,
      start: item.searchHit?.start ?? null,
    }));
    const sources = await this.files.run(ctx, (tx) =>
      loadKnowledgePassages(tx, ctx, refs),
    );
    const until = Date.now() + 10 * 60_000;
    const items = sources
      .filter((p) => p !== null)
      .slice(0, 8)
      .map((p) => ({
        ...citation(p),
        token: confirmation(ctx, input, grantId, p, until),
      }));
    return {
      items,
      reason:
        !items.length && refs.length
          ? '没有可引用的正文片段，请检查资料版本或补建关键词索引。'
          : page.semanticReason,
    };
  }

  private async verify(ctx: TenantContext, input: KnowledgeAnswerDto) {
    const { provider, grantId } = await this.access.require(
      ctx,
      input.modelKey,
    );
    const refs = input.passages.map(({ fileId, versionId, start }) => ({
      fileId,
      versionId,
      start,
      library: input.library,
    }));
    const sources = await this.files.run(ctx, (tx) =>
      loadKnowledgePassages(tx, ctx, refs),
    );
    const passages = sources.map((p, i) => {
      const { start, token } = input.passages[i];
      const until = Number(token.split('.')[0]);
      if (
        !p ||
        p.start !== start ||
        until <= Date.now() ||
        !timingSafeEqual(
          Buffer.from(token),
          Buffer.from(confirmation(ctx, input, grantId, p, until)),
        )
      )
        throw expired();
      return p;
    });
    return { provider, passages };
  }

  async answer(
    ctx: TenantContext,
    input: KnowledgeAnswerDto,
    signal: AbortSignal,
  ): Promise<KnowledgeTurnDto> {
    const { provider, passages } = await this.verify(ctx, input);
    if (!provider.generateKnowledge)
      throw new ApiException('AI_PROVIDER_UNAVAILABLE', 503);
    const question = input.q.trim();
    const request = evidenceRequest(passages);
    signal.throwIfAborted();
    const turn = await this.conversations.beginTurn(ctx, {
      conversationId: input.conversationId,
      content: question,
      protectedHistory: true,
      knowledgeTurn: true,
    });
    const { turnId, conversationId } = turn;
    try {
      // The transport invokes onSend after reserving quota, immediately
      // before the physical request. No tools, conversation or CRM fields.
      const output = request.sentences.length
        ? await provider.generateKnowledge({
            actor: ctx,
            question,
            sentences: request.sentences,
            signal,
            onSend: async () => {
              await this.verify(ctx, input);
              signal.throwIfAborted();
            },
          })
        : null;
      signal.throwIfAborted();
      await this.verify(ctx, input);
      const knowledge = request.resolve(output);
      await this.conversations.finalizeAssistant(ctx, turnId, {
        status: 'COMPLETED',
        content: knowledgeLabels[knowledge.status],
        usage: { knowledgeTurn: true, knowledge },
        providerKey: provider.providerKey,
        modelKey: provider.modelKey,
      });
      return { conversationId, turnId };
    } catch (error) {
      const failure =
        error instanceof ApiException
          ? error
          : new ApiException('AI_TURN_FAILED', 502);
      await this.conversations.finalizeAssistant(ctx, turnId, {
        status: signal.aborted ? 'CANCELLED' : 'FAILED',
        errorCode: failure.code,
        content: '本次知识库问答未完成，请重新选择资料。',
        usage: { knowledgeTurn: true },
      });
      throw failure;
    }
  }
}
