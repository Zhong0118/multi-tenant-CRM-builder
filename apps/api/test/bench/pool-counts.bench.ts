// Opt in via Jest's E2E configuration and --testRegex pool-counts.bench.ts.
import request from 'supertest';
import {
  closeCriticalHarness,
  createCriticalHarness,
  provisionCriticalFixture,
} from '../helpers/critical-fixture';
import { assertIsolatedTestDatabase } from '../helpers/isolated-database';

jest.setTimeout(120_000);

it('measures a filtered employee page and all six pool counts', async () => {
  assertIsolatedTestDatabase(
    process.env.TEST_DATABASE_URL,
    process.env.TEST_DATABASE_ADMIN_URL,
  );
  const h = await createCriticalHarness();
  try {
    const f = await provisionCriticalFixture(h);
    const db = h.adminDatabase;
    await db.objectDefinition.update({
      where: { id: f.object.id },
      data: { poolEnabled: true, poolLifecycleEnabled: true },
    });
    // Each public stage has 2,000 rows. Half of each private stage belongs to another employee.
    await db.$executeRaw`
      INSERT INTO records(tenant_id,object_id,record_no,title,data,created_by_member_id,updated_at,
        pool_stage,in_public_pool,owner_member_id,ownership_expires_at)
      SELECT ${f.tenantA.id}::uuid, ${f.object.id}::uuid, i+100,
        '计数样本'||i, jsonb_build_object('name','计数样本'||i), ${f.admin.memberId}::uuid,
        now()-i*interval '1 second',
        (ARRAY['LEAD_POOL','CUSTOMER_POOL','PENDING_CONTACT','FOLLOWING','PROTECTED',NULL])[i%6+1],
        i%6<2,
        CASE WHEN i%6<2 THEN NULL WHEN i%12<6 THEN ${f.employee.memberId}::uuid ELSE ${f.otherEmployee.memberId}::uuid END,
        CASE WHEN i%6 IN (2,3) THEN now()+interval '1 day' END
      FROM generate_series(1,12000) i`;
    await db.$executeRaw`ANALYZE records`;
    const timings: number[] = [];
    for (let i = 0; i < 35; i++) {
      const start = performance.now();
      const result = await request(h.app.getHttpServer())
        .get(
          `/api/v1/workspaces/${f.tenantA.code}/objects/${f.object.code}/records`,
        )
        .query({
          scope: 'mine',
          poolStage: 'FOLLOWING',
          search: '计数样本',
          limit: 50,
        })
        .set('Cookie', f.employee.cookie)
        .expect(200);
      if (i >= 5) timings.push(performance.now() - start);
      expect(result.body).toMatchObject({
        total: 1000,
        poolCounts: {
          LEAD_POOL: 2000,
          CUSTOMER_POOL: 2000,
          PENDING_CONTACT: 1000,
          FOLLOWING: 1000,
          PROTECTED: 1000,
          LEGACY: 1000,
        },
      });
    }
    timings.sort((a, b) => a - b);
    console.log('pool list (ms)', {
      samples: timings.length,
      p50: timings[14],
      p95: timings[28],
    });
  } finally {
    await closeCriticalHarness(h);
  }
});
