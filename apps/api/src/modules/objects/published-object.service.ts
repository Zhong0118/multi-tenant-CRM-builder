import { validateAutomationRules } from '../automations/automation.policy';
import { Inject, Injectable, Logger } from '@nestjs/common';

import { ApiException } from '../../common/errors/api.exception';
import type { TenantContext } from '../../common/tenancy/tenant-context';
import type { PublishedAction } from '../actions/action.types';
import { validateTransitionActions } from '../actions/action-draft.policy';
import type {
  PublishedWorkflow,
  PublishedWorkflowState,
  PublishedWorkflowTransition,
  WorkflowRole,
} from '../workflows/workflow.types';
import {
  recordTransferActions,
  resolveEffectiveAccess,
  queryFieldAccess,
  type EffectiveObjectAccess,
} from './effective-access';
import {
  PUBLISHED_FIELD_TYPES,
  validAttachmentLimits,
  manualImportField,
  isSortableFieldType,
  isSystemRecordSortField,
  type JsonValue,
  type PublishedField,
  type PublishedFieldAccess,
  type PublishedObjectSchema,
} from './object-schema';
import type {
  PublishedObjectRecord,
  PublishedObjectRepository,
} from './published-object.repository';
import type { GroupOwnerMember } from './record-read-scope';

export const PUBLISHED_OBJECT_REPOSITORY = Symbol(
  'PUBLISHED_OBJECT_REPOSITORY',
);

export interface RuntimeObjectNavigation {
  code: string;
  name: string;
  icon: string | null;
  sortOrder: number;
  canCreate: boolean;
  canRead: boolean;
  canUpdate: boolean;
}

export interface RuntimeObjectSchema {
  groupFieldAccess?: Record<string, PublishedFieldAccess>;
  queryFieldKeys?: string[];
  workflowEnabled?: boolean;
  publication: { number: number; publishedAt: string };
  object: {
    code: string;
    name: string;
    description: string | null;
    titleFieldKey: string;
    icon: string | null;
    sortOrder: number;
  };
  fields: Array<
    PublishedField & {
      access: PublishedFieldAccess;
      importManualOnly?: boolean;
    }
  >;
  defaultView: PublishedObjectSchema['defaultView'];
  actions: {
    canImport: boolean;
    canExport: boolean;
    canCreate: boolean;
    canRead: boolean;
    canUpdate: boolean;
    canDelete: boolean;
  };
  scopes: {
    read: EffectiveObjectAccess['readScope'];
    update: EffectiveObjectAccess['updateScope'];
  };
  ownerMembers?: GroupOwnerMember[];
}

export interface ResolvedObjectSchema {
  poolEnabled?: boolean;
  poolLifecycleEnabled?: boolean;
  schema: PublishedObjectSchema;
  access: EffectiveObjectAccess;
  visibleSchema: RuntimeObjectSchema;
}

@Injectable()
export class PublishedObjectService {
  constructor(
    @Inject(PUBLISHED_OBJECT_REPOSITORY)
    private readonly repository: PublishedObjectRepository,
  ) {}

  async listAccessible(
    context: TenantContext,
  ): Promise<RuntimeObjectNavigation[]> {
    const records = await this.repository.list(context);
    return records
      .flatMap((record) => {
        if (record.status !== 'ACTIVE' || record.configuration === null)
          return [];
        const schema = parsePublishedObjectRecord(record);
        const access = resolveEffectiveAccess({
          schema,
          memberId: context.memberId,
          role: context.role,
          memberOverride: record.memberOverride,
          groupOwnerMemberIds: record.groupOwnerMemberIds,
          memberFieldOverrides: record.memberFieldOverrides,
        });
        if (!isReadable(schema, access)) return [];
        return [
          {
            code: schema.object.code,
            name: schema.object.name,
            icon: schema.object.icon,
            sortOrder: schema.object.sortOrder,
            canCreate: access.canCreate,
            canRead: access.canRead,
            canUpdate: access.canUpdate,
          },
        ];
      })
      .sort(
        (left, right) =>
          left.sortOrder - right.sortOrder ||
          left.code.localeCompare(right.code),
      );
  }

