// Opt-in, isolated PostgreSQL only. See docs/backend-roadmap.md.
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { hashSessionToken } from '../../src/modules/auth/session.service';
import { DatabaseService } from '../../src/infrastructure/database/database.service';
import {
  createCriticalHarness,
  closeCriticalHarness,
  provisionCriticalFixture,
} from '../helpers/critical-fixture';

jest.setTimeout(150_000);
const tail = process.env.CRM_BENCH_CLAIM_TAIL === '1';
const clients = 8,
  warmup = 5,
  rounds = tail ? 200 : 40;

function summary(values: number[]) {
  const sorted = [...values].sort((a, b) => a - b);
  const p = (fraction: number) =>
    Number(sorted[Math.ceil(fraction * sorted.length) - 1].toFixed(2));
  return {
    n: values.length,
    p50: p(0.5),
    p95: p(0.95),
    p99: p(0.99),
    max: p(1),
  };
}

it('compares independent and contended HTTP claims with the same concurrency', async () => {
  const h = await createCriticalHarness();
  const db = h.adminDatabase;
  const userIds: string[] = [];
  try {
    const f = await provisionCriticalFixture(h);
    const a = f.tenantA,
      b = f.tenantB;
    const other = await db.objectDefinition.findFirstOrThrow({
      where: { tenantId: b.id, code: 'leads' },
    });
    const tables = [
      { tenant: a, object: f.object },
      { tenant: a, object: f.rollbackObject },
      { tenant: b, object: other },
    ];
    await db.objectDefinition.updateMany({
      where: { id: { in: tables.map((t) => t.object.id) } },
      data: {
        poolEnabled: true,
        poolLifecycleEnabled: true,
        poolContactTtlHours: 24,
      },
    });
    const actors = await Promise.all(
      Array.from({ length: clients }, async (_, i) => {
        const token = randomUUID();
        const user = await db.user.create({
          data: {
            displayName: 'bench-' + i,
            phone: 'bench-' + token.slice(0, 18),
            passwordHash: 'unused',
            phoneVerifiedAt: new Date(),
            sessions: {
              create: {
                tokenHash: hashSessionToken(token),
                expiresAt: new Date(Date.now() + 3600_000),
              },
            },
          },
        });
        userIds.push(user.id);
        const members = await Promise.all(
          [a, b].map((tenant) =>
            db.tenantMember.create({
              data: {
                tenantId: tenant.id,
                userId: user.id,
                role: 'EMPLOYEE',
                status: 'ACTIVE',
                joinedAt: new Date(),
              },
            }),
          ),
        );
        return { cookie: 'crm_session=' + token, members };
      }),
    );
    const database = h.app.get(DatabaseService);
    const transaction = database.transaction.bind(database);
    let starts: number[] = [];
    // Includes driver checkout and BEGIN, not just idle time in the pool.
    database.transaction = <T>(
      work: Parameters<DatabaseService['transaction']>[0],
      options?: Parameters<DatabaseService['transaction']>[1],
    ) => {
      const t = performance.now();
      return transaction((tx) => {
        starts.push(performance.now() - t);
        return work(tx) as Promise<T>;
      }, options);
    };
    let no = 10000;
    for (const scenario of [
      'same-record',
      'same-member',
      'same-table',
      'two-tables',
      'two-tenants',
    ]) {
      if (tail && scenario !== 'same-table' && scenario !== 'two-tables')
        continue;
      const groups = Array.from({ length: warmup + rounds }, () => {
        const common = randomUUID();
        return Array.from({ length: clients }, (_, i) => {
          const actor = actors[scenario === 'same-member' ? 0 : i];
          const table =
            tables[
              i % 2 === 0
                ? 0
                : scenario === 'two-tables'
                  ? 1
                  : scenario === 'two-tenants'
                    ? 2
                    : 0
            ];
          const id = scenario === 'same-record' ? common : randomUUID();
          return { id, actor, table };
        });
      });
      const distinct = new Map(groups.flat().map((row) => [row.id, row]));
      await db.record.createMany({
        data: [...distinct.values()].map(({ id, table }) => ({
          id,
          tenantId: table.tenant.id,
          objectId: table.object.id,
          recordNo: BigInt(no++),
          title: 'bench',
          data: { name: 'bench' },
          inPublicPool: true,
          poolStage: 'LEAD_POOL',
          statusKey:
            table.object.code === 'deals'
              ? 'open'
              : table.tenant === a
                ? 'new'
                : null,
        })),
      });
      let waiting = 0,
        probes = 0,
        objectWait = 0,
        collect = false;
      const observe = async () => {
        while (collect) {
          const [r] = await db.$queryRaw<
            { blocked: number; objects: number }[]
          >`SELECT count(*)::int AS blocked,
            count(*) FILTER(WHERE query LIKE '%FROM object_definitions%')::int AS objects
            FROM pg_stat_activity WHERE usename='crm_app' AND datname=current_database() AND wait_event_type='Lock'`;
          probes++;
          waiting += r.blocked;
          objectWait += r.objects;
          await new Promise((resolve) => setTimeout(resolve, 10));
        }
      };
      const timings: number[] = [];
      const winners = new Map<string, string>();
      let started = 0,
        success = 0,
        conflict = 0;
      let observer: Promise<void> | undefined;
      try {
        for (const [index, rows] of groups.entries()) {
          if (index === warmup) {
            starts = [];
            collect = true;
            observer = observe();
            started = performance.now();
          }
          const results = await Promise.all(
            rows.map(async ({ table, actor, id }) => {
              const t = performance.now();
              const r = await request(h.app.getHttpServer())
                .post(
                  `/api/v1/workspaces/${table.tenant.code}/objects/${table.object.code}/records/${id}/ownership`,
                )
                .set('Cookie', actor.cookie)
                .set('Origin', 'http://localhost:3000')
                .send({ action: 'CLAIM', version: 1 });
              if (index >= warmup) timings.push(performance.now() - t);
              if (r.status === 201)
                winners.set(id, actor.members[table.tenant === a ? 0 : 1].id);
              else if (
                scenario !== 'same-record' ||
                ![404, 409].includes(r.status)
              )
                throw new Error(`${scenario}: HTTP ${r.status}`);
              return r.status;
            }),
          );
          const won = results.filter((s) => s === 201).length;
          expect(won).toBe(scenario === 'same-record' ? 1 : clients);
          if (index >= warmup) {
            success += won;
            conflict += clients - won;
          }
        }
      } finally {
        collect = false;
      }
      const elapsed = performance.now() - started;
      await observer;
      expect(winners.size).toBe(distinct.size);
      const ids = [...winners.keys()];
      const records = await db.record.findMany({ where: { id: { in: ids } } });
      expect(records).toHaveLength(ids.length);
      for (const row of records) {
        expect([
          row.version,
          row.ownerMemberId,
          row.poolStage,
          row.inPublicPool,
          row.ownershipExpiresAt!.getTime() - row.poolClaimedAt!.getTime(),
        ]).toEqual([
          2,
          winners.get(row.id),
          'PENDING_CONTACT',
          false,
          86400000,
        ]);
      }
      const audits = await db.auditLog.findMany({
        where: { resourceId: { in: ids }, action: 'record.ownership_claim' },
        select: { resourceId: true },
      });
      expect(audits).toHaveLength(ids.length);
      expect(new Set(audits.map((log) => log.resourceId)).size).toBe(
        ids.length,
      );
      console.log(
        'POOL_BENCH ' +
          JSON.stringify({
            scenario,
            clients,
            success,
            conflict,
            rps: Math.round((timings.length * 1000) / elapsed),
            http: summary(timings),
            begin: summary(starts),
            probes,
            waiting,
            objectWait,
          }),
      );
    }
  } finally {
    await closeCriticalHarness(h);
    // The common fixture owns tenant members but only its own four users.
    if (userIds.length) {
      try {
        await db.session.deleteMany({ where: { userId: { in: userIds } } });
        await db.user.deleteMany({ where: { id: { in: userIds } } });
      } finally {
        await db.$disconnect();
      }
    }
  }
});
