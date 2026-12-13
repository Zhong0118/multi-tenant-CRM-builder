// Opt in via Jest's E2E configuration and --testRegex records.bench.ts.
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import type { RecordImportResponse } from '../../src/modules/records/records.service';
import {
  closeCriticalHarness,
  createCriticalHarness,
  provisionCriticalFixture,
  type CriticalFixture,
  type CriticalHarness,
} from '../helpers/critical-fixture';
import { assertIsolatedTestDatabase } from '../helpers/isolated-database';

const includeWorksheet = process.env.CRM_BENCH_WORKSHEET === '1';
jest.setTimeout(includeWorksheet ? 240_000 : 120_000);

async function seed(h: CriticalHarness, f: CriticalFixture) {
  const db = h.adminDatabase;
  const tenantId = f.tenantA.id;
  const objectId = f.object.id;
  const memberId = f.employee.memberId;
  const group = await db.memberGroup.create({
    data: { tenantId, name: '销售一组' },
  });
  await db.tenantMember.updateMany({
    where: { tenantId, id: { in: [memberId, f.otherEmployee.memberId] } },
    data: { groupId: group.id },
  });
  await db.memberGroup.update({
    where: { id: group.id },
    data: { leaderMemberId: memberId },
  });
  await db.objectPermission.create({
    data: {
      tenantId,
      objectId,
      subjectType: 'MEMBER',
      subjectMemberId: memberId,
      canRead: true,
      canCreate: true,
      canUpdate: true,
      canDelete: false,
      readScope: 'GROUP',
      updateScope: 'OWN',
    },
  });
  // Reserve high record numbers so subsequent imports can use the fixture counter.
  await db.$executeRaw`
    INSERT INTO records(tenant_id,object_id,record_no,title,data,status_key,
                        created_by_member_id,updated_at,owner_member_id)
    SELECT ${tenantId}::uuid, ${objectId}::uuid, i+100000, title,
      jsonb_build_object('name',title,'reviewCode','R'||(i%5),'secret','hidden'),
      'new', ${f.admin.memberId}::uuid, now()-i*interval '1 second',
      (ARRAY[${memberId}::uuid,${f.otherEmployee.memberId}::uuid,${f.admin.memberId}::uuid])[i%3+1]
    FROM (SELECT i, '样本-'||lpad(i::text,5,'0') AS title FROM generate_series(1,30000) i) s`;
  await db.$executeRaw`ANALYZE records`;
}

const title = (i: number) => '样本-' + String(i).padStart(5, '0');

async function measureList(
  h: CriticalHarness,
  f: CriticalFixture,
  path: string,
) {
  const filters = JSON.stringify({
    version: 1,
    match: 'all',
    conditions: [
      { fieldKey: 'name', operator: 'contains', value: '样本-0' },
      {
        match: 'any',
        conditions: ['R0', 'R1'].map((value) => ({
          fieldKey: 'reviewCode',
          operator: 'eq',
          value,
        })),
      },
    ],
  });
  const expected = Array.from({ length: 9999 }, (_, i) => i + 1)
    .filter((i) => i % 3 !== 2 && i % 5 < 2)
    .map(title);
  const get = (scope: string) =>
    request(h.app.getHttpServer())
      .get(path)
      .set('Cookie', f.employee.cookie)
      .query({ scope, filters, sort: 'name', direction: 'asc', limit: 50 });
  await get('all').expect(403);
  const read = async (page: number) => {
    const start = performance.now();
    const result = await get('group').query({ page }).expect(200);
    const ms = performance.now() - start;
    const body = result.body as {
      total: number;
      items: { values: { name: string } }[];
    };
    expect(body.total).toBe(expected.length);
    expect(body.items.map((item) => item.values.name)).toEqual(
      expected.slice((page - 1) * 50, page * 50),
    );
    expect(body.items.some((item) => 'secret' in item.values)).toBe(false);
    return ms;
  };
  for (let i = 1; i <= 5; i++) await read(i);
  for (const concurrency of [1, 5]) {
    const samples: number[] = [];
    const start = performance.now();
    for (let i = 0; i < 50; i += concurrency) {
      samples.push(
        ...(await Promise.all(
          Array.from({ length: concurrency }, (_, j) => read(i + j + 1)),
        )),
      );
    }
    const duration = performance.now() - start;
    samples.sort((a, b) => a - b);
    console.log('filtered group list (ms)', {
      concurrency,
      total: expected.length,
      samples: samples.length,
      p50: samples[24],
      p95: samples[47],
      duration,
    });
  }
}

