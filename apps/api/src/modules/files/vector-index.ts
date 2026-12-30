import { Prisma } from '@crm/database';
import { ApiException } from '../../common/errors/api.exception';

type Tx = Prisma.TransactionClient;
export type VectorSource = {
  tenantId: string;
  entryId: string;
  sourceId: string;
};
export type VectorIndex = VectorSource & { key: string };
export type VectorLease = VectorIndex & { lease: string };

export const changed = () =>
  new ApiException('VALIDATION_FAILED', 409, {
    message: '资料、授权或模型已变更，请刷新后重新确认。',
  });

export async function vectorStorage(tx: Tx) {
  const [row] = await tx.$queryRaw<{ installed: boolean }[]>`SELECT
    to_regclass('public.file_vectors') IS NOT NULL
    AND to_regclass('public.file_vector_indexes') IS NOT NULL AND to_regclass('public.file_semantic_access') IS NOT NULL AS installed`;
  return row.installed;
}

export async function indexStatus(tx: Tx, s: VectorSource, key?: string) {
  const [row] = await tx.$queryRaw<
    { total: number; completed: number; hasVectors: boolean; busy: boolean }[]
  >`
    SELECT (SELECT count(*)::int FROM file_search_chunks
             WHERE tenant_id=${s.tenantId}::uuid AND source_id=${s.sourceId}::uuid) AS total,
           (SELECT count(*)::int FROM file_vectors
             WHERE tenant_id=${s.tenantId}::uuid AND entry_id=${s.entryId}::uuid AND model_key=${key ?? null}) AS completed,
           count(*)>0 AS "hasVectors",
           coalesce(bool_or(lease_until>now() AND model_key=${key ?? null}),false) AS busy
    FROM file_vector_indexes WHERE tenant_id=${s.tenantId}::uuid AND entry_id=${s.entryId}::uuid`;
  return row;
}

// Never hold application or row locks while the external model is running.
// The unique lease fences concurrent requests, abandoned calls and late replies.
export async function claimBatch(tx: Tx, s: VectorLease) {
  const claimed = await tx.$executeRaw`INSERT INTO file_vector_indexes AS i
    (tenant_id,entry_id,source_id,model_key,lease_id,lease_until)
    VALUES (${s.tenantId}::uuid,${s.entryId}::uuid,${s.sourceId}::uuid,${s.key},${s.lease}::uuid,now()+interval '2 minutes')
    ON CONFLICT (tenant_id,entry_id,source_id,model_key) DO UPDATE
      SET lease_id=excluded.lease_id,lease_until=excluded.lease_until
      WHERE NOT i.ready AND (i.lease_until IS NULL OR i.lease_until<=now())`;
  if (!claimed) {
    const [row] = await tx.$queryRaw<
      { ready: boolean }[]
    >`SELECT ready FROM file_vector_indexes
      WHERE tenant_id=${s.tenantId}::uuid AND entry_id=${s.entryId}::uuid AND source_id=${s.sourceId}::uuid AND model_key=${s.key}`;
    return row?.ready ? 'ready' : 'busy';
  }
  const rows = await tx.$queryRaw<{ start: number; text: string }[]>`
    SELECT c.start_at AS start,
      substring(coalesce(v.extracted_text,a.extracted_text) FROM c.start_at+1 FOR c.end_at-c.start_at) AS text
    FROM file_search_chunks c
    LEFT JOIN workspace_file_versions v ON v.tenant_id=c.tenant_id AND v.id=c.version_id AND v.file_id=c.file_id
    LEFT JOIN record_attachments a ON a.tenant_id=c.tenant_id AND a.id=c.attachment_id
    WHERE c.tenant_id=${s.tenantId}::uuid AND c.source_id=${s.sourceId}::uuid
      AND NOT EXISTS (SELECT FROM file_vectors e WHERE e.tenant_id=c.tenant_id AND e.source_id=c.source_id
        AND e.entry_id=${s.entryId}::uuid AND e.model_key=${s.key} AND e.start_at=c.start_at)
    ORDER BY c.start_at LIMIT 10`;
  if (!rows.length) throw changed();
  return rows;
}

function ownsLease(s: VectorLease) {
  return Prisma.sql`tenant_id=${s.tenantId}::uuid AND entry_id=${s.entryId}::uuid AND source_id=${s.sourceId}::uuid
    AND model_key=${s.key} AND lease_id=${s.lease}::uuid`;
}

export async function assertLease(tx: Tx, s: VectorLease) {
  const rows =
    await tx.$queryRaw(Prisma.sql`SELECT 1 FROM file_vector_indexes WHERE ${ownsLease(s)}
    AND lease_until>clock_timestamp() FOR UPDATE`);
  if (!Array.isArray(rows) || !rows.length) throw changed();
}

export async function saveBatch(
  tx: Tx,
  s: VectorLease,
  starts: number[],
  embeddings: number[][],
) {
  const batch = starts.map((start, i) => ({ start, value: embeddings[i] }));
  await tx.$executeRaw`INSERT INTO file_vectors (tenant_id,entry_id,source_id,model_key,start_at,embedding)
    SELECT ${s.tenantId}::uuid,${s.entryId}::uuid,${s.sourceId}::uuid,${s.key},r.start,r.value::text::vector
    FROM jsonb_to_recordset(${JSON.stringify(batch)}::jsonb) r(start int,value jsonb)`;
  const { completed, total } = await indexStatus(tx, s, s.key);
  const ready = total > 0 && completed === total;
  const updated = await tx.$executeRaw(Prisma.sql`UPDATE file_vector_indexes
    SET lease_id=NULL,lease_until=NULL,ready=${ready} WHERE ${ownsLease(s)}`);
  if (!updated) throw changed();
  if (ready) {
    await tx.$executeRaw`DELETE FROM file_vector_indexes WHERE tenant_id=${s.tenantId}::uuid
      AND entry_id=${s.entryId}::uuid AND model_key<>${s.key}`;
  }
  return ready;
}
