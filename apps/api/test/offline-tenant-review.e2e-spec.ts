import { reviewTenant } from '../src/scripts/review-tenant';
import {
  closeCriticalHarness,
  createCriticalHarness,
  provisionCriticalFixture,
  type CriticalFixture,
  type CriticalHarness,
} from './helpers/critical-fixture';
import { assertIsolatedTestDatabase } from './helpers/isolated-database';

describe('offline review on a restricted PostgreSQL connection', () => {
  let h: CriticalHarness;
  let f: CriticalFixture;

  beforeAll(async () => {
    assertIsolatedTestDatabase(
      process.env.TEST_DATABASE_URL,
      process.env.TEST_DATABASE_ADMIN_URL,
    );
    h = await createCriticalHarness();
    f = await provisionCriticalFixture(h);
  });
  afterAll(async () => {
    if (h) await closeCriticalHarness(h);
  });

  it('keeps same-code tables separate, projects actions and counts only nondeleted deadlines', async () => {
    await h.adminDatabase.record.updateMany({
      where: { id: { in: [f.ownedRecord.id, f.otherRecord.id] } },
      data: { ownershipExpiresAt: new Date('2000-01-01') },
    });
    await h.adminDatabase.record.update({
      where: { id: f.otherRecord.id },
      data: { deletedAt: new Date() },
    });
    // A membership can remain ACTIVE after its login is disabled.
    await h.adminDatabase.user.update({
      where: { id: f.employee.userId },
      data: { status: 'DISABLED' },
    });
    const a = await reviewTenant(h.runtimeDatabase, f.tenantA.id);
    const b = await reviewTenant(h.runtimeDatabase, f.tenantB.id);
    expect(a.objects.find((o) => o.code === 'leads')).toMatchObject({
      fields: { secret: { published: { access: 'HIDDEN' } } },
      records: { total: 2, owned: 2, inactiveOwner: 2, expiredCount: 1 },
    });
    expect(a.objects.find((o) => o.code === 'deals')).toMatchObject({
      workflow: {
        published: {
          transitions: [
            {
              actions: [
                { type: 'CREATE_FOLLOW_UP' },
                {
                  type: 'CREATE_RECORD',
                  targetObjectCode: 'invoices',
                  mappings: { name: { source: 'LITERAL' } },
                },
              ],
            },
          ],
        },
      },
    });
    expect(JSON.stringify(a)).not.toMatch(
      /Critical follow-up|发票|hidden-owned|initial-review-code|员工自己的线索|内部备注/,
    );
    expect(JSON.stringify(a)).not.toContain(f.employee.memberId);
    expect(b.objects).toMatchObject([
      {
        code: 'leads',
        records: { total: 1, inactiveOwner: 0, expiredCount: 0 },
      },
    ]);
    expect(await h.runtimeDatabase.record.count()).toBe(0);
  });

  it('rejects the privileged connection even if given a valid tenant', async () => {
    await expect(reviewTenant(h.adminDatabase, f.tenantA.id)).rejects.toThrow(
      'Restricted read-only session required',
    );
  });
});