async function measureImport(
  h: CriticalHarness,
  f: CriticalFixture,
  path: string,
) {
  const batchId = randomUUID();
  // Peer duplicate, outside-group name, then a repeated value within this file.
  const names = [title(1), title(2), '新线索', '新线索'];
  const rows = Array.from({ length: 500 }, (_, i) => ({
    rowNumber: i + 2,
    values: { name: names[i] ?? '新线索-' + i },
  }));
  const submit = async (data: typeof rows, dryRun: boolean, id = batchId) => {
    const result = await request(h.app.getHttpServer())
      .post(path + '/import')
      .set('Cookie', f.employee.cookie)
      .set('Origin', 'http://localhost:3000')
      .send({ batchId: id, matchFields: ['name'], rows: data, dryRun });
    expect(result.status).toBe(201);
    return result.body as RecordImportResponse;
  };
  const post = async (label: string, dryRun: boolean) => {
    const start = performance.now();
    try {
      return await submit(rows, dryRun);
    } finally {
      console.log(label + ' (ms)', performance.now() - start);
    }
  };
  const scope = { tenantId: f.tenantA.id, objectId: f.object.id };
  const db = h.adminDatabase;
  const before = await db.record.count({ where: scope });
  const preview = await post('preview', true);
  expect(preview.items.slice(0, 4).map((row) => row.status)).toEqual([
    'SKIPPED',
    'READY',
    'READY',
    'SKIPPED',
  ]);
  expect(preview.items.filter((row) => row.status === 'READY')).toHaveLength(
    498,
  );
  expect(await db.record.count({ where: scope })).toBe(before);
  const first = await post('create', false);
  expect(first).toMatchObject({ created: 498, failed: 0, skipped: 2 });
  expect(first.items.slice(0, 4).map((row) => row.status)).toEqual([
    'SKIPPED',
    'CREATED',
    'CREATED',
    'SKIPPED',
  ]);
  expect(await post('replay', false)).toMatchObject({
    created: 0,
    failed: 0,
    skipped: 500,
  });
  expect(await db.record.count({ where: scope })).toBe(before + 498);
  expect(
    await db.auditLog.count({
      where: { tenantId: f.tenantA.id, action: 'record.created' },
    }),
  ).toBe(498);

  if (!includeWorksheet) return;
  // A maximum-size worksheet, split like Web's short-row requests (100 per
  // call). The first row of each later chunk repeats a prior chunk's value.
  const file = randomUUID();
  const chunks = Array.from({ length: 100 }, (_, chunk) =>
    Array.from({ length: 100 }, (_, i) => {
      const index = 100 * chunk + i;
      return {
        rowNumber: index + 2,
        values: { name: '工作表-' + (i === 0 ? 0 : index) },
      };
    }),
  );
  for (const phase of ['preview', 'create', 'replay']) {
    const start = performance.now();
    const ready = new Set<string>();
    let created = 0,
      skipped = 0;
    for (const data of chunks) {
      const response = await submit(data, phase === 'preview', file);
      expect(response.failed).toBe(0);
      expect(response.items).toHaveLength(data.length);
      if (phase === 'preview') {
        for (const item of response.items) {
          if (item.status !== 'READY' || !item.matchKey)
            throw new Error('Unexpected preview result');
          ready.add(item.matchKey);
        }
      }
      created += response.created;
      skipped += response.skipped ?? 0;
    }
    console.log('worksheet ' + phase + ' (ms)', performance.now() - start);
    if (phase === 'preview') expect(ready.size).toBe(9901);
    expect(created).toBe(phase === 'create' ? 9901 : 0);
    expect(skipped).toBe(
      phase === 'preview' ? 0 : phase === 'create' ? 99 : 10000,
    );
    const added = phase === 'preview' ? 498 : 10399;
    expect(await db.record.count({ where: scope })).toBe(before + added);
    expect(
      await db.auditLog.count({
        where: { tenantId: f.tenantA.id, action: 'record.created' },
      }),
    ).toBe(added);
  }
}

it('measures scoped filters, concurrent reads and a full import with matching and replay', async () => {
  assertIsolatedTestDatabase(
    process.env.TEST_DATABASE_URL,
    process.env.TEST_DATABASE_ADMIN_URL,
  );
  const h = await createCriticalHarness();
  try {
    const f = await provisionCriticalFixture(h);
    await seed(h, f);
    const path = `/api/v1/workspaces/${f.tenantA.code}/objects/${f.object.code}/records`;
    await measureList(h, f, path);
    await measureImport(h, f, path);
  } finally {
    await closeCriticalHarness(h);
  }
});
