import { isDeepStrictEqual } from 'node:util';
import type { Prisma, PrismaClient } from '@crm/database';
import { validateTransitionActions } from '../modules/actions/action-draft.policy';
import type {
  ActionRecordRef,
  ActionValueSource,
} from '../modules/actions/action.types';
import { validateAutomationRules } from '../modules/automations/automation.policy';
import type {
  AutomationMapping,
  AutomationRule,
} from '../modules/automations/automation.types';
import { resolveEffectiveAccess } from '../modules/objects/effective-access';
import type { PublishedObjectSchema } from '../modules/objects/object-schema';
import { parsePublishedObjectSchema } from '../modules/objects/published-object.service';
import {
  configOf,
  analyzePoolProtectionSources,
  validatePoolConfig,
} from '../modules/records/record-pool-config';

export function checkReviewTarget(
  url?: string,
  tenantId?: string,
  environment?: string,
) {
  const target = url && URL.parse(url);
  if (
    !target ||
    environment?.toLowerCase() === 'production' ||
    !['postgres:', 'postgresql:'].includes(target.protocol) ||
    target.hostname !== '127.0.0.1' ||
    !target.port ||
    target.search ||
    target.hash ||
    target.username !== 'crm_app' ||
    !target.password ||
    !/^\/crm_(?:[a-z0-9_]+_)?test$/.test(target.pathname) ||
    !tenantId ||
    !/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(tenantId)
  )
    throw new Error('An explicit local test copy and tenant UUID are required');
  return { url: target.href, tenantId };
}

export function reviewVersions(
  version: number,
  lifecycleVersionOffset: number,
  publication?: { number: number; sourceDraftVersion: number },
) {
  // As in toObjectDraftResponse, stopping or restoring a table consumes a version.
  return {
    version,
    publication: publication?.number ?? null,
    sourceDraftVersion: publication?.sourceDraftVersion ?? null,
    hasUnpublishedChanges:
      !publication ||
      publication.sourceDraftVersion < version - lifecycleVersionOffset,
  };
}

// Only the projected attributes are compared. Never merge a snapshot or a mapping into output.
function compare<P, D>(published: P, draft: D) {
  return isDeepStrictEqual(published, draft)
    ? { published }
    : { published, draft };
}

interface Field {
  fieldKey: string;
  type: string;
  required: boolean;
}

export function reviewFields(
  published: (Field & { isSystem: boolean })[],
  employeeAccess: PublishedObjectSchema['employeeAccess'] | undefined,
  draft: (Field & { status: string; permissions: { access: string }[] })[],
) {
  const { fields } = resolveEffectiveAccess({
    role: 'EMPLOYEE',
    schema: { fields: published, employeeAccess },
  });
  const live = new Map(
    published.map(({ fieldKey, type, required }) => [
      fieldKey,
      { type, required, access: fields[fieldKey] },
    ]),
  );
  const next = new Map(
    draft
      .filter((field) => field.status === 'ACTIVE')
      .map(({ fieldKey, type, required, permissions }) => [
        fieldKey,
        { type, required, access: permissions[0]?.access ?? 'HIDDEN' },
      ]),
  );
  return Object.fromEntries(
    [...new Set([...live.keys(), ...next.keys()])]
      .sort()
      .map((key) => [
        key,
        compare(live.get(key) ?? null, next.get(key) ?? null),
      ]),
  );
}

function reviewSource(
  value: ActionValueSource | ActionRecordRef | AutomationMapping,
) {
  const { source } = value;
  if (source === 'SOURCE_FIELD') return { source, fieldKey: value.fieldKey };
  if (source === 'SOURCE_META') return { source, property: value.property };
  if (source === 'ACTION_OUTPUT')
    return { source, actionKey: value.actionKey, property: value.property };
  return { source };
}

export function reviewMappings(
  values: Record<string, ActionValueSource | AutomationMapping>,
) {
  return Object.fromEntries(
    Object.entries(values).map(([key, value]) => [key, reviewSource(value)]),
  );
}

function automationSummary(rules: AutomationRule[]) {
  return rules.map((rule) => ({
    key: rule.key,
    enabled: rule.enabled,
    allowedRoles: rule.allowedRoles,
    owner: rule.owner,
    targetObjectCode: rule.targetObjectCode,
    trigger: rule.trigger.type,
    triggerFieldKey:
      rule.trigger.type === 'FIELD_CHANGED' ? rule.trigger.fieldKey : undefined,
    mappings: reviewMappings(rule.mappings),
  }));
}

