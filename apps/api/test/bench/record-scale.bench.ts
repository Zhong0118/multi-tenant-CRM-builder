// Opt in on a disposable, migrated database. All timed requests use the real HTTP API.
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { measureImportJob } from './record-import-job';
import {
  createCriticalHarness,
  type CriticalHarness,
  type CriticalFixture,
  closeCriticalHarness,
  provisionCriticalFixture,
} from '../helpers/critical-fixture';
jest.setTimeout(600_000);
const foregroundImport = process.env.CRM_BENCH_IMPORT_FOREGROUND === '1';
const syncImport = process.env.CRM_BENCH_IMPORT === '1';
const backgroundImport = process.env.CRM_BENCH_IMPORT_JOB === '1';
const size = process.env.CRM_BENCH_MILLION === '1' ? 1_000_000 : 100_000;

it('measures two tenants, public stages and an owner-scoped JSON filter', async () => {
  const h = await createCriticalHarness();
  const db = h.adminDatabase;
  try {
    const f = await provisionCriticalFixture(h);
    const other = await db.objectDefinition.findFirstOrThrow({
      where: { tenantId: f.tenantB.id, code: 'leads' },
    });
    for (const [tenantId, objectId, owner, peer, n] of [
      [
        f.tenantA.id,
        f.object.id,
        f.employee.memberId,
        f.otherEmployee.memberId,
        size,
      ],
      [
        f.tenantB.id,
        other.id,
        f.tenantBAdmin.memberId,
        f.tenantBAdmin.memberId,
        size / 10,
      ],
    ] as const) {
      await db.objectDefinition.update({
        where: { id: objectId },
        data: { poolEnabled: true, poolLifecycleEnabled: true },
      });
      for (let offset = 0; offset < n; offset += 10000) {
        await db.$executeRaw`
          INSERT INTO records(tenant_id,object_id,record_no,title,data,pool_stage,
                               in_public_pool,owner_member_id,updated_at)
          SELECT ${tenantId}::uuid,${objectId}::uuid,i+1000000,'样本-'||i,
            jsonb_build_object('name','样本-'||i,'reviewCode','R'||(i%100),'secret',repeat('x',64)),
            CASE WHEN i%10=0 THEN 'LEAD_POOL' ELSE 'PROTECTED' END,
            i%10=0, CASE WHEN i%10=0 THEN NULL WHEN i%10=1 THEN ${owner}::uuid ELSE ${peer}::uuid END,
            '2026-01-01'::timestamptz-i*interval '1 second'
          FROM generate_series(${offset + 1}::int,${offset + 10000}::int) i`;
      }
    }
    await db.$executeRaw`VACUUM (ANALYZE) records`;
    const get = async (kind: string) => {
      const peer = kind === 'tenant-b';
      const filtered = kind === 'json';
      const tenant = peer ? f.tenantB : f.tenantA;
      const actor = peer ? f.tenantBAdmin : f.employee;
      const query = filtered
        ? {
            scope: 'mine',
            poolStage: 'PROTECTED',
            filters: JSON.stringify({
              version: 1,
              match: 'all',
              conditions: [
                { fieldKey: 'reviewCode', operator: 'eq', value: 'R1' },
              ],
            }),
          }
        : { scope: 'pool', poolStage: 'LEAD_POOL' };
      const start = performance.now();
      const response = await request(h.app.getHttpServer())
        .get(`/api/v1/workspaces/${tenant.code}/objects/leads/records`)
        .query({ ...query, limit: 20 })
        .set('Cookie', actor.cookie)
        .expect(200);
      const ms = performance.now() - start;
      const body = response.body as {
        total: number;
        poolCounts: { LEAD_POOL: number; PROTECTED: number };
        items: { recordNo: string; values: Record<string, string> }[];
      };
      expect(body.total).toBe(size / (peer || filtered ? 100 : 10));
      expect(body.poolCounts.LEAD_POOL).toBe(filtered ? 0 : body.total);
      expect(body.poolCounts.PROTECTED).toBe(
        peer ? (size * 9) / 100 : filtered ? size / 100 : size / 10,
      );
      expect(body.items.map((i) => i.recordNo)).toEqual(
        Array.from({ length: 20 }, (_, i) =>
          String(1000000 + (filtered ? 1 + i * 100 : (i + 1) * 10)),
        ),
      );
      if (!peer)
        expect(body.items.every((i) => !('secret' in i.values))).toBe(true);
      return ms;
    };
    for (const scenario of ['public', 'json', 'tenant-b']) {
      const times: number[] = [];
      for (let i = 0; i < 23; i++) {
        const ms = await get(scenario);
        if (i >= 3) times.push(ms);
      }
      times.sort((a, b) => a - b);
      console.log(
        'SCALE_BENCH ' +
          JSON.stringify({
            size,
            scenario,
            n: times.length,
            p50: times[9],
            p95: times[18],
            max: times[19],
          }),
      );
    }
    if (syncImport || backgroundImport || foregroundImport)
      await measureImportContention(h, f);
  } finally {
    await closeCriticalHarness(h);
  }
});

