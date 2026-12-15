import {
  AiLedgerService,
  type AiFeature,
} from './governance/ai-ledger.service';
import {
  isAiGovernanceError,
  recordRolledBackDenial,
} from './ai-governance-error';
import { isGroupPeer, recordFieldAccess } from '../objects/effective-access';
import {
  recordOwnerFilter,
  recordOwnerMatches,
  type RecordOwnerFilter,
} from '../objects/record-read-scope';
import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import type { Prisma } from '@crm/database';
import {
  API_ERROR_MESSAGES,
  type ApiErrorCode,
} from '../../common/errors/api-error-code';
import { ApiException } from '../../common/errors/api.exception';
import type { TenantContext } from '../../common/tenancy/tenant-context';
import { AuditService } from '../audit/audit.service';
import { validateCreateFollowUpInput } from '../follow-ups/follow-ups.service';
import { createFollowUpCommand } from '../follow-ups/follow-up-command';
import {
  isReadable,
  type ResolvedObjectSchema,
} from '../objects/published-object.service';
import { resolvePublishedObjectInTransaction } from '../objects/published-object-transaction';
import {
  createRecordActivityCommand,
  updateRecordCommand,
  validateRecordActivityInput,
} from '../records/record-command';
import {
  RecordValueError,
  validateRecordMutation,
} from '../records/record-value-engine';
import type {
  RecordsRepository,
  RecordsTransaction,
} from '../records/records.repository';
import { RECORDS_REPOSITORY } from '../records/records.service';
import { AiOperationRepository } from './ai-operation.repository';
import type {
  AiProposalView,
  AiProposalBatch,
  AiOperationRow,
  AiFieldFailureCode,
  StoredAiProposalDisplay,
} from './ai-operation.types';
import { modelFields } from './model-fields';
import type { ConfirmBatchItemDto } from './dto/ai-batch.dto';
import type { AssistantFinalizeOutcome } from './ai.types';
import {
  validateProposalCandidate,
  applyProposalEdits,
  type ProposalCandidate,
} from './ai-proposal.schema';

type Tx = Prisma.TransactionClient;
type Finalize = (
  tx: Tx,
  context: TenantContext,
  turnId: string,
  outcome: AssistantFinalizeOutcome,
) => Promise<void>;
type RequestMeta = { requestId: string; ip?: string };
type DraftItemKey = 'note' | 'followUp' | 'fields';
const draftOperations = {
  note: 'ADD_ACTIVITY_NOTE',
  followUp: 'CREATE_FOLLOW_UP',
  fields: 'UPDATE_RECORD',
} as const;

function requireReadable(resolved: ResolvedObjectSchema): void {
  if (!isReadable(resolved.schema, resolved.access))
    throw new ApiException('OBJECT_ACTION_FORBIDDEN', 403);
}
function requireUpdatable(
  resolved: ResolvedObjectSchema,
  fieldsOnly = false,
): void {
  if (
    !resolved.access.canUpdate ||
    (resolved.access.updateScope === 'NONE' &&
      !(fieldsOnly && resolved.access.groupFieldAccess))
  )
    throw new ApiException('OBJECT_ACTION_FORBIDDEN', 403);
}
function ownerFor(
  resolved: ResolvedObjectSchema,
  context: TenantContext,
  fieldsOnly = false,
): RecordOwnerFilter | null {
  return (
    recordOwnerFilter(
      resolved.access,
      context.memberId,
      !(fieldsOnly && resolved.access.groupFieldAccess),
    ) ?? null
  );
}
async function lockActor(tx: Tx, context: TenantContext): Promise<void> {
  const members = await tx.$queryRaw<
    Array<{ id: string; user_id: string; status: string; role: string }>
  >`
    SELECT id, user_id, status, role FROM tenant_members
    WHERE tenant_id = ${context.tenantId}::uuid AND id = ${context.memberId}::uuid FOR NO KEY UPDATE`;
  if (
    members.length !== 1 ||
    members[0].user_id !== context.userId ||
    members[0].status !== 'ACTIVE' ||
    members[0].role !== context.role
  )
    throw new ApiException('OBJECT_ACTION_FORBIDDEN', 403);
}
function safeText(value: unknown): string {
  if (value === undefined || value === null) return '';
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean')
    return String(value);
  return Array.isArray(value) ? value.map(safeText).join(', ') : '';
}
function safeValidation(error: unknown, resolved: ResolvedObjectSchema): never {
  // Only a current, published, visible field can be identified to the actor.
  if (error instanceof RecordValueError) {
    const key = error.fieldKey;
    const visible =
      key &&
      resolved.schema.fields.some((field) => field.fieldKey === key) &&
      Object.hasOwn(resolved.access.fields, key) &&
      resolved.access.fields[key] !== 'HIDDEN';
    const safeCode = [
      'FIELD_REQUIRED',
      'FIELD_INVALID',
      'FIELD_OPTION_INACTIVE',
      'FIELD_READ_ONLY',
    ].includes(error.code);
    throw new ApiException('VALIDATION_FAILED', 400, {
      fieldErrors: visible && safeCode && key ? { [key]: [error.message] } : {},
    });
  }
  if (error instanceof ApiException && error.getStatus() < 500)
    throw new ApiException('VALIDATION_FAILED', 400);
  throw new ApiException('INTERNAL_ERROR', 500);
}

