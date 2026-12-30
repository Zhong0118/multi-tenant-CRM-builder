import { randomUUID } from 'node:crypto';

import { Injectable, Optional } from '@nestjs/common';
import type { Prisma } from '@crm/database';

import { ApiException } from '../../common/errors/api.exception';
import type { TenantContext } from '../../common/tenancy/tenant-context';
import { DatabaseContextRunner } from '../../infrastructure/database/context-runner';
import {
  assistantSources,
  replayKnowledgeAnswers,
  verifyKnowledgeCommit,
  knowledgeHistory,
  knowledgeLabels,
} from './knowledge-evidence';
import {
  AiOperationRepository,
  groupProposalBatches,
} from './ai-operation.repository';
import type {
  AssistantFinalizeOutcome,
  BeginTurnInput,
  BeginTurnResult,
  ConversationListPage,
  ConversationListQuery,
  ConversationMessagePage,
  ConversationMessageQuery,
  PublicAiMessage,
} from './ai.types';

export const AI_STALE_GENERATING_GRACE_MS = 15_000;
const DEFAULT_AI_TIMEOUT_MS = 45_000;
const DEFAULT_PAGE_LIMIT = 30;
const MAX_PAGE_LIMIT = 50;
const TITLE_CODE_POINTS = 30;
const TITLE_MAX_CHARS = 120;

type Tx = Prisma.TransactionClient;

function emptyJsonArray(): Prisma.InputJsonValue {
  return [];
}

export function encodeConversationCursor(input: {
  lastMessageAt: string;
  id: string;
}): string {
  return Buffer.from(JSON.stringify(input), 'utf8').toString('base64url');
}

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function decodeConversationCursor(value: string): {
  lastMessageAt: string;
  id: string;
} {
  try {
    const parsed: unknown = JSON.parse(
      Buffer.from(value, 'base64url').toString('utf8'),
    );
    if (
      !isPlainObject(parsed) ||
      typeof parsed.lastMessageAt !== 'string' ||
      typeof parsed.id !== 'string'
    ) {
      throw new ApiException('AI_CURSOR_INVALID', 400);
    }
    if (Number.isNaN(Date.parse(parsed.lastMessageAt))) {
      throw new ApiException('AI_CURSOR_INVALID', 400);
    }
    if (!UUID_RE.test(parsed.id)) {
      throw new ApiException('AI_CURSOR_INVALID', 400);
    }
    return { lastMessageAt: parsed.lastMessageAt, id: parsed.id };
  } catch (error) {
    if (error instanceof ApiException) throw error;
    throw new ApiException('AI_CURSOR_INVALID', 400);
  }
}

function pageLimit(limit: number | undefined): number {
  if (limit === undefined) return DEFAULT_PAGE_LIMIT;
  return Math.min(Math.max(1, limit), MAX_PAGE_LIMIT);
}

function timeoutMs(): number {
  const raw = process.env.AI_TIMEOUT_MS;
  const parsed = raw ? Number.parseInt(raw, 10) : DEFAULT_AI_TIMEOUT_MS;
  return Number.isFinite(parsed) && parsed > 0 ? parsed : DEFAULT_AI_TIMEOUT_MS;
}

export function deriveConversationTitle(content: string): string {
  const sliced = [...content].slice(0, TITLE_CODE_POINTS).join('').trim();
  const title = sliced.slice(0, TITLE_MAX_CHARS);
  return title.length > 0 ? title : '新对话';
}

