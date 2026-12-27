// Opt in with CRM_BENCH_IMPORT_JOB=1 and a separate worker on the same test DB.
// The worker may be stopped after IMPORT_JOB_FIRST_COMMIT and restarted externally.
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import request from 'supertest';
import type {
  CriticalFixture,
  CriticalHarness,
} from '../helpers/critical-fixture';
import type { RecordImportResponse } from '../../src/modules/records/records.service';

const total = 10_000;
const batchSize = 100;

type Progress = {
  id: string;
  status: string;
  staged: number;
  created: number;
  skipped: number;
  failed: number;
};

export async function measureImportJob(
  h: CriticalHarness,
  f: CriticalFixture,
  measure: () => Promise<{ list: number; claim: number }>,
) {
  const server = h.app.getHttpServer();
  const path = `/api/v1/workspaces/${f.tenantA.code}/objects/leads/records`;
  const jobs = path + '/import-jobs';
  const jobId = randomUUID();
  const batchId = randomUUID();
  const jobPath = jobs + '/' + jobId;
  const get = (url: string) =>
    request(server).get(url).set('Cookie', f.admin.cookie).expect(200);
  const post = (url: string) =>
    request(server)
      .post(url)
      .set('Cookie', f.admin.cookie)
      .set('Origin', 'http://localhost:3000');

  const parts = Array.from({ length: total / batchSize }, (_, part) =>
    Array.from({ length: batchSize }, (_, i) => {
      const rowNumber = part * batchSize + i + 2;
      return { rowNumber, values: { name: '后台样本-' + rowNumber } };
    }),
  );
  const start = performance.now();
  for (const rows of parts) {
    const response = await post(path + '/import')
      .send({ batchId, rows, dryRun: true })
      .expect(201);
    const { items } = response.body as RecordImportResponse;
    expect(items).toHaveLength(batchSize);
    expect(
      items.every(
        (item, i) =>
          item.status === 'READY' && item.rowNumber === rows[i].rowNumber,
      ),
    ).toBe(true);
  }

  const staging = performance.now();
  await post(jobs)
    .send({
      jobId,
      batchId,
      publicationNumber: 1,
      total,
      mapping: ['name'],
      matchFields: [],
    })
    .expect(200);
  for (const [part, rows] of parts.entries()) {
    const response = await post(jobPath + '/parts')
      .send({ part, rows })
      .expect(200);
    expect(response.body).toMatchObject({
      id: jobId,
      status: 'STAGING',
      staged: (part + 1) * batchSize,
    });
  }
  const submit = performance.now();
  await post(jobPath + '/control')
    .send({ action: 'submit' })
    .expect(200);
  const accepted = performance.now();
  // Jest can buffer console.log until the suite finishes. Stream the restart cues.
  process.stdout.write('IMPORT_JOB_SUBMITTED\n');
  const samples = [];
  let last = 0;
  let lastCommit = accepted;
  let firstCommitMs = 0;
  let maxGapMs = 0;
  for (;;) {
    await delay(250);
    const response = await get(jobs);
    const job = (response.body as Progress[]).find(
      (entry) => entry.id === jobId,
    );
    if (!job)
      throw new Error('Submitted import missing from the operator job list');
    const now = performance.now();
    expect(job).toMatchObject({ staged: total, failed: 0, skipped: 0 });
    expect(['QUEUED', 'RUNNING', 'COMPLETED']).toContain(job.status);
    expect(job.created).toBeGreaterThanOrEqual(last);
    expect(job.created).toBeLessThanOrEqual(total);
    if (job.created > last) {
      const gapMs = now - lastCommit;
      if (!last) firstCommitMs = now - submit;
      else maxGapMs = Math.max(maxGapMs, gapMs);
      if (!last || Math.floor(job.created / 1000) > Math.floor(last / 1000)) {
        process.stdout.write(
          (last ? 'IMPORT_JOB_PROGRESS ' : 'IMPORT_JOB_FIRST_COMMIT ') +
            JSON.stringify({
              created: job.created,
              pending: total - job.created,
              elapsedMs: now - submit,
              gapMs,
            }) +
            '\n',
        );
      }
      // One B probe at 1%, 3%, …, 99% progress. Do not count downtime as load.
      if (
        job.created < total &&
        Math.floor((job.created + 100) / 200) > Math.floor((last + 100) / 200)
      ) {
        samples.push(await measure());
      }
      last = job.created;
      lastCommit = now;
    }
    if (job.status === 'COMPLETED') break;
    if (now - submit > 480_000 || now - lastCommit > 120_000)
      throw new Error(
        `Import stalled after ${last} rows. Check the separate test worker.`,
      );
  }
  const importMs = performance.now() - submit;
  expect(last).toBe(total);
  expect(samples.length).toBeGreaterThan(0);
  const report = await get(jobPath + '/results');
  const results = report.body as { rowNumber: number; status: string }[];
  expect(results).toHaveLength(total);
  expect(new Set(results.map((row) => row.rowNumber)).size).toBe(total);
  expect(
    results.every(
      (row) =>
        row.status === 'CREATED' &&
        Number.isInteger(row.rowNumber) &&
        row.rowNumber >= 2 &&
        row.rowNumber <= total + 1,
    ),
  ).toBe(true);

  const [check] = await h.adminDatabase.$queryRaw<
    { records: number; linked: number; sources: number; audited: number }[]
  >`
    WITH imported AS (
      SELECT id, tenant_id, title, data, created_by_member_id FROM records
      WHERE tenant_id = ${f.tenantA.id}::uuid AND object_id = ${f.object.id}::uuid AND title LIKE '后台样本-%'
    )
    SELECT (SELECT count(*)::int FROM imported) AS records, count(*)::int AS linked,
      count(DISTINCT l.row_number)::int AS sources,
      count(DISTINCT a.resource_id) FILTER (WHERE a.actor_type = 'USER' AND a.actor_id = ${f.admin.userId}::uuid)::int AS audited
    FROM imported r
    JOIN record_import_rows l ON l.tenant_id = r.tenant_id AND l.record_id = r.id
    JOIN audit_logs a ON a.tenant_id = r.tenant_id AND a.resource_id = r.id
      AND a.resource_type = 'record' AND a.action = 'record.created'
    WHERE l.object_id = ${f.object.id}::uuid AND l.member_id = ${f.admin.memberId}::uuid AND l.batch_id = ${batchId}::uuid
      AND r.created_by_member_id = l.member_id AND l.row_number BETWEEN 2 AND ${total + 1}::int
      AND r.title = '后台样本-' || l.row_number AND r.data->>'name' = r.title`;
  expect(check).toEqual({
    records: total,
    linked: total,
    sources: total,
    audited: total,
  });
  return {
    samples,
    ...check,
    previewMs: staging - start,
    stagingMs: submit - staging,
    submitMs: accepted - submit,
    firstCommitMs,
    maxGapMs,
    importMs,
  };
}
