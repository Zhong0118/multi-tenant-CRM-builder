import { Prisma } from '@crm/database';
import type { TenantContext } from '../../common/tenancy/tenant-context';
import type { FileQueryDto } from './files.dto';
import { fileVisibility } from './file-visibility';
import { rankedPage } from './knowledge-search';

type Tx = Prisma.TransactionClient;

// Materialize the authorized sources, not the vectors. Category, publication,
// personal membership, record access and assignment all precede top-K.
async function candidates(
  tx: Tx,
  ctx: TenantContext,
  query: FileQueryDto,
  key: string,
) {
  const { visible } = await fileVisibility(tx, ctx, query, undefined, true);
  const category = query.category?.trim();
  return Prisma.sql`${visible}, eligible AS MATERIALIZED (
    SELECT d.* FROM scoped d JOIN file_vector_indexes i
      ON i.tenant_id=${ctx.tenantId}::uuid AND i.entry_id=d.entry_id AND i.source_id=d."versionId"
      AND i.model_key=${key} AND i.ready
    ${category ? Prisma.sql`WHERE d.knowledge->>'category'=${category}` : Prisma.empty}
  )`;
}

export async function canSearchVectors(
  tx: Tx,
  ctx: TenantContext,
  query: FileQueryDto,
  key: string,
) {
  const docs = await candidates(tx, ctx, query, key);
  const [result] = await tx.$queryRaw<
    { available: boolean }[]
  >(Prisma.sql`${docs}
    SELECT EXISTS (SELECT FROM eligible) AS available`);
  return result.available;
}

export async function searchVectors(
  tx: Tx,
  ctx: TenantContext,
  query: FileQueryDto,
  key: string,
  embedding: number[],
) {
  const docs = await candidates(tx, ctx, query, key);
  return rankedPage(
    tx,
    ctx.tenantId,
    query,
    Prisma.sql`${docs}, ranked AS (
    SELECT d.*, b.start_at, ARRAY[]::text[] AS words,
      row_number() OVER (ORDER BY b.distance,d."updatedAt" DESC,d.id DESC) AS rank
    FROM eligible d CROSS JOIN LATERAL (
      SELECT e.start_at, e.embedding <=> ${JSON.stringify(embedding)}::vector AS distance
      FROM file_vectors e
      WHERE e.tenant_id=${ctx.tenantId}::uuid AND e.entry_id=d.entry_id
        AND e.source_id=d."versionId" AND e.model_key=${key}
      ORDER BY distance, e.start_at LIMIT 1
    ) b
  )`,
  );
}