function toPublicMessage(
  row: {
    id: string;
    conversationId: string;
    turnId: string;
    role: 'USER' | 'ASSISTANT';
    status: 'GENERATING' | 'COMPLETED' | 'FAILED' | 'CANCELLED';
    content: string;
    toolSummary: unknown;
    sourceSummary: unknown;
    errorCode: string | null;
    createdAt: Date;
    completedAt: Date | null;
    providerUsage?: unknown;
  },
  authorization?: { configured: boolean; revision: string },
): PublicAiMessage {
  const storedRevision = authorizationRevisionOf(row.providerUsage);
  const reusable =
    row.role === 'USER' ||
    (storedRevision === undefined
      ? !authorization?.configured
      : storedRevision === authorization?.revision);
  return {
    id: row.id,
    conversationId: row.conversationId,
    turnId: row.turnId,
    role: row.role,
    status: row.status,
    content: reusable
      ? row.content
      : '数据权限已变化，这条历史回答已隐藏。请重新提问获取当前可见的数据。',
    toolSummary: reusable ? row.toolSummary : [],
    sourceSummary: reusable ? row.sourceSummary : [],
    ...(reusable &&
    row.role === 'ASSISTANT' &&
    isPlainObject(row.providerUsage) &&
    isPlainObject(row.providerUsage.assistantAction)
      ? {
          action: row.providerUsage
            .assistantAction as unknown as import('@crm/contracts').AssistantAction,
        }
      : {}),
    errorCode: row.errorCode,
    createdAt: row.createdAt.toISOString(),
    completedAt: row.completedAt?.toISOString() ?? null,
    ...(isPlainObject(row.providerUsage) &&
    typeof row.providerUsage.latencyMs === 'number' &&
    Number.isFinite(row.providerUsage.latencyMs) &&
    row.providerUsage.latencyMs >= 0
      ? { durationMs: row.providerUsage.latencyMs }
      : {}),
  };
}

export function asTurnResult(
  conversation: { id: string; title: string },
  user: {
    id: string;
    status: BeginTurnResult['user']['status'];
    content: string;
    turnId: string;
    completedAt: Date | null;
  },
  assistant: {
    id: string;
    status: BeginTurnResult['assistant']['status'];
    content: string;
    turnId: string;
    toolSummary: unknown;
    sourceSummary: unknown;
    providerUsage: unknown;
    errorCode: string | null;
    completedAt: Date | null;
  },
): BeginTurnResult {
  return {
    conversationId: conversation.id,
    title: conversation.title,
    turnId: assistant.turnId,
    user: {
      id: user.id,
      status: user.status,
      content: user.content,
      turnId: user.turnId,
      completedAt: user.completedAt,
    },
    assistant: {
      id: assistant.id,
      status: assistant.status,
      content: assistant.content,
      turnId: assistant.turnId,
      toolSummary: assistant.toolSummary,
      sourceSummary: assistant.sourceSummary,
      providerUsage: assistant.providerUsage,
      errorCode: assistant.errorCode,
      completedAt: assistant.completedAt,
    },
  };
}

export async function lockActiveMember(
  tx: Tx,
  context: TenantContext,
): Promise<void> {
  const locked = await tx.$queryRaw<Array<{ id: string }>>`
    SELECT id
    FROM tenant_members
    WHERE tenant_id = ${context.tenantId}::uuid
      AND id = ${context.memberId}::uuid
      AND user_id = ${context.userId}::uuid
      AND status = 'ACTIVE'
      AND role = ${context.role}::"MemberRole"
      AND EXISTS (SELECT 1 FROM users WHERE users.id = tenant_members.user_id AND users.status = 'ACTIVE')
      AND EXISTS (SELECT 1 FROM tenants WHERE tenants.id = tenant_members.tenant_id AND tenants.status = 'ACTIVE')
    FOR NO KEY UPDATE
  `;
  if (locked.length !== 1) {
    throw new ApiException('WORKSPACE_FORBIDDEN', 403);
  }
}

function memberConversationWhere(
  context: TenantContext,
): Prisma.AiConversationWhereInput {
  return {
    tenantId: context.tenantId,
    createdByMemberId: context.memberId,
  };
}