@Injectable()
export class AiProposalService {
  constructor(
    @Inject(RECORDS_REPOSITORY) private readonly records: RecordsRepository,
    private readonly operations: AiOperationRepository,
    private readonly audit: AuditService,
    private readonly ledger: AiLedgerService,
  ) {}

  async preview(
    context: TenantContext,
    turnId: string,
    untrusted: unknown,
    requestText: string,
  ): Promise<AiProposalView> {
    let candidate: ProposalCandidate;
    try {
      candidate = validateProposalCandidate(untrusted);
    } catch {
      throw new ApiException('VALIDATION_FAILED', 400);
    }
    if (typeof requestText !== 'string')
      throw new ApiException('VALIDATION_FAILED', 400);
    return this.records
      .withTenantTransaction(context, async ({ tx, store }) => {
        const conversationId = await this.conversationForTurn(
          tx,
          context,
          turnId,
        );
        const snapshot = await this.snapshot(tx, store, context, candidate);
        await this.ledger.assertFeature(context, 'write_proposal', tx);
        return this.operations.createValidatedInTransaction(
          tx,
          context,
          turnId,
          {
            conversationId,
            operationType: candidate.operationType,
            requestText: requestText.slice(0, 4000),
            proposal: candidate,
            targetRef: {
              objectCode: candidate.objectCode,
              recordId: candidate.recordId,
            },
            expectedVersion: snapshot.record.version,
            expectedPublicationId: snapshot.resolved.schema.publication.id,
          },
          snapshot.display,
        );
      })
      .catch((error: unknown) =>
        recordRolledBackDenial(this.ledger, context, 'write_proposal', error),
      );
  }

  async completeWithProposal(
    context: TenantContext,
    turnId: string,
    candidate: unknown,
    requestText: string,
    outcome: AssistantFinalizeOutcome,
    finalize: Finalize,
  ): Promise<AiProposalView> {
    const batch = await this.completeWithBatch(
      context,
      turnId,
      [candidate],
      requestText,
      outcome,
      finalize,
    );
    return batch.items[0];
  }