  async resolveRuntimeSchema(
    context: TenantContext,
    objectCode: string,
  ): Promise<ResolvedObjectSchema> {
    const resolved = resolvePublishedObjectRecord(
      await this.repository.findByCode(context, objectCode),
      context.role,
    );
    // The UI read path stays gated: unlike an Action target, a schema handed to
    // a reader must be readable (§46.3).
    if (!isReadable(resolved.schema, resolved.access)) {
      throw new ApiException('OBJECT_ACTION_FORBIDDEN', 403);
    }
    return resolved;
  }
}

const logger = new Logger('PublishedObjectService');

/**
 * Parses a stored publication record and proves the snapshot still matches the
 * object definition it was published for. A snapshot that cannot be read is a
 * server fault, never a client one.
 */
export function parsePublishedObjectRecord(
  record: PublishedObjectRecord,
): PublishedObjectSchema {
  try {
    const schema = parsePublishedObjectSchema(record.configuration);
    // Draft ordering can change without republishing the immutable snapshot.
    if (schema.object.id !== record.id || schema.object.code !== record.code) {
      throw new Error('Published snapshot does not match active object');
    }
    return schema;
  } catch {
    logger.error(
      `Invalid published object snapshot for object ${record.id} (${record.code})`,
    );
    throw new ApiException('INTERNAL_ERROR', 500);
  }
}

/**
 * The single resolution path from a stored record to runtime schema, effective
 * access and the projected Web schema, for every caller: HTTP read paths and
 * the Action Engine's transaction-aware resolver.
 *
 * It applies NO read gate. §46.3 requires a Transition to resolve a Target the
 * Actor may create but not read, so `canCreate`/`canUpdate` and field
 * permission stay the consuming domain command's decision (see `isReadable`
 * for the gate the UI path adds on top).
 */
export function resolvePublishedObjectRecord(
  record: PublishedObjectRecord | null,
  role: TenantContext['role'],
): ResolvedObjectSchema {
  if (!record || record.status === 'DRAFT' || record.configuration === null) {
    throw new ApiException('OBJECT_NOT_FOUND', 404);
  }
  const schema = parsePublishedObjectRecord(record);
  const access = resolveEffectiveAccess({
    schema,
    memberId: record.memberId,
    role,
    memberOverride: record.memberOverride,
    groupOwnerMemberIds: record.groupOwnerMemberIds,
    memberFieldOverrides: record.memberFieldOverrides,
  });
  if (access.groupFieldAccess) {
    access.groupTitleHidden =
      (access.groupFieldAccess[schema.object.titleFieldKey] ?? 'HIDDEN') ===
      'HIDDEN';
    access.ownTitleHidden =
      (access.fields[schema.object.titleFieldKey] ?? 'HIDDEN') === 'HIDDEN';
  }
  if (record.status === 'ARCHIVED') {
    if (!isReadable(schema, access))
      throw new ApiException('OBJECT_NOT_FOUND', 404);
    throw new ApiException('OBJECT_ARCHIVED', 409);
  }
  return {
    schema,
    access,
    poolEnabled: record.poolEnabled ?? false,
    poolLifecycleEnabled: record.poolLifecycleEnabled ?? false,
    visibleSchema: {
      ...projectRuntimeSchema(schema, access),
      ...(access.readScope === 'GROUP'
        ? { ownerMembers: record.groupOwnerMembers ?? [] }
        : {}),
    },
  };
}

/**
 * Read visibility: readable, with a readable scope and a visible title field.
 * The UI read paths and the Action Engine's READ paths apply it — never the
 * Action target resolver, which only resolves a schema for a create (§46.3).
 */