async function failStaleGenerating(
  tx: Tx,
  context: TenantContext,
  now: Date,
): Promise<void> {
  const cutoff = new Date(
    now.getTime() - timeoutMs() - AI_STALE_GENERATING_GRACE_MS,
  );
  await tx.aiMessage.updateMany({
    where: {
      tenantId: context.tenantId,
      role: 'ASSISTANT',
      status: 'GENERATING',
      updatedAt: { lt: cutoff },
      conversation: memberConversationWhere(context),
    },
    data: {
      status: 'FAILED',
      completedAt: now,
    },
  });
}

async function rejectInProgress(
  tx: Tx,
  context: TenantContext,
  conversationId: string,
  exceptId?: string,
): Promise<void> {
  const inProgress = await tx.aiMessage.findFirst({
    where: {
      tenantId: context.tenantId,
      role: 'ASSISTANT',
      status: 'GENERATING',
      conversationId,
      id: exceptId ? { not: exceptId } : undefined,
      conversation: memberConversationWhere(context),
    },
    select: { id: true },
  });
  if (inProgress) {
    throw new ApiException('AI_MEMBER_TURN_IN_PROGRESS', 409);
  }
}

export function providerAttemptsOf(usage: unknown): number {
  if (
    usage &&
    typeof usage === 'object' &&
    !Array.isArray(usage) &&
    'providerAttempts' in usage
  ) {
    const value = (usage as { providerAttempts?: unknown }).providerAttempts;
    if (typeof value === 'number' && Number.isFinite(value) && value >= 1) {
      return Math.trunc(value);
    }
  }
  return 1;
}

export function withProviderAttempts(
  usage: unknown,
  providerAttempts: number,
): Prisma.InputJsonValue {
  const base =
    usage && typeof usage === 'object' && !Array.isArray(usage)
      ? { ...(usage as Record<string, unknown>) }
      : {};
  delete base.providerKey;
  delete base.modelKey;
  return { ...base, providerAttempts };
}

async function requireOwnedConversation(
  tx: Tx,
  context: TenantContext,
  conversationId: string,
) {
  const conversation = await tx.aiConversation.findFirst({
    where: {
      id: conversationId,
      tenantId: context.tenantId,
      createdByMemberId: context.memberId,
      deletedAt: null,
    },
  });
  if (!conversation) {
    throw new ApiException('AI_CONVERSATION_NOT_FOUND', 404);
  }
  return conversation;
}

@Injectable()
export class ConversationRepository {
  constructor(
    private readonly runner: DatabaseContextRunner,
    @Optional() private readonly operations?: AiOperationRepository,
  ) {}

  getTenantTimezone(context: TenantContext): Promise<string | null> {
    return this.runner.withTenant(context, async (tx) => {
      const tenant = await tx.tenant.findUnique({
        where: { id: context.tenantId },
        select: { timezone: true },
      });
      return tenant?.timezone ?? null;
    });
  }

  list(
    context: TenantContext,
    query: ConversationListQuery,
  ): Promise<ConversationListPage> {
    return this.runner.withTenant(context, async (tx) => {
      const limit = pageLimit(query.limit);
      const cursor = query.cursor
        ? decodeConversationCursor(query.cursor)
        : undefined;
      const cursorDate = cursor ? new Date(cursor.lastMessageAt) : undefined;
      const where: Prisma.AiConversationWhereInput = {
        tenantId: context.tenantId,
        createdByMemberId: context.memberId,
        deletedAt: null,
        ...(cursor && cursorDate
          ? {
              OR: [
                { lastMessageAt: { lt: cursorDate } },
                {
                  AND: [
                    { lastMessageAt: cursorDate },
                    { id: { lt: cursor.id } },
                  ],
                },
              ],
            }
          : {}),
      };
      const rows = await tx.aiConversation.findMany({
        where,
        orderBy: [{ lastMessageAt: 'desc' }, { id: 'desc' }],
        take: limit + 1,
      });
      const hasMore = rows.length > limit;
      const page = hasMore ? rows.slice(0, limit) : rows;
      const latestUsers = page.length
        ? await tx.aiMessage.findMany({
            where: {
              tenantId: context.tenantId,
              role: 'USER',
              conversationId: { in: page.map((row) => row.id) },
            },
            orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
          })
        : [];
      const previewByConversation = new Map<string, string>();
      for (const message of latestUsers) {
        if (!previewByConversation.has(message.conversationId)) {
          previewByConversation.set(message.conversationId, message.content);
        }
      }
      const items = page.map((row) => ({
        id: row.id,
        title: row.title,
        lastMessageAt: row.lastMessageAt.toISOString(),
        latestUserPreview: previewByConversation.get(row.id) ?? null,
      }));
      return {
        items,
        nextCursor: hasMore
          ? encodeConversationCursor({
              lastMessageAt: items.at(-1)!.lastMessageAt,
              id: items.at(-1)!.id,
            })
          : undefined,
      };
    });
  }

