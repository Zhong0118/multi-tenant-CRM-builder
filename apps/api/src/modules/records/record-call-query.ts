import { Prisma } from '@crm/database';
import type { TenantContext } from '../../common/tenancy/tenant-context';
import { recordFieldAccess } from '../objects/effective-access';
import { recordOwnerFilter } from '../objects/record-read-scope';
import { recordOwnerSql } from '../objects/record-read-scope.sql';
import type { ResolvedObjectSchema } from '../objects/published-object.service';
import type { CallStatusFilter } from './record-call-status';

export interface RecordCallScope {
  mode: string;
  includePublic: boolean;
  fields: string[];
  peers?: { owners: string[]; fields: string[] };
}

/** Same field/line visibility as the telephone counters. No supplier credentials. */
export async function resolveRecordCallScope(
  tx: Prisma.TransactionClient,
  context: TenantContext,
  { schema, access }: ResolvedObjectSchema,
): Promise<RecordCallScope | undefined> {
  const [config] = await tx.$queryRaw<Array<{ mode: string; keys: string[] }>>`
    SELECT l.mode, f->'fieldKeys' AS keys FROM telephony_settings s
      CROSS JOIN LATERAL jsonb_array_elements(s.phone_fields) f
      CROSS JOIN telephony_line() l
    WHERE s.tenant_id=${context.tenantId}::uuid AND f->>'objectCode'=${schema.object.code}
    LIMIT 1`;
  if (!config?.keys?.length) return;
  const configured = schema.fields
    .filter(
      (field) =>
        config.keys.includes(field.fieldKey) &&
        ['PHONE', 'TEXT'].includes(field.type),
    )
    .map((field) => field.fieldKey);
  const visible = (ownerMemberId: string) => {
    const permissions = recordFieldAccess(access, { ownerMemberId });
    return configured.filter(
      (key) => (permissions[key] ?? 'HIDDEN') !== 'HIDDEN',
    );
  };
  const fields = visible(context.memberId);
  const owners =
    access.groupFieldAccess &&
    access.groupOwnerMemberIds?.filter((id) => id !== context.memberId);
  const peers = owners?.length
    ? { owners, fields: visible(owners[0]) }
    : undefined;
  if (!fields.length && !peers?.fields.length) return;
  return {
    mode: config.mode,
    includePublic: context.role === 'TENANT_ADMIN',
    fields,
    peers,
  };
}

function fieldKeysSql(keys: string[]) {
  return keys.length
    ? Prisma.sql`ARRAY[${Prisma.join(keys)}]::text[]`
    : Prisma.sql`ARRAY[]::text[]`;
}

/** Caller already scopes r by tenant, object, ownership and record visibility. */
function callSql(scope: RecordCallScope) {
  const own = fieldKeysSql(scope.fields);
  const keys = scope.peers
    ? Prisma.sql`CASE WHEN NOT r.in_public_pool AND r.owner_member_id IN (${Prisma.join(scope.peers.owners.map((id) => Prisma.sql`${id}::uuid`))})
        THEN ${fieldKeysSql(scope.peers.fields)} ELSE ${own} END`
    : own;
  // A missing, invalid or hidden field must not look like a never-dialed lead.
  const eligible = Prisma.sql`${scope.includePublic ? Prisma.empty : Prisma.sql`NOT r.in_public_pool AND`}
    EXISTS (SELECT 1 FROM unnest(${keys}) AS phone_key(k)
      WHERE jsonb_typeof(r.data->k)='string' AND r.data->>k ~ '^([+]86)?1[3-9][0-9]{9}$')`;
  // History stays on the record after a number edit, but it must not classify
  // the new number. Linked manual calls use the same field and normalized phone.
  const match = Prisma.sql`c.tenant_id=r.tenant_id
    AND c.object_id=r.object_id AND c.record_id=r.id AND c.mode=${scope.mode}
    AND c.field_key = ANY(${keys}) AND jsonb_typeof(r.data->c.field_key)='string'
    AND (r.data->>c.field_key) IN (c.callee_phone, '+86' || c.callee_phone)`;
  const calls = Prisma.sql`FROM telephony_calls c WHERE ${match}`;
  const latest = Prisma.sql`${calls} ORDER BY c.created_at DESC,c.id DESC LIMIT 1`;
  const status = Prisma.sql`CASE WHEN c.status IN ('CONNECTED','NOT_CONNECTED','FAILED') THEN c.status ELSE 'PENDING' END`;
  return { eligible, match, calls, latest, status };
}

/** Counts beside each phone use exactly the same calls as the list filter. */
export async function recordCallCounts(
  tx: Prisma.TransactionClient,
  context: TenantContext,
  resolved: ResolvedObjectSchema,
  recordIds: string[],
) {
  const { access, schema } = resolved;
  if (!access.canRead || access.readScope === 'NONE' || !recordIds.length)
    return [];
  const scope = await resolveRecordCallScope(tx, context, resolved);
  if (!scope) return [];
  const { eligible, match } = callSql(scope);
  const owners = recordOwnerFilter(access, context.memberId);
  return tx.$queryRaw<
    Array<{ recordId: string; fieldKey: string; count: number }>
  >`
    SELECT c.record_id AS "recordId", c.field_key AS "fieldKey", count(*)::int AS count
    FROM records r JOIN telephony_calls c ON ${match}
    WHERE r.tenant_id=${context.tenantId}::uuid AND r.object_id=${schema.object.id}::uuid
      AND r.id IN (${Prisma.join(recordIds.map((id) => Prisma.sql`${id}::uuid`))})
      AND r.deleted_at IS NULL AND r.moved_by_execution_id IS NULL
      AND ${recordOwnerSql(owners, Prisma.sql`r.owner_member_id`)} AND ${eligible}
    GROUP BY c.record_id, c.field_key`;
}

export function recordCallPredicate(
  scope: RecordCallScope | undefined,
  filter: CallStatusFilter,
) {
  if (!scope) return Prisma.sql`FALSE`;
  const { eligible, calls, latest, status } = callSql(scope);
  if (filter === 'NEVER_DIALED')
    return Prisma.sql`(${eligible} AND NOT EXISTS (SELECT 1 ${calls}))`;
  if (filter === 'NEVER_CONNECTED')
    return Prisma.sql`(${eligible} AND (SELECT bool_or(c.status='NOT_CONNECTED') AND NOT bool_or(c.status='CONNECTED') ${calls}))`;
  return Prisma.sql`(${eligible} AND (SELECT ${status} ${latest})=${filter})`;
}

export function recordCallProjection(scope: RecordCallScope | undefined) {
  if (!scope) return Prisma.empty;
  const { eligible, latest, status } = callSql(scope);
  return Prisma.sql`, CASE WHEN ${eligible} THEN coalesce(
    (SELECT jsonb_build_object('lastCallStatus',${status},'lastCallAt',c.created_at) ${latest}),
    '{"lastCallStatus":"NEVER_DIALED","lastCallAt":null}'::jsonb
  ) END AS "lastCall"`;
}