export function isReadable(
  schema: PublishedObjectSchema,
  access: EffectiveObjectAccess,
): boolean {
  return (
    access.canRead &&
    access.readScope !== 'NONE' &&
    ((access.fields[schema.object.titleFieldKey] ?? 'HIDDEN') !== 'HIDDEN' ||
      (access.groupFieldAccess != null &&
        (access.groupFieldAccess[schema.object.titleFieldKey] ?? 'HIDDEN') !==
          'HIDDEN'))
  );
}

function projectRuntimeSchema(
  schema: PublishedObjectSchema,
  access: EffectiveObjectAccess,
): RuntimeObjectSchema {
  const fields = schema.fields.flatMap((field) => {
    const fieldAccess = access.fields[field.fieldKey] ?? 'HIDDEN';
    return fieldAccess === 'HIDDEN' &&
      (!access.groupFieldAccess ||
        access.groupFieldAccess[field.fieldKey] === 'HIDDEN')
      ? []
      : [
          {
            ...field,
            access: fieldAccess,
            ...((fieldAccess === 'EDIT' || fieldAccess === 'CREATE_ONLY') &&
            manualImportField(schema, field.fieldKey)
              ? { importManualOnly: true }
              : {}),
          },
        ];
  });
  const visibleKeys = new Set(fields.map((field) => field.fieldKey));
  return {
    ...(access.groupFieldAccess
      ? {
          groupFieldAccess: access.groupFieldAccess,
          queryFieldKeys: Object.keys(queryFieldAccess(access)).filter(
            (key) => queryFieldAccess(access)[key] !== 'HIDDEN',
          ),
        }
      : {}),
    workflowEnabled: schema.workflow !== undefined,
    publication: {
      number: schema.publication.number,
      publishedAt: schema.publication.publishedAt,
    },
    object: {
      code: schema.object.code,
      name: schema.object.name,
      description: schema.object.description,
      titleFieldKey: schema.object.titleFieldKey,
      icon: schema.object.icon,
      sortOrder: schema.object.sortOrder,
    },
    fields,
    defaultView: {
      ...schema.defaultView,
      sort:
        isSystemRecordSortField(schema.defaultView.sort.field) ||
        (queryFieldAccess(access)[schema.defaultView.sort.field] ??
          'HIDDEN') !== 'HIDDEN'
          ? { ...schema.defaultView.sort }
          : { field: 'updatedAt', direction: 'desc' },
      columnFieldKeys: schema.defaultView.columnFieldKeys.filter((fieldKey) =>
        visibleKeys.has(fieldKey),
      ),
      ...(schema.defaultView.searchFieldKeys === undefined
        ? {}
        : {
            searchFieldKeys: schema.defaultView.searchFieldKeys.filter(
              (fieldKey) => visibleKeys.has(fieldKey),
            ),
          }),
    },
    actions: {
      ...recordTransferActions(access),
      canCreate: access.canCreate,
      canRead: access.canRead,
      canUpdate: access.canUpdate,
      canDelete: access.canDelete,
    },
    scopes: { read: access.readScope, update: access.updateScope },
  };
}