  messages(
    context: TenantContext,
    conversationId: string,
    query: ConversationMessageQuery,
  ): Promise<ConversationMessagePage> {
    return this.runner.withTenant(context, async (tx) => {
      await requireOwnedConversation(tx, context, conversationId);
      const limit = pageLimit(query.limit);
      let olderThan: { createdAt: Date; id: string } | undefined;
      if (query.before) {
        const pivot = await tx.aiMessage.findFirst({
          where: {
            id: query.before,
            tenantId: context.tenantId,
            conversationId,
          },
        });
        if (!pivot) {
          throw new ApiException('AI_CURSOR_INVALID', 400);
        }
        olderThan = { createdAt: pivot.createdAt, id: pivot.id };
      }
      const where: Prisma.AiMessageWhereInput = {
        tenantId: context.tenantId,
        conversationId,
        ...(olderThan
          ? {
              OR: [
                { createdAt: { lt: olderThan.createdAt } },
                {
                  AND: [
                    { createdAt: olderThan.createdAt },
                    { id: { lt: olderThan.id } },
                  ],
                },
              ],
            }
          : {}),
      };
      const rows = await tx.aiMessage.findMany({
        where,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: limit + 1,
      });
      const hasMore = rows.length > limit;
      const page = hasMore ? rows.slice(0, limit) : rows;
      const chronological = [...page].reverse();
      const operations =
        (await this.operations?.listForTurnsInTransaction(
          tx,
          context,
          conversationId,
          chronological
            .filter(
              (row) => row.role === 'ASSISTANT' && row.status === 'COMPLETED',
            )
            .map((row) => row.turnId),
        )) ?? [];
      const authorizationRevision = await currentAuthorizationState(
        tx,
        context,
        chronological.some(
          (row) => authorizationRevisionOf(row.providerUsage) !== undefined,
        ),
      );
      const batches = groupProposalBatches(operations);
      const hidden = await replayKnowledgeAnswers(tx, context, chronological);
      const knowledge = await knowledgeHistory(
        tx,
        context,
        chronological.flatMap((row) => {
          const usage = row.providerUsage;
          if (row.role !== 'ASSISTANT' || !isKnowledgeTurn(usage)) return [];
          // Only replay coordinates through live file permissions. The tenant
          // revision still guards cached CRM content, tools and batch totals.
          return [
            {
              id: row.id,
              value: row.status === 'COMPLETED' ? usage.knowledge : null,
            },
          ];
        }),
      );
      return {
        items: chronological.map((row) => {
          const message = toPublicMessage(row, authorizationRevision);
          if (hidden.has(row.id)) {
            delete message.action;
            return {
              ...message,
              content: knowledgeLabels.unavailable,
              toolSummary: [],
              sourceSummary: [],
            };
          }
          const result = knowledge.get(row.id);
          if (result) {
            message.knowledge = result;
            if (row.status === 'COMPLETED')
              message.content = knowledgeLabels[result.status];
          }
          const batch =
            row.role === 'ASSISTANT' ? batches.get(row.turnId) : undefined;
          if (!batch) return message;
          // Item projection above rechecks each target. A cached query total can
          // cover records outside the batch and needs its original scope.
          const revision = authorizationRevisionOf(row.providerUsage);
          message.batch =
            revision !== undefined &&
            revision === authorizationRevision?.revision
              ? batch
              : { items: batch.items };
          if (batch.items.length === 1) message.proposal = batch.items[0];
          return message;
        }),
        nextBefore: hasMore ? chronological[0]?.id : undefined,
      };
    });
  }