  async completeWithBatch(
    context: TenantContext,
    turnId: string,
    inputs: unknown[],
    requestText: string,
    outcome: AssistantFinalizeOutcome,
    finalize: Finalize,
    coverage?: AiProposalBatch['coverage'],
  ): Promise<AiProposalBatch> {
    if (
      !Array.isArray(inputs) ||
      inputs.length < 1 ||
      inputs.length > 20 ||
      typeof requestText !== 'string'
    )
      throw new ApiException('VALIDATION_FAILED', 400);
    let candidates: ProposalCandidate[];
    try {
      candidates = inputs.map(validateProposalCandidate);
    } catch {
      throw new ApiException('VALIDATION_FAILED', 400);
    }
    return this.records
      .withTenantTransaction(context, async ({ tx, store }) => {
        const conversationId = await this.conversationForTurn(
          tx,
          context,
          turnId,
        );
        const items: AiProposalView[] = [];
        for (const candidate of candidates) {
          const snapshot = await this.snapshot(tx, store, context, candidate);
          if (!items.length)
            await this.ledger.assertFeature(context, 'write_proposal', tx);
          if (!items.length && coverage) snapshot.display.coverage = coverage;
          items.push(
            await this.operations.createValidatedInTransaction(
              tx,
              context,
              turnId,
              {
                itemKey: items.length + 1,
                conversationId,
                operationType: candidate.operationType,
                requestText: requestText.slice(0, 4000),
                proposal: candidate,
                targetRef: {
                  objectCode: candidate.objectCode,
                  recordId: candidate.recordId,
                },
                expectedVersion: snapshot.record.version,
                expectedPublicationId: snapshot.resolved.schema.publication.id,
              },
              snapshot.display,
            ),
          );
        }
        await finalize(tx, context, turnId, outcome);
        return { items, ...(coverage ? { coverage } : {}) };
      })
      .catch((error: unknown) =>
        recordRolledBackDenial(this.ledger, context, 'write_proposal', error),
      );
  }

  async retryCandidate(
    context: TenantContext,
    conversationId: string,
    proposalId: string,
  ) {
    return this.records
      .withTenantTransaction(context, async ({ tx, store }) => {
        const row = await this.operations.findFailedInConversation(
          tx,
          context,
          conversationId,
          proposalId,
        );
        if (!row) throw new ApiException('AI_TURN_NOT_FOUND', 404);
        const candidate = validateProposalCandidate(row.proposalJson);
        await this.snapshot(tx, store, context, candidate);
        return candidate;
      })
      .then(async (candidate) => {
        await this.ledger.assertFeature(context, 'write_proposal');
        return candidate;
      });
  }

  private async snapshot(
    tx: Tx,
    store: Parameters<
      Parameters<RecordsRepository['withTenantTransaction']>[1]
    >[0]['store'],
    context: TenantContext,
    candidate: ProposalCandidate,
  ) {
    await lockActor(tx, context);
    const resolved = await resolvePublishedObjectInTransaction(
      tx,
      context,
      candidate.objectCode,
    );
    requireReadable(resolved);
    requireUpdatable(resolved, candidate.operationType === 'UPDATE_RECORD');
    const record = await store.lockRecord({
      objectId: resolved.schema.object.id,
      recordId: candidate.recordId,
      ownerMemberId: ownerFor(
        resolved,
        context,
        candidate.operationType === 'UPDATE_RECORD',
      ),
    });
    if (
      !record ||
      !recordOwnerMatches(
        ownerFor(
          resolved,
          context,
          candidate.operationType === 'UPDATE_RECORD',
        ) ?? undefined,
        record.ownerMemberId,
      )
    )
      throw new ApiException('RECORD_NOT_FOUND', 404);
    if (
      !isGroupPeer(resolved.access, record) &&
      !recordOwnerMatches(
        recordOwnerFilter(resolved.access, context.memberId, true),
        record.ownerMemberId,
      )
    )
      throw new ApiException('RECORD_NOT_FOUND', 404);
    resolved.access = {
      ...resolved.access,
      fields: recordFieldAccess(resolved.access, record),
    };
    const display: StoredAiProposalDisplay = {
      title:
        candidate.operationType === 'UPDATE_RECORD'
          ? '修改记录'
          : candidate.operationType === 'CREATE_FOLLOW_UP'
            ? '创建跟进'
            : '添加备注',
      targetSummary: safeText(record.title),
      titleFieldKey: resolved.schema.object.titleFieldKey,
      changes: [],
      validationWarnings: [],
    };
    try {
      if (candidate.operationType === 'UPDATE_RECORD') {
        const allowed = new Set(
          modelFields(resolved, resolved.access.fields).map(
            ({ field }) => field.fieldKey,
          ),
        );
        if (
          Object.keys(candidate.values).some(
            (key) =>
              !allowed.has(key) && resolved.access.fields[key] === 'EDIT',
          )
        )
          throw new ApiException('VALIDATION_FAILED', 400);
        const normalized = await validateRecordMutation({
          mode: 'UPDATE',
          schema: resolved.schema,
          access: resolved.access,
          current: record.values,
          submitted: candidate.values,
          memberExists: (memberId) => store.memberExists(memberId),
        });
        display.changes = Object.entries(candidate.values).map(([key]) => ({
          fieldKey: key,
          label: safeText(
            resolved.schema.fields.find((field) => field.fieldKey === key)
              ?.label,
          ),
          before: safeText(record.values[key]),
          after: safeText(normalized.values[key]),
        }));
      } else if (candidate.operationType === 'CREATE_FOLLOW_UP') {
        const normalized = validateCreateFollowUpInput(candidate);
        display.changes = [
          { label: '标题', after: safeText(normalized.title) },
          { label: '到期时间', after: normalized.dueAt },
        ];
      } else {
        display.changes = [
          {
            label: 'NOTE',
            after: validateRecordActivityInput({
              activityType: 'NOTE',
              content: candidate.content,
            }),
          },
        ];
      }
    } catch (error) {
      safeValidation(error, resolved);
    }
    return { resolved, record, display };
  }