export function parsePublishedObjectSchema(
  value: unknown,
): PublishedObjectSchema {
  const root = keyedObject(
    value,
    ['publication', 'object', 'fields', 'defaultView', 'employeeAccess'],
    ['workflow', 'automations'],
  );
  const publication = strictObject(root.publication, [
    'id',
    'number',
    'sourceDraftVersion',
    'publishedAt',
  ]);
  const object = strictObject(root.object, [
    'id',
    'code',
    'name',
    'description',
    'titleFieldKey',
    'icon',
    'sortOrder',
  ]);
  const defaultView = parseDefaultView(root.defaultView);
  const sort = strictObject(defaultView.sort, ['field', 'direction']);
  const employeeAccess = keyedObject(
    root.employeeAccess,
    [
      'canCreate',
      'canRead',
      'canUpdate',
      'canDelete',
      'readScope',
      'updateScope',
      'fields',
    ],
    ['canImport', 'canExport'],
  );

  assertString(publication.id);
  assertPositiveInteger(publication.number);
  assertPositiveInteger(publication.sourceDraftVersion);
  assertDateTime(publication.publishedAt);
  assertString(object.id);
  assertString(object.code);
  assertString(object.name);
  assertNullableString(object.description);
  assertString(object.titleFieldKey);
  assertNullableString(object.icon);
  assertInteger(object.sortOrder);
  if (!Array.isArray(root.fields)) invalidSnapshot();
  const fields = root.fields.map(parseField);
  const fieldKeys = new Set(fields.map((field) => field.fieldKey));
  if (
    fieldKeys.size !== fields.length ||
    !fieldKeys.has(object.titleFieldKey)
  ) {
    invalidSnapshot();
  }
  if (defaultView.code !== 'default') invalidSnapshot();
  assertString(defaultView.name);
  const columnFieldKeys = parseStringArray(defaultView.columnFieldKeys);
  if (columnFieldKeys.some((fieldKey) => !fieldKeys.has(fieldKey))) {
    invalidSnapshot();
  }
  const searchFieldKeys =
    defaultView.searchFieldKeys === undefined
      ? undefined
      : parseStringArray(defaultView.searchFieldKeys);
  if (searchFieldKeys?.some((fieldKey) => !fieldKeys.has(fieldKey))) {
    invalidSnapshot();
  }
  assertString(sort.field);
  if (
    !isSystemRecordSortField(sort.field) &&
    !fields.some(
      (field) =>
        field.fieldKey === sort.field && isSortableFieldType(field.type),
    )
  ) {
    invalidSnapshot();
  }
  if (sort.direction !== 'asc' && sort.direction !== 'desc') invalidSnapshot();
  if (employeeAccess.canImport !== undefined)
    assertBoolean(employeeAccess.canImport);
  if (employeeAccess.canExport !== undefined)
    assertBoolean(employeeAccess.canExport);
  assertBoolean(employeeAccess.canCreate);
  assertBoolean(employeeAccess.canRead);
  assertBoolean(employeeAccess.canUpdate);
  if (employeeAccess.canDelete !== false) invalidSnapshot();
  assertScope(employeeAccess.readScope);
  assertScope(employeeAccess.updateScope);
  const fieldAccess = plainObject(employeeAccess.fields);
  if (Object.keys(fieldAccess).some((fieldKey) => !fieldKeys.has(fieldKey))) {
    invalidSnapshot();
  }
  for (const field of fields) {
    if (
      field.type === 'ATTACHMENT' &&
      (field.fieldKey === object.titleFieldKey ||
        searchFieldKeys?.includes(field.fieldKey) ||
        field.required ||
        field.defaultValue !== null ||
        !Object.hasOwn(fieldAccess, field.fieldKey) ||
        fieldAccess[field.fieldKey] === 'CREATE_ONLY' ||
        !validAttachmentLimits(field.config))
    )
      invalidSnapshot();
  }
  for (const accessValue of Object.values(fieldAccess)) {
    if (
      !['EDIT', 'CREATE_ONLY', 'READ_ONLY', 'HIDDEN'].includes(
        String(accessValue),
      )
    ) {
      invalidSnapshot();
    }
  }
  const workflow =
    root.workflow === undefined
      ? undefined
      : parseWorkflow(root.workflow, fieldKeys);

  const schema = structuredClone(value) as PublishedObjectSchema;
  // §35: the parsed workflow is the normalized representation Runtime executes.
  // Snapshots published before Action Engine V1 carry no `actions` key at all
  // and come back with `actions: []` instead of `undefined`.
  if (workflow !== undefined) schema.workflow = workflow;
  if (root.automations !== undefined)
    schema.automations = validateAutomationRules(
      root.automations,
      object.code,
      [...fieldKeys],
    );
  return schema;
}