  rename(
    context: TenantContext,
    conversationId: string,
    title: string,
  ): Promise<{ id: string; title: string; lastMessageAt: string }> {
    return this.runner.withTenant(context, async (tx) => {
      const conversation = await requireOwnedConversation(
        tx,
        context,
        conversationId,
      );
      const updated = await tx.aiConversation.update({
        where: { id: conversation.id },
        data: { title },
      });
      return {
        id: updated.id,
        title: updated.title,
        lastMessageAt: updated.lastMessageAt.toISOString(),
      };
    });
  }

  remove(context: TenantContext, conversationId: string): Promise<void> {
    return this.runner.withTenant(context, async (tx) => {
      await lockActiveMember(tx, context);
      const conversation = await requireOwnedConversation(
        tx,
        context,
        conversationId,
      );
      const generating = await tx.aiMessage.findFirst({
        where: {
          tenantId: context.tenantId,
          conversationId: conversation.id,
          role: 'ASSISTANT',
          status: 'GENERATING',
        },
        select: { id: true },
      });
      if (generating) {
        throw new ApiException('AI_MEMBER_TURN_IN_PROGRESS', 409);
      }
      await tx.aiConversation.update({
        where: { id: conversation.id },
        data: { deletedAt: new Date() },
      });
    });
  }

  beginTurn(
    context: TenantContext,
    input: BeginTurnInput,
  ): Promise<BeginTurnResult> {
    return this.runner.withTenant(context, async (tx) => {
      await lockActiveMember(tx, context);
      const now = new Date();
      await failStaleGenerating(tx, context, now);
      const existing = input.conversationId
        ? await requireOwnedConversation(tx, context, input.conversationId)
        : null;
      if (existing) {
        await rejectInProgress(tx, context, existing.id);
        await tx.aiQuestion.updateMany({
          where: {
            tenantId: context.tenantId,
            memberId: context.memberId,
            conversationId: existing.id,
            state: 'OPEN',
          },
          data: { state: 'SUPERSEDED', resolvedAt: now },
        });
      }

      const conversation =
        existing ??
        (await tx.aiConversation.create({
          data: {
            tenantId: context.tenantId,
            createdByMemberId: context.memberId,
            title: deriveConversationTitle(input.content),
            lastMessageAt: now,
          },
        }));

      const turnId = randomUUID();
      const user = await tx.aiMessage.create({
        data: {
          tenantId: context.tenantId,
          conversationId: conversation.id,
          turnId,
          role: 'USER',
          status: 'COMPLETED',
          content: input.content,
          ...(input.knowledgeTurn
            ? { providerUsage: { knowledgeTurn: true } }
            : {}),
          completedAt: now,
        },
      });
      const assistant = await tx.aiMessage.create({
        data: {
          tenantId: context.tenantId,
          conversationId: conversation.id,
          turnId,
          role: 'ASSISTANT',
          status: 'GENERATING',
          content: '',
          toolSummary: emptyJsonArray(),
          sourceSummary: emptyJsonArray(),
          providerUsage: withProviderAttempts(
            usageWithAuthorization(
              input.knowledgeTurn ? { knowledgeTurn: true } : {},
              (
                await currentAuthorizationState(
                  tx,
                  context,
                  input.protectedHistory,
                )
              )?.revision,
            ),
            1,
          ),
        },
      });
      if (existing) {
        await tx.aiConversation.update({
          where: { id: conversation.id },
          data: { lastMessageAt: now },
        });
      }
      return asTurnResult(conversation, user, assistant);
    });
  }