export function workflowSummary(
  workflow?: {
    initialStateKey: string | null;
    states: { key: string; isTerminal: boolean }[];
    transitions: {
      key: string;
      fromStateKey: string;
      toStateKey: string;
      allowedRoles: string[];
      requiredFieldKeys: string[];
      actions: unknown;
    }[];
  } | null,
) {
  if (!workflow) return null;
  return {
    initialStateKey: workflow.initialStateKey,
    states: workflow.states.map(({ key, isTerminal }) => ({ key, isTerminal })),
    transitions: workflow.transitions.map((transition) => ({
      key: transition.key,
      fromStateKey: transition.fromStateKey,
      toStateKey: transition.toStateKey,
      allowedRoles: transition.allowedRoles,
      requiredFieldKeys: transition.requiredFieldKeys,
      actions: validateTransitionActions(transition.actions as unknown[], {
        fieldPath: 'actions',
      }).map((action) => {
        const step = { key: action.key, type: action.type };
        switch (action.type) {
          case 'CREATE_RECORD':
            return {
              ...step,
              owner: action.owner?.source,
              targetObjectCode: action.targetObjectCode,
              mappings: reviewMappings(action.values),
            };
          case 'UPDATE_RECORD':
            return { ...step, mappings: reviewMappings(action.values) };
          case 'ASSIGN_OWNER':
            return { ...step, owner: action.owner.source };
          case 'CREATE_RELATION':
            return {
              ...step,
              left: reviewSource(action.left),
              right: reviewSource(action.right),
            };
          case 'CREATE_FOLLOW_UP':
            return {
              ...step,
              target: reviewSource(action.target),
              title: reviewSource(action.title),
              dueAt: reviewSource(action.dueAt),
              assignee: action.assignee.source,
            };
        }
        action satisfies never;
      }),
    })),
  };
}

async function readObjects(tx: Prisma.TransactionClient, tenantId: string) {
  const objects = await tx.objectDefinition.findMany({
    where: { tenantId, deletedAt: null },
    orderBy: { code: 'asc' },
    select: {
      code: true,
      status: true,
      version: true,
      lifecycleVersionOffset: true,
      titleFieldKey: true,
      settings: true,
      activePublication: { select: { configuration: true } },
      poolConfigVersion: true,
      poolEnabled: true,
      poolOwnershipTtlHours: true,
      poolLifecycleEnabled: true,
      poolContactTtlHours: true,
      poolFollowUpTtlHours: true,
      poolProtectionRules: true,
      fields: {
        select: {
          fieldKey: true,
          type: true,
          required: true,
          status: true,
          permissions: {
            where: { subjectRole: 'EMPLOYEE' },
            select: { access: true },
          },
        },
      },
      permissions: {
        where: { subjectType: 'ROLE', subjectRole: 'EMPLOYEE' },
        select: {
          canRead: true,
          canCreate: true,
          canUpdate: true,
          canImport: true,
          canExport: true,
          readScope: true,
          updateScope: true,
        },
      },
      workflow: {
        select: {
          isEnabled: true,
          initialStateKey: true,
          states: {
            orderBy: [{ sortOrder: 'asc' }, { key: 'asc' }],
            select: { key: true, isTerminal: true },
          },
          transitions: {
            orderBy: [{ sortOrder: 'asc' }, { key: 'asc' }],
            select: {
              key: true,
              fromStateKey: true,
              toStateKey: true,
              allowedRoles: true,
              requiredFieldKeys: true,
              actions: true,
            },
          },
        },
      },
    },
  });
  return objects.map((object) => ({
    object,
    schema: object.activePublication
      ? parsePublishedObjectSchema(object.activePublication.configuration)
      : null,
  }));
}

async function readOwnership(tx: Prisma.TransactionClient, tenantId: string) {
  // Same legacy and expired buckets as RecordPoolService.getConfig. Count in
  // PostgreSQL so no record values, member IDs or individual deadlines leave it.
  return tx.$queryRaw<{ code: string; [key: string]: number | string }[]>`
    SELECT o.code,
      count(r.id)::int AS total,
      count(r.id) FILTER (WHERE r.in_public_pool)::int AS "inPool",
      count(r.id) FILTER (WHERE r.owner_member_id IS NOT NULL)::int AS owned,
      count(r.id) FILTER (WHERE r.pool_stage IS NULL AND r.owner_member_id IS NULL AND NOT r.in_public_pool)::int AS "legacyUnassigned",
      count(r.id) FILTER (WHERE r.pool_stage IS NULL AND r.in_public_pool)::int AS "legacyPool",
      count(r.id) FILTER (WHERE r.pool_stage IS NULL AND r.owner_member_id IS NOT NULL)::int AS "legacyOwned",
      count(r.id) FILTER (WHERE r.pool_stage = 'PROTECTED')::int AS protected,
      count(r.id) FILTER (WHERE r.protection_needs_review)::int AS "protectionNeedsReview",
      count(r.id) FILTER (WHERE r.owner_member_id IS NOT NULL
        AND (m.status IS DISTINCT FROM 'ACTIVE' OR u.status IS DISTINCT FROM 'ACTIVE'))::int AS "inactiveOwner",
      count(r.id) FILTER (WHERE r.owner_member_id IS NOT NULL AND r.ownership_expires_at <= now()
        AND r.pool_stage IS DISTINCT FROM 'PROTECTED')::int AS "expiredCount"
    FROM object_definitions o
    LEFT JOIN records r ON r.tenant_id = o.tenant_id AND r.object_id = o.id AND r.deleted_at IS NULL
    LEFT JOIN tenant_members m ON m.tenant_id = r.tenant_id AND m.id = r.owner_member_id
    LEFT JOIN users u ON u.id = m.user_id
    WHERE o.tenant_id = ${tenantId}::uuid AND o.deleted_at IS NULL
    GROUP BY o.code`;
}

