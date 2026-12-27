import request from 'supertest';

import { Argon2PasswordHasher } from '../src/modules/auth/password-hasher';
import {
  closeCriticalHarness,
  createCriticalHarness,
  provisionCriticalFixture,
  type CriticalHarness,
} from './helpers/critical-fixture';

jest.setTimeout(60_000);

describe('rejoining a workspace on a shared account', () => {
  let h: CriticalHarness;
  beforeAll(async () => {
    h = await createCriticalHarness();
  });
  afterAll(async () => {
    if (h) await closeCriticalHarness(h);
  });

  it('requires a fresh login only for the restored membership, across devices and account routes', async () => {
    const f = await provisionCriticalFixture(h);
    const server = h.app.getHttpServer();
    const origin = 'http://localhost:3000';
    const userId = f.employee.userId;
    const password = 'member-session-test1';
    await h.adminDatabase.user.update({
      where: { id: userId },
      data: { passwordHash: await new Argon2PasswordHasher().hash(password) },
    });
    const login = async (device: string) => {
      const client = request.agent(server);
      await client
        .post('/api/v1/auth/login')
        .set('Origin', origin)
        .send({
          phone: '13911113002',
          password,
          deviceKey: device,
          deviceSummary: device,
        })
        .expect(200);
      return client;
    };

    const first = await login('first-device');
    const second = await login('second-device');
    const a = '/api/v1/workspaces/' + f.tenantA.code;
    const b = '/api/v1/workspaces/' + f.tenantB.code;
    const member = a + '/members/' + f.employee.memberId;
    const job = '/api/v1/me/memberships/' + f.employee.memberId + '/job-title';
    const profile = '/api/v1/me?tenantCode=' + f.tenantA.code;
    // First joining a company should work immediately, even on an older device.
    await h.adminDatabase.tenantMember.create({
      data: { tenantId: f.tenantB.id, userId, role: 'EMPLOYEE' },
    });
    await first
      .patch(job)
      .set('Origin', origin)
      .send({ jobTitle: '销售' })
      .expect(200);
    for (const client of [first, second]) {
      await client.get(a).expect(200);
      await client.get(b).expect(200);
    }
    await request(server)
      .post(member + '/offboarding')
      .set('Origin', origin)
      .set('Cookie', f.admin.cookie)
      .send({ recipientMemberId: f.admin.memberId })
      .expect(201);
    for (const client of [first, second]) {
      await client.get(a).expect(403);
      await client.get(b).expect(200);
    }
    await request(server)
      .patch(member)
      .set('Origin', origin)
      .set('Cookie', f.admin.cookie)
      .send({ status: 'ACTIVE' })
      .expect(200);
    for (const client of [first, second]) {
      await client.get(a).expect(403);
      await client.get(b).expect(200);
      for (const path of ['/api/v1/me/workspaces', '/api/v1/me/memberships']) {
        const response = await client.get(path).expect(200);
        expect(response.body).toMatchObject([{ tenantId: f.tenantB.id }]);
      }
      expect((await client.get(profile).expect(200)).body).toMatchObject({
        jobTitle: null,
      });
      await client
        .patch(job)
        .set('Origin', origin)
        .send({ jobTitle: '旧设备' })
        .expect(403);
    }
    // A session issued in the exact same millisecond must fail closed.
    await h.adminDatabase.$executeRaw`
      UPDATE sessions s SET created_at=m.sessions_valid_after
      FROM tenant_members m
      WHERE m.id=${f.employee.memberId}::uuid AND m.user_id=s.user_id`;
    await second.get(a).expect(403);
    await second.get(b).expect(200);
    const fresh = await login('first-device');
    await fresh.get(a).expect(200);
    await fresh.get(b).expect(200);
    const imported = await fresh
      .post(a + '/objects/' + f.object.code + '/records/import')
      .set('Origin', origin)
      .send({ rows: [{ rowNumber: 2, values: { name: '复职后导入' } }] })
      .expect(201);
    expect(imported.body).toMatchObject({ created: 1 });
    expect((await fresh.get(profile).expect(200)).body).toMatchObject({
      jobTitle: '销售',
    });
    await second.get(a).expect(403);
  });
});