  retryTurn(context: TenantContext, turnId: string): Promise<BeginTurnResult> {
    return this.runner.withTenant(context, async (tx) => {
      await lockActiveMember(tx, context);
      const now = new Date();
      await failStaleGenerating(tx, context, now);

      const assistant = await tx.aiMessage.findFirst({
        where: {
          tenantId: context.tenantId,
          turnId,
          role: 'ASSISTANT',
          conversation: {
            ...memberConversationWhere(context),
            deletedAt: null,
          },
        },
      });
      if (!assistant) {
        throw new ApiException('AI_TURN_NOT_FOUND', 404);
      }
      if (
        isKnowledgeTurn(assistant.providerUsage) ||
        (isPlainObject(assistant.providerUsage) &&
          assistant.providerUsage.protectedAnswer) ||
        assistantSources(assistant.sourceSummary).length
      )
        throw new ApiException('AI_TURN_NOT_RETRYABLE', 409);
      const partialFailure =
        assistant.status === 'COMPLETED' &&
        Array.isArray(assistant.toolSummary) &&
        assistant.toolSummary.some(
          (summary) => isPlainObject(summary) && summary.status === 'FAILED',
        );
      if (
        assistant.status !== 'FAILED' &&
        assistant.status !== 'CANCELLED' &&
        !partialFailure
      ) {
        throw new ApiException('AI_TURN_NOT_RETRYABLE', 409);
      }
      const operation = await tx.aiOperation.findFirst({
        where: {
          tenantId: context.tenantId,
          conversationId: assistant.conversationId,
          turnId,
          requestedByMemberId: context.memberId,
        },
        select: { id: true },
      });
      if (operation) throw new ApiException('AI_TURN_NOT_RETRYABLE', 409);
      const user = await tx.aiMessage.findFirst({
        where: {
          tenantId: context.tenantId,
          conversationId: assistant.conversationId,
          turnId,
          role: 'USER',
        },
      });
      if (!user) {
        throw new ApiException('AI_TURN_NOT_FOUND', 404);
      }
      await rejectInProgress(
        tx,
        context,
        assistant.conversationId,
        assistant.id,
      );

      const nextAttempts = providerAttemptsOf(assistant.providerUsage) + 1;
      const reset = await tx.aiMessage.update({
        where: { id: assistant.id },
        data: {
          status: 'GENERATING',
          content: '',
          toolSummary: emptyJsonArray(),
          sourceSummary: emptyJsonArray(),
          providerUsage: withProviderAttempts(
            usageWithAuthorization(
              {},
              (
                await currentAuthorizationState(
                  tx,
                  context,
                  authorizationRevisionOf(assistant.providerUsage) !==
                    undefined,
                )
              )?.revision,
            ),
            nextAttempts,
          ),
          errorCode: null,
          completedAt: null,
        },
      });
      const conversation = await requireOwnedConversation(
        tx,
        context,
        assistant.conversationId,
      );
      await tx.aiConversation.update({
        where: { id: conversation.id },
        data: { lastMessageAt: now },
      });
      return asTurnResult(conversation, user, reset);
    });
  }

  finalizeAssistant(
    context: TenantContext,
    turnId: string,
    outcome: AssistantFinalizeOutcome,
  ): Promise<void> {
    return this.runner.withTenant(context, (tx) =>
      this.finalizeAssistantInTransaction(tx, context, turnId, outcome),
    );
  }

