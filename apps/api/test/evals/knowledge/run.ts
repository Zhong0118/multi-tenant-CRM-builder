import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  FileQueryDto,
  type FileItemDto,
} from '../../../src/modules/files/files.dto';
import { FilesService } from '../../../src/modules/files/files.service';
import { parseFiles } from '../../helpers/parse-files';
import { rerankWindow } from '../../../src/modules/ai/governance/rerank';
import { searchIdentifier } from '../../../src/modules/files/knowledge-search';
import { claimBatch, saveBatch } from '../../../src/modules/files/vector-index';
import { searchVectors } from '../../../src/modules/files/vector-search';
import {
  closeCriticalHarness,
  createCriticalHarness,
  provisionCriticalFixture,
} from '../../helpers/critical-fixture';

const samples = JSON.parse(
  readFileSync(join(__dirname, 'samples.json'), 'utf8'),
) as {
  documents: Record<string, string>;
  queries: [string, string, string | null][];
};
// Deterministic smoke inputs, independent of the relevance labels.
function syntheticVector(text: string) {
  const v = Array<number>(1024).fill(0);
  for (const ch of text) v[ch.codePointAt(0)! % v.length]++;
  return v;
}
const texts = [
  ...Object.values(samples.documents),
  ...samples.queries.map((q) => q[1]),
];
const vectors: Record<string, number[]> = process.argv[2]
  ? (JSON.parse(readFileSync(process.argv[2], 'utf8')) as Record<
      string,
      number[]
    >)
  : Object.fromEntries(texts.map((t) => [t, syntheticVector(t)]));
const scores: Record<string, Record<string, number>> | undefined = process
  .argv[3]
  ? (JSON.parse(readFileSync(process.argv[3], 'utf8')) as Record<
      string,
      Record<string, number>
    >)
  : undefined;
console.log(
  'vectors',
  process.argv[2] ? 'precomputed' : 'synthetic',
  'rerank',
  scores ? 'precomputed' : 'synthetic',
);
function score(q: string, title: string) {
  if (scores) {
    const value = scores[q]?.[title];
    if (!Number.isFinite(value))
      throw new Error('Missing rerank score for ' + q + ' / ' + title);
    return value;
  }
  const text = samples.documents[title];
  return Array.from(q).filter(
    (_, i) => i + 1 < q.length && text.includes(q.slice(i, i + 2)),
  ).length;
}
const key = 'd'.repeat(64);
const modes = ['keyword', 'semantic', 'hybrid', 'hybrid+rerank'] as const;
type Measurement = Awaited<ReturnType<typeof measure>>;

async function measure(search: () => Promise<{ items: FileItemDto[] }>) {
  const start = performance.now();
  const { items } = await search();
  return {
    ms: +(performance.now() - start).toFixed(2),
    titles: items.map((i) => i.title),
  };
}