export async function reviewTenant(db: PrismaClient, tenantId: string) {
  return db.$transaction(
    async (tx) => {
      await tx.$executeRaw`SET TRANSACTION READ ONLY`;
      const [session] = await tx.$queryRaw<{ valid: boolean; asOf: Date }[]>`
        SELECT now() AS "asOf", current_database() ~* '(^|_)test(_|$)'
          AND current_user = 'crm_app' AND NOT rolsuper AND NOT rolbypassrls
          AND current_setting('transaction_read_only') = 'on' AS valid
        FROM pg_roles WHERE rolname = current_user`;
      if (!session?.valid)
        throw new Error('Restricted read-only session required');
      // Tenant policies also expect an explicit user context. No actor is impersonated.
      await tx.$queryRaw`SELECT set_config('app.user_id', '', true), set_config('app.tenant_id', ${tenantId}, true)`;
      const tenant = await tx.tenant.findUniqueOrThrow({
        where: { id: tenantId },
        select: { status: true },
      });
      const objects = await readObjects(tx, tenantId);
      const records = new Map(
        (await readOwnership(tx, tenantId)).map(({ code, ...counts }) => [
          code,
          counts,
        ]),
      );
      const states = new Map(
        objects
          .filter(({ object, schema }) => object.status === 'ACTIVE' && schema)
          .map(({ object, schema }) => [
            object.code,
            schema?.workflow?.states.map((s) => s.key) ?? [],
          ]),
      );
      return {
        asOf: session.asOf,
        tenantStatus: tenant.status,
        objects: objects.map(({ object, schema }) => {
          const pool = configOf(object);
          validatePoolConfig(pool);
          const access = schema?.employeeAccess;
          const automations = validateAutomationRules(
            (object.settings as { automations?: unknown } | null)
              ?.automations ?? [],
            object.code,
            object.fields.map((f) => f.fieldKey),
          );
          return {
            code: object.code,
            status: object.status,
            ...reviewVersions(
              object.version,
              object.lifecycleVersionOffset,
              schema?.publication,
            ),
            titleFieldKey: compare(
              schema?.object.titleFieldKey ?? null,
              object.titleFieldKey,
            ),
            employeeDefault: compare(
              access
                ? {
                    canCreate: access.canCreate,
                    canRead: access.canRead,
                    canUpdate: access.canUpdate,
                    canImport: access.canImport ?? null,
                    canExport: access.canExport ?? null,
                    readScope: access.readScope,
                    updateScope: access.updateScope,
                  }
                : null,
              object.permissions[0] ?? null,
            ),
            fields: reviewFields(schema?.fields ?? [], access, object.fields),
            workflow: compare(
              workflowSummary(schema?.workflow),
              workflowSummary(
                object.workflow?.isEnabled ? object.workflow : null,
              ),
            ),
            automations: compare(
              automationSummary(schema?.automations ?? []),
              automationSummary(automations),
            ),
            pool: {
              version: pool.version,
              enabled: pool.enabled,
              lifecycleEnabled: pool.lifecycleEnabled,
              ownershipTtlHours: pool.ownershipTtlHours,
              contactTtlHours: pool.contactTtlHours,
              followUpTtlHours: pool.followUpTtlHours,
              protectionRules: pool.protectionRules?.map(
                ({ sourceObjectCode, statusKeys }) => ({
                  sourceObjectCode,
                  statusKeys,
                }),
              ),
              issues: analyzePoolProtectionSources(pool, states).map(
                (issue) => issue.code,
              ),
            },
            records: records.get(object.code),
          };
        }),
      };
    },
    { isolationLevel: 'RepeatableRead', timeout: 30000 },
  );
}

async function main() {
  const { CRM_REVIEW_DATABASE_URL, CRM_REVIEW_TENANT_ID, NODE_ENV } =
    process.env;
  let target;
  try {
    target = checkReviewTarget(
      CRM_REVIEW_DATABASE_URL,
      CRM_REVIEW_TENANT_ID,
      NODE_ENV,
    );
  } catch {
    console.error(
      '请指定本机测试副本 CRM_REVIEW_DATABASE_URL 和 CRM_REVIEW_TENANT_ID。',
    );
    process.exitCode = 2;
    return;
  }
  const { createDatabaseClient } = await import('@crm/database');
  const db = createDatabaseClient(target.url);
  try {
    console.log(
      JSON.stringify(await reviewTenant(db, target.tenantId), null, 2),
    );
  } finally {
    await db.$disconnect();
  }
}

if (require.main === module) {
  void main().catch(() => {
    console.error('核对失败，请检查隔离库、受限角色、公司 UUID 及配置结构。');
    process.exitCode = 1;
  });
}