  async finalizeAssistantInTransaction(
    tx: Tx,
    context: TenantContext,
    turnId: string,
    outcome: AssistantFinalizeOutcome,
  ): Promise<void> {
    const assistant = await tx.aiMessage.findFirst({
      where: {
        tenantId: context.tenantId,
        turnId,
        role: 'ASSISTANT',
        conversation: {
          ...memberConversationWhere(context),
          deletedAt: null,
        },
      },
    });
    if (!assistant) {
      throw new ApiException('AI_TURN_NOT_FOUND', 404);
    }
    const attempt = outcome.providerAttempt ?? 1;
    if (providerAttemptsOf(assistant.providerUsage) !== attempt) {
      throw new ApiException('AI_TURN_NOT_RETRYABLE', 409);
    }
    const protectedTurn = assistantSources(outcome.sourceSummary).length > 0;
    const saveAnswer = protectedTurn && outcome.status === 'COMPLETED';
    let protectedSources: unknown[] = [];
    if (saveAnswer) {
      const access = outcome.knowledgeAccess;
      const refs = assistantSources(
        outcome.sourceSummary,
      ) as import('./dto/ai-conversation.dto').AssistantKnowledgeSourceDto[];
      if (!access || refs.length !== access.digests.length)
        throw new ApiException('OBJECT_ACTION_FORBIDDEN', 403);
      const checked = refs.map((r, i) => ({ ...r, digest: access.digests[i] }));
      await verifyKnowledgeCommit(tx, context, checked, access.grantId);
      let index = 0;
      protectedSources = (outcome.sourceSummary as { kind: string }[]).map(
        (s) => (s.kind === 'KNOWLEDGE' ? checked[index++] : s),
      );
    }
    // Compare the captured row metadata atomically: retry may reset this row
    // after our read, and an earlier producer must never adopt its new revision.
    const updated = await tx.aiMessage.updateMany({
      where: {
        id: assistant.id,
        status: 'GENERATING',
        providerUsage: {
          equals: assistant.providerUsage as Prisma.InputJsonValue,
        },
      },
      data: {
        status: outcome.status,
        content: protectedTurn ? '' : outcome.content,
        ...(outcome.toolSummary === undefined
          ? {}
          : { toolSummary: outcome.toolSummary as Prisma.InputJsonValue }),
        ...(outcome.sourceSummary === undefined
          ? {}
          : {
              sourceSummary: protectedTurn
                ? []
                : (outcome.sourceSummary as Prisma.InputJsonValue),
            }),
        providerUsage: withProviderAttempts(
          usageWithAuthorization(
            saveAnswer
              ? { ...outcome.usage, protectedAnswer: true }
              : (outcome.usage ?? {}),
            authorizationRevisionOf(assistant.providerUsage),
          ),
          providerAttemptsOf(assistant.providerUsage),
        ),
        providerKey: outcome.providerKey ?? assistant.providerKey,
        modelKey: outcome.modelKey ?? assistant.modelKey,
        errorCode: outcome.errorCode ?? null,
        completedAt: new Date(),
      },
    });
    if (updated.count !== 1)
      throw new ApiException('AI_TURN_NOT_RETRYABLE', 409);
    if (saveAnswer)
      await tx.protectedKnowledgeAnswer.create({
        data: {
          tenantId: context.tenantId,
          conversationId: assistant.conversationId,
          messageId: assistant.id,
          turnId,
          content: outcome.content,
          sources: protectedSources as Prisma.InputJsonValue,
        },
      });
  }

  contextMessages(
    context: TenantContext,
    conversationId: string,
  ): Promise<PublicAiMessage[]> {
    return this.runner.withTenant(context, async (tx) => {
      await requireOwnedConversation(tx, context, conversationId);
      const rows = await tx.aiMessage.findMany({
        where: {
          tenantId: context.tenantId,
          conversationId,
          role: { in: ['USER', 'ASSISTANT'] },
          NOT: {
            AND: [
              { role: 'ASSISTANT' },
              { status: { in: ['FAILED', 'CANCELLED'] } },
              { content: '' },
            ],
          },
        },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: 20,
      });
      const revision = await currentAuthorizationState(
        tx,
        context,
        rows.some(
          (row) => authorizationRevisionOf(row.providerUsage) !== undefined,
        ),
      );
      // Knowledge consent covers only the confirmed question and passages.
      // Ordinary tool-enabled turns never inherit either side of this exchange.
      return [...rows]
        .reverse()
        .filter(
          (row) =>
            !(
              isPlainObject(row.providerUsage) &&
              row.providerUsage.protectedAnswer
            ) &&
            !isKnowledgeTurn(row.providerUsage) &&
            !assistantSources(row.sourceSummary).length,
        )
        .map((row) => toPublicMessage(row, revision));
    });
  }
}