function parseWorkflow(
  value: unknown,
  fieldKeys: Set<string>,
): PublishedWorkflow {
  const workflow = strictObject(value, [
    'initialStateKey',
    'states',
    'transitions',
  ]);
  assertString(workflow.initialStateKey);
  if (!Array.isArray(workflow.states) || workflow.states.length < 1) {
    invalidSnapshot();
  }
  if (!Array.isArray(workflow.transitions)) invalidSnapshot();
  const stateKeys = new Set<string>();
  const states: PublishedWorkflowState[] = [];
  for (const stateValue of workflow.states) {
    const state = strictObject(stateValue, [
      'key',
      'label',
      'sortOrder',
      'isTerminal',
    ]);
    assertString(state.key);
    assertString(state.label);
    assertInteger(state.sortOrder);
    assertBoolean(state.isTerminal);
    if (stateKeys.has(state.key)) invalidSnapshot();
    stateKeys.add(state.key);
    states.push({
      key: state.key,
      label: state.label,
      sortOrder: state.sortOrder,
      isTerminal: state.isTerminal,
    });
  }
  if (!stateKeys.has(String(workflow.initialStateKey))) invalidSnapshot();
  const edges = new Set<string>();
  const transitions: PublishedWorkflowTransition[] = [];
  for (const [index, transitionValue] of workflow.transitions.entries()) {
    // `actions` is optional here on purpose: a transition published before
    // Action Engine V1 has no such key, and every other key stays strict (§35).
    const transition = keyedObject(
      transitionValue,
      [
        'key',
        'label',
        'fromStateKey',
        'toStateKey',
        'allowedRoles',
        'requiredFieldKeys',
      ],
      ['actions'],
    );
    assertString(transition.key);
    assertString(transition.label);
    assertString(transition.fromStateKey);
    assertString(transition.toStateKey);
    if (!stateKeys.has(transition.fromStateKey)) invalidSnapshot();
    if (!stateKeys.has(transition.toStateKey)) invalidSnapshot();
    if (transition.fromStateKey === transition.toStateKey) invalidSnapshot();
    const edge = `${transition.fromStateKey}>${transition.toStateKey}`;
    if (edges.has(edge)) invalidSnapshot();
    edges.add(edge);
    const roles = parseStringArray(transition.allowedRoles);
    if (
      roles.length === 0 ||
      roles.some((role) => role !== 'TENANT_ADMIN' && role !== 'EMPLOYEE')
    ) {
      invalidSnapshot();
    }
    const requiredFieldKeys = parseStringArray(transition.requiredFieldKeys);
    if (requiredFieldKeys.some((fieldKey) => !fieldKeys.has(fieldKey))) {
      invalidSnapshot();
    }
    transitions.push({
      key: transition.key,
      label: transition.label,
      fromStateKey: transition.fromStateKey,
      toStateKey: transition.toStateKey,
      allowedRoles: roles as WorkflowRole[],
      requiredFieldKeys,
      actions: parseTransitionActions(transition.actions, index),
    });
  }
  return {
    initialStateKey: workflow.initialStateKey,
    states,
    transitions,
  };
}

/**
 * §10 / §35: Transition actions ride inside the frozen snapshot.
 *
 * Absent means the publication predates Action Engine V1 and yields `[]`;
 * present is parsed strictly, so a corrupted or hand-edited action still fails
 * the whole snapshot closed.
 */
function parseTransitionActions(
  value: unknown,
  transitionIndex: number,
): PublishedAction[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) invalidSnapshot();
  try {
    // The published Action shape is the validated draft shape (§46.7), so this
    // reuses the draft validator rather than keeping a second copy of it that
    // could drift. It is pure and idempotent on its own output: it only
    // normalizes case/whitespace and reconstructs the same objects.
    return validateTransitionActions(value, {
      fieldPath: `transitions.${transitionIndex}.actions`,
    });
  } catch {
    invalidSnapshot();
  }
}

