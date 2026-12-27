import request from 'supertest';
import { RECORDS_REPOSITORY } from '../src/modules/records/records.service';
import type { RecordsRepository } from '../src/modules/records/records.repository';
import {
  createCriticalHarness,
  closeCriticalHarness,
  provisionCriticalFixture,
  type CriticalFixture,
  type CriticalHarness,
} from './helpers/critical-fixture';

describe('CSV authorization at release', () => {
  let h: CriticalHarness;
  let f: CriticalFixture;
  beforeAll(async () => {
    h = await createCriticalHarness();
  });
  beforeEach(async () => {
    f = await provisionCriticalFixture(h);
  });
  afterEach(() => jest.restoreAllMocks());
  afterAll(async () => {
    if (h) await closeCriticalHarness(h);
  });

  const workspace = () => `/api/v1/workspaces/${f.tenantA.code}`;
  const download = () =>
    request(h.app.getHttpServer())
      .get(`${workspace()}/objects/${f.object.code}/records/export`)
      .set('Cookie', f.employee.cookie);
  const audit = () =>
    h.adminDatabase.auditLog.findMany({
      where: {
        tenantId: f.tenantA.id,
        actorId: f.employee.userId,
        action: 'record.exported',
      },
    });

  // Interleave a real committed change after selection releases the shared
  // configuration lock. Both transactions still use the normal repository.
  function afterSelection(change: () => Promise<unknown>) {
    const repo = h.app.get<RecordsRepository>(RECORDS_REPOSITORY);
    const read = repo.withTenant.bind(repo);
    jest
      .spyOn(repo, 'withTenant')
      .mockImplementationOnce(async (context, work) => {
        const result = await read(context, work);
        await change();
        return result;
      });
  }

  const access = (canExport: boolean, readScope = 'OWN') =>
    request(h.app.getHttpServer())
      .put(
        `${workspace()}/members/${f.employee.memberId}/object-access/${f.object.id}`,
      )
      .set('Cookie', f.admin.cookie)
      .set('Origin', 'http://localhost:3000')
      .send({
        mode: 'OVERRIDE',
        canRead: true,
        canCreate: true,
        canUpdate: false,
        canImport: false,
        canExport,
        readScope,
        updateScope: 'NONE',
      })
      .expect(200);

  it('withholds CSV and its success audit if an administrator revokes download rights', async () => {
    afterSelection(() => access(false));
    await download().expect(403).expect('Content-Type', /json/);
    await download().expect(403);
    expect(await audit()).toHaveLength(0);
  });

  it('stops a group export if a peer leaves after selection and narrows the next download', async () => {
    const group = {
      name: '销售一组',
      leaderMemberId: f.employee.memberId,
      memberIds: [f.employee.memberId, f.otherEmployee.memberId],
    };
    const groups = workspace() + '/member-groups';
    const created = await request(h.app.getHttpServer())
      .post(groups)
      .set('Cookie', f.admin.cookie)
      .set('Origin', 'http://localhost:3000')
      .send(group)
      .expect(201);
    const { id, version } = created.body as { id: string; version: number };
    await access(true, 'GROUP');
    const before = await download().expect(200);
    expect(before.text).toContain('他人线索');
    afterSelection(() =>
      request(h.app.getHttpServer())
        .patch(groups + '/' + id)
        .set('Cookie', f.admin.cookie)
        .set('Origin', 'http://localhost:3000')
        .send({
          ...group,
          memberIds: [f.employee.memberId],
          expectedVersion: version,
        })
        .expect(200),
    );
    await download().expect(403);
    expect(await audit()).toHaveLength(1);
    const after = await download().expect(200);
    expect(after.text).not.toContain('他人线索');
    expect(after.text).toContain('员工自己的线索');
  });

  it('rejects a transferred row even when the account keeps export rights', async () => {
    afterSelection(() =>
      h.adminDatabase.record.update({
        where: { id: f.ownedRecord.id },
        data: {
          ownerMemberId: f.otherEmployee.memberId,
          version: { increment: 1 },
        },
      }),
    );
    await download().expect(409).expect('Content-Type', /json/);
    expect(await audit()).toHaveLength(0);
    await download().expect(200).expect('Cache-Control', 'private, no-store');
    expect(await audit()).toMatchObject([
      { resourceId: f.object.id, after: { stage: 'generated' } },
    ]);
  });

  it('rejects a session invalidated by rejoining the company during export', async () => {
    afterSelection(async () => {
      for (const status of ['DISABLED', 'ACTIVE'] as const) {
        await h.adminDatabase.tenantMember.update({
          where: { id: f.employee.memberId },
          data: { status },
        });
      }
    });
    await download().expect(403);
    expect(await audit()).toHaveLength(0);
  });
});