function isKnowledgeTurn(
  value: unknown,
): value is { knowledgeTurn: true; knowledge?: unknown } {
  return isPlainObject(value) && value.knowledgeTurn === true;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** V2 turns and legacy group-field conversations use replay protection.
 * Revisions count atomic security audits rather than timestamps: concurrent
 * transactions may commit out of timestamp order. Ordinary value changes do
 * not invalidate history; ownership/pool changes can change the row's policy.
 */
export async function currentAuthorizationState(
  tx: Tx,
  context: TenantContext,
  previouslyProtected = false,
): Promise<{ configured: boolean; revision: string } | undefined> {
  if (context.role !== 'EMPLOYEE' && !previouslyProtected) return undefined;
  const rows = await tx.$queryRaw<
    Array<{ configured: boolean; revision: string }>
  >`
    SELECT EXISTS (
      SELECT 1 FROM object_permissions p
      JOIN object_definitions o ON o.id=p.object_id AND o.tenant_id=p.tenant_id
      JOIN tenant_members m ON m.id=p.subject_member_id AND m.tenant_id=p.tenant_id
      JOIN member_groups g ON g.id=m.group_id AND g.tenant_id=m.tenant_id AND g.leader_member_id=m.id
      JOIN users u ON u.id=m.user_id
      WHERE p.tenant_id=${context.tenantId}::uuid AND m.id=${context.memberId}::uuid
        AND m.user_id=${context.userId}::uuid AND m.role='EMPLOYEE' AND m.status='ACTIVE' AND u.status='ACTIVE'
        AND p.subject_type='MEMBER' AND p.read_scope='GROUP' AND p.group_field_access IS NOT NULL
        AND o.status='ACTIVE' AND o.deleted_at IS NULL AND o.active_publication_id IS NOT NULL
    ) AS configured,
    (SELECT count(*)::text FROM audit_logs a WHERE a.tenant_id=${context.tenantId}::uuid AND (
      a.action IN ('membership.status_changed', 'membership.role_changed', 'membership.admin_handoff', 'membership.offboarded', 'membership.object_access_changed',
        'object.field_updated', 'object.permissions_updated', 'object.pool_config_updated', 'object.published', 'object.archived', 'object.restored', 'object.draft_deleted', 'record.deleted', 'record.activity_deleted', 'follow_up.reassigned', 'platform.template.applied', 'platform.tenant.status_changed')
      OR a.action LIKE 'member_group.%'
      OR ((a.action IN ('record.updated', 'record.owner_assigned') OR a.action LIKE 'record.ownership_%') AND (
        (a.after ? 'ownerMemberId' AND a.before->'ownerMemberId' IS DISTINCT FROM a.after->'ownerMemberId')
        OR (a.after ? 'inPublicPool' AND a.before->'inPublicPool' IS DISTINCT FROM a.after->'inPublicPool')
      ))
    )) AS revision`;
  const state = rows[0];
  if (!state) throw new ApiException('INTERNAL_ERROR', 500);
  return state.configured || previouslyProtected ? state : undefined;
}

export function authorizationRevisionOf(usage: unknown): string | undefined {
  return isPlainObject(usage) && typeof usage.authorizationRevision === 'string'
    ? usage.authorizationRevision
    : undefined;
}

function usageWithAuthorization(
  usage: Record<string, unknown>,
  revision: string | undefined,
): Record<string, unknown> {
  const value = { ...usage };
  delete value.authorizationRevision;
  return {
    ...value,
    ...(revision === undefined ? {} : { authorizationRevision: revision }),
  };
}