  async get(
    context: TenantContext,
    proposalId: string,
  ): Promise<AiProposalView> {
    return this.records.withTenantTransaction(context, async ({ tx }) => {
      const locked = await this.operations.lockOwned(tx, context, proposalId);
      if (locked.kind === 'NOT_FOUND')
        throw new ApiException('AI_TURN_NOT_FOUND', 404);
      return locked.kind === 'PROPOSED'
        ? this.getAfterReject(tx, context, proposalId)
        : locked.view;
    });
  }

  async reject(
    context: TenantContext,
    proposalId: string,
  ): Promise<AiProposalView> {
    return this.records.withTenantTransaction(context, async ({ tx }) => {
      const locked = await this.operations.lockOwned(tx, context, proposalId);
      if (locked.kind === 'NOT_FOUND')
        throw new ApiException('AI_TURN_NOT_FOUND', 404);
      if (locked.kind !== 'PROPOSED') return locked.view;
      const changed = await tx.aiOperation.updateMany({
        where: {
          id: proposalId,
          tenantId: context.tenantId,
          requestedByMemberId: context.memberId,
          status: 'PROPOSED',
        },
        data: { status: 'REJECTED' },
      });
      if (changed.count !== 1) throw new ApiException('AI_TURN_NOT_FOUND', 404);
      return {
        ...(await this.getAfterReject(tx, context, proposalId)),
        status: 'REJECTED',
      };
    });
  }

  private async getAfterReject(
    tx: Tx,
    context: TenantContext,
    id: string,
  ): Promise<AiProposalView> {
    const row = await tx.aiOperation.findFirst({
      where: {
        id,
        tenantId: context.tenantId,
        requestedByMemberId: context.memberId,
      },
    });
    if (!row) throw new ApiException('AI_TURN_NOT_FOUND', 404);
    return this.operations.projectInTransaction(tx, context, row);
  }

  async confirmBatch(
    context: TenantContext,
    turnId: string,
    items: ConfirmBatchItemDto[],
    meta: RequestMeta,
  ) {
    if (
      !Array.isArray(items) ||
      !items.length ||
      items.length > 20 ||
      new Set(items.map((item) => item.proposalId.toLowerCase())).size !==
        items.length
    )
      throw new ApiException('VALIDATION_FAILED', 400);
    const count = await this.operations.countOwnedBatchItems(
      context,
      turnId,
      items.map((item) => item.proposalId),
    );
    if (count !== items.length)
      throw new ApiException('AI_TURN_NOT_FOUND', 404);
    const results = [];
    for (const item of items) {
      const view = await this.confirm(
        context,
        item.proposalId,
        item.idempotencyKey,
        meta,
        item.edits,
      );
      const messages = {
        EXECUTED: '已执行',
        PROPOSED: '待确认',
        CONFLICTED: '目标已变化，请重新生成',
        FAILED: '操作未完成，请重新生成',
        EXPIRED: '提议已过期',
        REJECTED: '提议已取消',
      };
      const fieldMessage = Object.values(view.fieldErrors ?? {})
        .flat()
        .join('；');
      const failureMessage =
        view.failureCode && Object.hasOwn(API_ERROR_MESSAGES, view.failureCode)
          ? API_ERROR_MESSAGES[view.failureCode as ApiErrorCode]
          : messages[view.status];
      results.push({
        proposalId: item.proposalId,
        status: view.status,
        message: fieldMessage || failureMessage,
        changes: view.changes,
      });
    }
    return { items: results };
  }