// Time restricted-role retrieval including its transaction, excluding model
// inference, billing and HTTP. Never use a shared or production DB.
async function run() {
  for (const input of texts) {
    if (
      vectors[input]?.length !== 1024 ||
      !vectors[input].every(Number.isFinite)
    )
      throw new Error('Regenerate vectors from the current samples');
  }
  const h = await createCriticalHarness();
  try {
    delete process.env.ATTACHMENTS_STORAGE_DIR;
    process.env.FILE_TEXT_ENABLED = 'true';
    const f = await provisionCriticalFixture(h);
    const tenant = { tenantId: f.tenantA.id, tenantCode: f.tenantA.code };
    const session = await h.adminDatabase.session.findFirstOrThrow({
      where: { userId: f.admin.userId },
    });
    const admin = {
      sessionCreatedAt: session.createdAt,
      ...f.admin,
      ...tenant,
      role: 'TENANT_ADMIN' as const,
    };
    const reader = { ...f.employee, ...tenant, role: 'EMPLOYEE' as const };
    const files = h.app.get(FilesService);
    try {
      for (const [title, text] of Object.entries(samples.documents)) {
        const meta = { requestId: randomUUID() };
        const { id, versionId } = await files.upload(
          admin,
          { originalname: title + '.md', buffer: Buffer.from(text) },
          meta,
          { create: { scope: 'COMPANY', status: 'PUBLISHED', title } },
        );
        await parseFiles(h);
        await files.manageKnowledge(
          admin,
          id,
          versionId,
          { category: '政策' },
          meta,
        );
        await files.withManagedEntry(
          admin,
          id,
          versionId,
          async (tx, entryId) => {
            const lease = {
              tenantId: tenant.tenantId,
              entryId,
              sourceId: versionId,
              key,
              lease: randomUUID(),
            };
            const rows = await claimBatch(tx, lease);
            if (
              !Array.isArray(rows) ||
              rows.length !== 1 ||
              rows[0].text !== text
            )
              throw new Error('Fixture must match a single indexed passage');
            await saveBatch(tx, lease, [rows[0].start], [vectors[text]]);
          },
        );
      }
      const summary: (Record<(typeof modes)[number], Measurement> & {
        target: string | null;
      })[] = [];
      for (const [label, q, target] of samples.queries) {
        const query = Object.assign(new FileQueryDto(), {
          q,
          library: 'COMPANY' as const,
          limit: rerankWindow,
        });
        const keyword = await measure(() => files.list(reader, query));
        const semantic = await measure(() =>
          files.run(reader, (tx) =>
            searchVectors(tx, reader, query, key, vectors[q]),
          ),
        );
        const retrieve = () =>
          searchIdentifier(q)
            ? files.list(reader, query)
            : files.run(reader, (tx) =>
                searchVectors(tx, reader, query, key, vectors[q], 'hybrid'),
              );
        const hybrid = await measure(retrieve);
        const ranked = await measure(async () => {
          const { items } = await retrieve();
          if (searchIdentifier(q) || items.length < 2) return { items };
          return {
            items: items
              .map((item) => ({ item, score: score(q, item.title) }))
              .sort((a, b) => b.score - a.score)
              .map((r) => r.item),
          };
        });
        const row = {
          label,
          q,
          target,
          keyword,
          semantic,
          hybrid,
          'hybrid+rerank': ranked,
        };
        summary.push(row);
        console.log('sample', JSON.stringify(row));
      }
      console.table(
        modes.map((mode) => {
          const times = summary
            .map((row) => row[mode].ms)
            .sort((a, b) => a - b);
          const hits = summary.flatMap((row) =>
            row.target === null ? [] : [row[mode].titles.indexOf(row.target)],
          );
          const negatives = summary.filter((row) => row.target === null);
          return {
            mode,
            top1: hits.filter((rank) => rank === 0).length,
            top3: hits.filter((rank) => rank >= 0 && rank < 3).length,
            positives: hits.length,
            mrr: +(
              hits.reduce((sum, i) => sum + (i < 0 ? 0 : 1 / (i + 1)), 0) /
              hits.length
            ).toFixed(4),
            emptyRate: +(
              negatives.filter((row) => !row[mode].titles.length).length /
              negatives.length
            ).toFixed(4),
            empty: negatives.filter((row) => !row[mode].titles.length).length,
            negatives: negatives.length,
            p50ms: times[Math.ceil(times.length * 0.5) - 1],
            p95ms: times[Math.ceil(times.length * 0.95) - 1],
          };
        }),
      );
    } finally {
      const db = h.adminDatabase;
      await db.$executeRaw`UPDATE workspace_files SET current_version_id=NULL WHERE tenant_id=${tenant.tenantId}::uuid`;
      await db.$executeRaw`DELETE FROM workspace_file_versions WHERE tenant_id=${tenant.tenantId}::uuid`;
      await db.$executeRaw`DELETE FROM workspace_files WHERE tenant_id=${tenant.tenantId}::uuid`;
    }
  } finally {
    await closeCriticalHarness(h);
  }
}
void run();