function parseDefaultView(value: unknown): Record<string, unknown> {
  return keyedObject(
    value,
    ['code', 'name', 'columnFieldKeys', 'sort'],
    ['searchFieldKeys'],
  );
}

function parseField(value: unknown): PublishedField {
  const field = strictObject(value, [
    'id',
    'fieldKey',
    'label',
    'type',
    'required',
    'defaultValue',
    'validation',
    'config',
    'sortOrder',
    'isSystem',
  ]);
  assertString(field.id);
  assertString(field.fieldKey);
  assertString(field.label);
  if (!PUBLISHED_FIELD_TYPES.includes(field.type as never)) invalidSnapshot();
  assertBoolean(field.required);
  if (!isJsonValue(field.defaultValue)) invalidSnapshot();
  plainObject(field.validation);
  plainObject(field.config);
  assertInteger(field.sortOrder);
  assertBoolean(field.isSystem);
  return field as unknown as PublishedField;
}

/**
 * Strict keyed-object check for a shape that gained a key after its first
 * published version: every present key must be allowed and every required key
 * must be present. `optional` carries those later keys — `workflow` on the
 * snapshot root and `actions` on a workflow transition — so legacy snapshots
 * keep parsing without loosening the check for anything else (§35).
 */
function keyedObject(
  value: unknown,
  required: readonly string[],
  optional: readonly string[],
): Record<string, unknown> {
  const object = plainObject(value);
  const allowed = new Set([...required, ...optional]);
  if (Object.keys(object).some((key) => !allowed.has(key))) invalidSnapshot();
  for (const key of required) {
    if (!(key in object)) invalidSnapshot();
  }
  return object;
}

function strictObject(
  value: unknown,
  keys: readonly string[],
): Record<string, unknown> {
  const object = plainObject(value);
  const actual = Object.keys(object).sort();
  const expected = [...keys].sort();
  if (
    actual.length !== expected.length ||
    actual.some((key, index) => key !== expected[index])
  ) {
    invalidSnapshot();
  }
  return object;
}

function plainObject(value: unknown): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    invalidSnapshot();
  }
  return value as Record<string, unknown>;
}

function parseStringArray(value: unknown): string[] {
  if (!Array.isArray(value) || value.some((item) => typeof item !== 'string')) {
    invalidSnapshot();
  }
  return value as string[];
}

function isJsonValue(value: unknown): value is JsonValue {
  if (
    value === null ||
    typeof value === 'string' ||
    typeof value === 'boolean'
  ) {
    return true;
  }
  if (typeof value === 'number') return Number.isFinite(value);
  if (Array.isArray(value)) return value.every(isJsonValue);
  if (value && typeof value === 'object') {
    return Object.values(value).every(isJsonValue);
  }
  return false;
}

function assertString(value: unknown): asserts value is string {
  if (typeof value !== 'string' || value.length === 0) invalidSnapshot();
}

function assertNullableString(value: unknown): asserts value is string | null {
  if (value !== null && typeof value !== 'string') invalidSnapshot();
}

function assertBoolean(value: unknown): asserts value is boolean {
  if (typeof value !== 'boolean') invalidSnapshot();
}

function assertInteger(value: unknown): asserts value is number {
  if (typeof value !== 'number' || !Number.isInteger(value)) invalidSnapshot();
}

function assertPositiveInteger(value: unknown): asserts value is number {
  assertInteger(value);
  if (value < 1) invalidSnapshot();
}

function assertDateTime(value: unknown): asserts value is string {
  assertString(value);
  if (!Number.isFinite(Date.parse(value))) invalidSnapshot();
}

function assertScope(value: unknown): asserts value is 'ALL' | 'OWN' | 'NONE' {
  if (value !== 'ALL' && value !== 'OWN' && value !== 'NONE') invalidSnapshot();
}

function invalidSnapshot(): never {
  throw new Error('Invalid published object snapshot');
}