async function measureImportContention(h: CriticalHarness, f: CriticalFixture) {
  const server = h.app.getHttpServer();
  const path = (company: string) =>
    `/api/v1/workspaces/${company}/objects/leads/records`;
  const original = size / 100;
  let claimed = 0;
  const measure = async () => {
    const start = performance.now();
    const result = await request(server)
      .get(path(f.tenantB.code))
      .set('Cookie', f.tenantBAdmin.cookie)
      .query({ scope: 'pool', poolStage: 'LEAD_POOL', limit: 20 })
      .expect(200);
    const list = performance.now() - start;
    const { items, total } = result.body as {
      items: { id: string; version: number }[];
      total: number;
    };
    expect(total).toBe(original - claimed);
    const t = performance.now();
    await request(server)
      .post(path(f.tenantB.code) + '/' + items[0].id + '/ownership')
      .set('Cookie', f.tenantBAdmin.cookie)
      .set('Origin', 'http://localhost:3000')
      .send({ action: 'CLAIM', version: items[0].version })
      .expect(201);
    claimed++;
    return { list, claim: performance.now() - t };
  };
  for (let i = 0; i < 5; i++) await measure();
  const modes = syncImport ? ['idle', 'plain', 'pool', 'assigned'] : ['idle'];
  if (foregroundImport) modes.push('foreground-10k');
  for (const mode of modes) {
    const batchId = randomUUID();
    const importRows = async () => {
      if (mode === 'idle') return 0;
      const start = performance.now();
      const batches = mode === 'foreground-10k' ? 100 : 6;
      for (let batch = 0; batch < batches; batch++) {
        const response = await request(server)
          .post(path(f.tenantA.code) + '/import')
          .set('Cookie', f.admin.cookie)
          .set('Origin', 'http://localhost:3000')
          .send({
            batchId,
            ...(mode === 'pool' && { importToPool: true }),
            ...(mode === 'assigned' && { ownerMemberId: f.employee.memberId }),
            rows: Array.from({ length: 100 }, (_, i) => ({
              rowNumber: batch * 100 + i + 2,
              values: {
                name:
                  mode === 'foreground-10k'
                    ? '前台样本-' + (batch * 100 + i + 2)
                    : mode + '-' + batch + '-' + i,
              },
            })),
          })
          .expect(201);
        expect(response.body).toMatchObject({
          created: 100,
          skipped: 0,
          failed: 0,
        });
      }
      return performance.now() - start;
    };
    const samples: { list: number; claim: number }[] = [];
    let importMs = 0;
    const run = importRows().then((ms) => {
      importMs = ms;
    });
    const start = performance.now();
    let during = 0;
    const probe = async () => {
      for (let i = 0; i < 50; i++) {
        samples.push(await measure());
        if (mode !== 'idle' && !importMs) during++;
      }
    };
    const results = await Promise.allSettled([probe(), run]);
    for (const result of results)
      if (result.status === 'rejected') throw result.reason;
    const end = performance.now();
    console.log(
      'NEIGHBOR_BENCH ' +
        JSON.stringify({
          mode,
          importMs,
          during,
          elapsed: end - start,
          ...latencies(samples),
        }),
    );
  }
  if (backgroundImport) {
    const { samples, ...job } = await measureImportJob(h, f, measure);
    console.log(
      'IMPORT_JOB_BENCH ' +
        JSON.stringify({ ...job, n: samples.length, ...latencies(samples) }),
    );
  }
  expect(
    await h.adminDatabase.auditLog.count({
      where: { tenantId: f.tenantB.id, action: 'record.ownership_claim' },
    }),
  ).toBe(claimed);
}

function latencies(samples: { list: number; claim: number }[]) {
  const stats = (field: 'list' | 'claim') => {
    const times = samples.map((s) => s[field]).sort((a, b) => a - b);
    const p = (fraction: number) =>
      times[Math.ceil(fraction * times.length) - 1];
    return { p50: p(0.5), p95: p(0.95), max: p(1) };
  };
  return { list: stats('list'), claim: stats('claim') };
}