  async confirm(
    context: TenantContext,
    proposalId: string,
    idempotencyKey: string,
    requestMeta: RequestMeta,
    edits?: Record<string, unknown>,
  ): Promise<AiProposalView> {
    // Idempotency is by locked proposal ID, including attempts carrying a new key.
    if (
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
        idempotencyKey,
      )
    )
      throw new ApiException('VALIDATION_FAILED', 400);
    let feature: AiFeature = 'write_proposal';
    let safeFieldCodes:
      | Record<
          string,
          'FIELD_REQUIRED' | 'FIELD_INVALID' | 'FIELD_OPTION_INACTIVE'
        >
      | undefined;
    try {
      return await this.records.withTenantTransaction(
        context,
        async ({ tx, store }) => {
          const locked = await this.operations.lockOwned(
            tx,
            context,
            proposalId,
          );
          if (locked.kind === 'NOT_FOUND')
            throw new ApiException('AI_TURN_NOT_FOUND', 404);
          if (locked.kind !== 'PROPOSED') {
            await this.ledger.assertFeature(context, feature, tx);
            return locked.view;
          }
          feature = locked.operation.draftId
            ? 'communication'
            : 'write_proposal';
          let row = locked.operation;
          if (edits && Object.keys(edits).length) {
            const candidate = applyProposalEdits(row.proposalJson, edits);
            const snapshot = await this.snapshot(tx, store, context, candidate);
            const original =
              row.displayChangesJson as unknown as StoredAiProposalDisplay;
            if (original.coverage)
              snapshot.display.coverage = original.coverage;
            row = await tx.aiOperation.update({
              where: { id: proposalId },
              data: {
                proposalJson: candidate,
                displayChangesJson:
                  snapshot.display as unknown as Prisma.InputJsonObject,
              },
            });
          }
          return this.executeOperation(
            { tx, store },
            context,
            proposalId,
            row,
            requestMeta,
            (codes) => {
              safeFieldCodes = codes;
            },
          );
        },
      );
    } catch (error) {
      if (isAiGovernanceError(error))
        return recordRolledBackDenial(this.ledger, context, feature, error);
      if (error instanceof ApiException && error.code === 'AI_TURN_NOT_FOUND')
        throw error;
      // The command transaction has rolled back. Never persist failure in it or
      // expose raw DB/provider exceptions; the conditional transition is separate.
      const state =
        error instanceof ApiException &&
        [403, 404, 409].includes(error.getStatus())
          ? 'CONFLICTED'
          : 'FAILED';
      const code =
        error instanceof ApiException && error.getStatus() < 500
          ? error.code
          : 'INTERNAL_ERROR';
      const final = await this.operations.markFailureIfProposed(
        context,
        proposalId,
        state,
        code,
        state === 'FAILED' ? safeFieldCodes : undefined,
        (tx) =>
          this.audit.appendReturningId(tx, {
            tenantId: context.tenantId,
            actorType: 'USER',
            actorId: context.userId,
            action: 'ai.proposal_failed',
            resourceType: 'ai_operation',
            resourceId: proposalId,
            after: { code, attemptId: idempotencyKey },
            ...requestMeta,
          }),
      );
      if (!final) throw new ApiException('AI_TURN_NOT_FOUND', 404);
      return final;
    }
  }

  async executeDraftItem(
    context: TenantContext,
    input: {
      draftId: string;
      itemKey: DraftItemKey;
      candidate: unknown;
      requestText: string;
    },
    meta: RequestMeta,
  ): Promise<AiProposalView> {
    if (!Object.hasOwn(draftOperations, input.itemKey))
      throw new ApiException('VALIDATION_FAILED', 400);
    return this.records
      .withTenantTransaction(context, async (session) => {
        const { tx, store } = session;
        // A draft is the lock for both absent items and their subsequent retries.
        const [draft] = await tx.$queryRaw<
          Array<{
            id: string;
            recordId: string;
            objectCode: string;
            expectedVersion: number;
            publicationId: string;
            expiresAt: Date;
            ready: boolean;
          }>
        >`
        SELECT d.id, d.record_id AS "recordId", o.code AS "objectCode", d.expected_version AS "expectedVersion",
          d.publication_id AS "publicationId", d.expires_at AS "expiresAt", d.output IS NOT NULL AS ready
        FROM ai_record_drafts d JOIN object_definitions o ON (o.tenant_id,o.id) = (d.tenant_id,d.object_id)
        WHERE d.id=${input.draftId}::uuid AND d.tenant_id=${context.tenantId}::uuid
          AND d.member_id=${context.memberId}::uuid
        FOR UPDATE OF d`;
        if (!draft) throw new ApiException('AI_TURN_NOT_FOUND', 404);
        if (!draft.ready)
          throw new ApiException('AI_MEMBER_TURN_IN_PROGRESS', 409);
        const identity = {
          tenantId: context.tenantId,
          draftId: draft.id,
          draftItemKey: input.itemKey,
        };
        const existing = await tx.aiOperation.findUnique({
          where: { tenantId_draftId_draftItemKey: identity },
        });
        if (existing?.status === 'EXECUTED') {
          await this.ledger.assertFeature(context, 'communication', tx);
          return this.operations.projectInTransaction(tx, context, existing);
        }

        const operationType = draftOperations[input.itemKey];
        const row =
          existing ??
          (await tx.aiOperation.create({
            data: {
              ...identity,
              requestedByMemberId: context.memberId,
              operationType,
              expectedVersion: draft.expectedVersion,
              expectedPublicationId: draft.publicationId,
              expiresAt: draft.expiresAt,
              requestText: input.requestText.slice(0, 4000),
              proposalJson: {},
              targetRefJson: {
                objectCode: draft.objectCode,
                recordId: draft.recordId,
              },
              displayChangesJson: {
                title: {
                  note: '添加备注',
                  followUp: '创建跟进',
                  fields: '修改记录',
                }[input.itemKey],
                changes: [],
                targetSummary: '',
              },
            },
          }));
        if (!store.withSavepoint) throw new ApiException('INTERNAL_ERROR', 500);
        try {
          return await store.withSavepoint(async () => {
            if (draft.expiresAt.getTime() <= Date.now())
              throw new ApiException('AI_TURN_NOT_FOUND', 404);
            let candidate: ProposalCandidate;
            try {
              candidate = validateProposalCandidate(input.candidate);
            } catch {
              throw new ApiException('VALIDATION_FAILED', 400);
            }
            if (
              candidate.recordId !== draft.recordId ||
              candidate.objectCode !== draft.objectCode ||
              candidate.operationType !== operationType
            )
              throw new ApiException('VALIDATION_FAILED', 400);
            const saved = await tx.aiOperation.update({
              where: { id: row.id },
              data: {
                status: 'PROPOSED',
                failureCode: null,
                auditId: null,
                proposalJson: candidate,
              },
            });
            return this.executeOperation(session, context, row.id, saved, meta);
          });
        } catch (error) {
          if (isAiGovernanceError(error)) throw error;
          // The savepoint rolled back any business writes and success audit. The
          // failed attempt commits under the same item lock with a safe reason.
          const code =
            error instanceof ApiException && error.getStatus() < 500
              ? error.code
              : 'INTERNAL_ERROR';
          const status =
            draft.expiresAt.getTime() <= Date.now()
              ? 'EXPIRED'
              : error instanceof ApiException &&
                  [403, 404, 409].includes(error.getStatus())
                ? 'CONFLICTED'
                : 'FAILED';
          const auditId = await this.audit.appendReturningId(tx, {
            tenantId: context.tenantId,
            actorType: 'USER',
            actorId: context.userId,
            action: 'ai.communication_item_failed',
            resourceType: 'ai_record_draft',
            resourceId: draft.id,
            reason: input.itemKey,
            after: { code },
            ...meta,
          });
          const failed = await tx.aiOperation.update({
            where: { id: row.id },
            data: {
              status,
              failureCode: code,
              auditId,
              confirmedByMemberId: context.memberId,
              confirmedAt: new Date(),
            },
          });
          return this.operations.projectInTransaction(tx, context, failed);
        }
      })
      .catch((error: unknown) =>
        recordRolledBackDenial(this.ledger, context, 'communication', error),
      );
  }

  private async executeOperation(
    { tx, store }: RecordsTransaction,
    context: TenantContext,
    proposalId: string,
    row: AiOperationRow,
    requestMeta: RequestMeta,
    onFieldError?: (codes: Record<string, AiFieldFailureCode>) => void,
  ): Promise<AiProposalView> {
    await lockActor(tx, context);
    let candidate: ProposalCandidate;
    try {
      candidate = validateProposalCandidate(row.proposalJson);
    } catch {
      throw new ApiException('VALIDATION_FAILED', 400);
    }
    if (row.operationType !== candidate.operationType)
      throw new ApiException('VALIDATION_FAILED', 400);
    // Stabilize publication and effective member override for the whole mutation.
    await tx.$queryRaw`SELECT id FROM object_definitions WHERE tenant_id=${context.tenantId}::uuid AND code=${candidate.objectCode} FOR UPDATE`;
    await tx.$queryRaw`SELECT id FROM object_permissions WHERE tenant_id=${context.tenantId}::uuid AND object_id=(SELECT id FROM object_definitions WHERE tenant_id=${context.tenantId}::uuid AND code=${candidate.objectCode}) AND subject_member_id=${context.memberId}::uuid FOR UPDATE`;
    const resolved = await resolvePublishedObjectInTransaction(
      tx,
      context,
      candidate.objectCode,
    );
    requireReadable(resolved);
    requireUpdatable(resolved, candidate.operationType === 'UPDATE_RECORD');
    const ownerMemberId = ownerFor(
      resolved,
      context,
      candidate.operationType === 'UPDATE_RECORD',
    );
    const record = await store.lockRecord({
      objectId: resolved.schema.object.id,
      recordId: candidate.recordId,
      ownerMemberId,
    });
    if (
      !record ||
      !recordOwnerMatches(ownerMemberId ?? undefined, record.ownerMemberId)
    )
      throw new ApiException('RECORD_NOT_FOUND', 404);
    if (
      !isGroupPeer(resolved.access, record) &&
      !recordOwnerMatches(
        recordOwnerFilter(resolved.access, context.memberId, true),
        record.ownerMemberId,
      )
    )
      throw new ApiException('RECORD_NOT_FOUND', 404);
    resolved.access = {
      ...resolved.access,
      fields: recordFieldAccess(resolved.access, record),
    };
    if (row.draftId && row.expiresAt.getTime() <= Date.now())
      throw new ApiException('AI_TURN_NOT_FOUND', 404);
    if (candidate.operationType === 'UPDATE_RECORD') {
      for (const key of Object.keys(candidate.values)) {
        const access = resolved.access.fields[key];
        if (!access || access === 'HIDDEN')
          throw new ApiException('FIELD_HIDDEN', 403);
        if (access !== 'EDIT') throw new ApiException('FIELD_READ_ONLY', 403);
      }
    }
    await this.ledger.assertFeature(
      context,
      row.draftId ? 'communication' : 'write_proposal',
      tx,
    );
    if (
      resolved.schema.publication.id !== row.expectedPublicationId ||
      (record.version !== row.expectedVersion &&
        !(await this.operations.siblingWroteVersion(
          tx,
          row,
          candidate.objectCode,
          record.id,
          record.version,
        )))
    )
      throw new ApiException('RECORD_VERSION_CONFLICT', 409);
    const meta = {
      ...requestMeta,
      actionAudit: { aiOperationId: proposalId },
    };
    let auditId: string;
    let result: Prisma.InputJsonObject;
    try {
      if (candidate.operationType === 'UPDATE_RECORD') {
        const executed = await updateRecordCommand({
          store,
          resolved,
          context,
          recordId: candidate.recordId,
          input: {
            version: record.version,
            values: candidate.values,
          },
          meta,
        });
        auditId = executed.auditId;
        result = {
          objectCode: candidate.objectCode,
          recordId: candidate.recordId,
        };
      } else if (candidate.operationType === 'ADD_ACTIVITY_NOTE') {
        const executed = await createRecordActivityCommand({
          store,
          resolved,
          context,
          recordId: candidate.recordId,
          input: { activityType: 'NOTE', content: candidate.content },
          meta,
          clock: () => new Date(),
          idGenerator: randomUUID,
        });
        auditId = executed.auditId;
        result = {
          objectCode: candidate.objectCode,
          recordId: candidate.recordId,
          activityId: executed.activity.id,
        };
      } else {
        const validated = validateCreateFollowUpInput(candidate);
        let generatedAuditId: string | undefined;
        const item = await createFollowUpCommand(
          tx,
          context,
          { recordId: candidate.recordId, ...validated },
          meta,
          {
            objectId: resolved.schema.object.id,
            recordId: candidate.recordId,
            expectedRole: context.role,
            requiredOwnerMemberId: ownerMemberId ?? undefined,
          },
          {
            audit: this.audit,
            onAuditId: (id) => {
              generatedAuditId = id;
            },
          },
        );
        if (!generatedAuditId) throw new ApiException('INTERNAL_ERROR', 500);
        auditId = generatedAuditId;
        result = {
          objectCode: candidate.objectCode,
          recordId: candidate.recordId,
          followUpId: item.id,
        };
      }
    } catch (error) {
      if (
        candidate.operationType === 'UPDATE_RECORD' &&
        error instanceof ApiException &&
        ['FIELD_REQUIRED', 'FIELD_INVALID', 'FIELD_OPTION_INACTIVE'].includes(
          error.code,
        )
      ) {
        const keys = Object.keys(error.fieldErrors);
        if (keys.length === 1) {
          const key = keys[0];
          if (
            key !== '__proto__' &&
            key !== 'constructor' &&
            key !== 'prototype' &&
            Object.hasOwn(candidate.values, key) &&
            resolved.schema.fields.some((field) => field.fieldKey === key) &&
            Object.hasOwn(resolved.access.fields, key) &&
            resolved.access.fields[key] === 'EDIT'
          )
            onFieldError?.({
              [key]: error.code as
                'FIELD_REQUIRED' | 'FIELD_INVALID' | 'FIELD_OPTION_INACTIVE',
            });
        }
      }
      throw error;
    }
    // A note can renew a pool lease and an update can trigger automations.
    // Read the resulting version while the target is still locked.
    const after = await tx.record.findUniqueOrThrow({
      where: { tenantId_id: { tenantId: context.tenantId, id: record.id } },
      select: { version: true },
    });
    result = { ...result, recordVersion: after.version };
    await this.operations.markExecuted(
      tx,
      context,
      proposalId,
      auditId,
      result,
    );
    return {
      ...(await this.getAfterReject(tx, context, proposalId)),
      status: 'EXECUTED',
      auditId,
    };
  }

  private async conversationForTurn(
    tx: Tx,
    context: TenantContext,
    turnId: string,
  ): Promise<string> {
    const turn = await tx.aiMessage.findFirst({
      where: {
        tenantId: context.tenantId,
        turnId,
        role: 'USER',
        conversation: {
          createdByMemberId: context.memberId,
          deletedAt: null,
        },
      },
      select: { conversationId: true },
    });
    if (!turn) throw new ApiException('AI_TURN_NOT_FOUND', 404);
    return turn.conversationId;
  }
}
