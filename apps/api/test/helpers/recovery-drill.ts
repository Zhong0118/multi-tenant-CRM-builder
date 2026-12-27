// Run with ts-node against disposable, migrated local instances only.
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { readdir, readFile, realpath, writeFile } from 'node:fs/promises';
import { ModelKeyring } from '../../src/modules/ai/governance/model-secrets';
import { isAbsolute } from 'node:path';
import { createDatabaseClient } from '@crm/database';
import request from 'supertest';
import { Argon2PasswordHasher } from '../../src/modules/auth/password-hasher';
import { encodeAvatar } from '../../src/modules/users/avatar-codec';
import type {
  FileDetailDto,
  FilesPageDto,
} from '../../src/modules/files/files.dto';
import {
  createCriticalHarness,
  provisionCriticalFixture,
  CRITICAL_TENANT_A,
  CRITICAL_TENANT_B,
  type CriticalHarness,
} from './critical-fixture';
import { assertIsolatedTestDatabase } from './isolated-database';

const rows = Number(process.env.DRILL_ROWS ?? 200_000);
const password = 'recovery-fixture-only1';
const workspace = '/api/v1/workspaces/';
const records = '/objects/leads/records';
const files = workspace + CRITICAL_TENANT_A + '/files';
const attachment = Buffer.from('recovery exercise: customer note');
const versions = [Buffer.from('draft'), Buffer.from('approved')];
const pixel = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAADElEQVQImWP4z8AAAAMBAQCc479ZAAAAAElFTkSuQmCC',
  'base64',
);

// Check before boot. Fixture provisioning cleans old test users and app startup
// may collect stale avatar files. Neither may run against an unrelated volume.
async function preflight(seed: boolean) {
  const {
    TEST_DATABASE_ADMIN_URL: admin,
    TEST_DATABASE_URL: runtime,
    AVATARS_STORAGE_DIR: avatars,
    ATTACHMENTS_STORAGE_DIR: attachments,
  } = process.env;
  assert(admin && runtime && avatars && attachments);
  assertIsolatedTestDatabase(runtime, admin);
  for (const url of [new URL(admin), new URL(runtime)]) {
    assert.equal(url.pathname, seed ? '/crm_test_source' : '/drill_crm_test');
    assert(url.search === '' || url.search === '?schema=public');
  }
  assert(Number.isSafeInteger(rows) && rows >= 10 && rows <= 1_000_000);
  assert(isAbsolute(avatars) && isAbsolute(attachments));
  assert.notEqual(await realpath(avatars), await realpath(attachments));
  const db = createDatabaseClient(admin);
  try {
    if (seed) {
      assert.equal(await db.record.count(), 0);
      assert.equal(await db.aiModelProvider.count(), 0);
      assert.equal(await db.user.count(), 0);
      assert.equal(await db.tenant.count(), 0);
      assert.equal(await db.verificationChallenge.count(), 0);
      assert.deepEqual(await readdir(avatars), []);
      assert.deepEqual(await readdir(attachments), []);
      return;
    }
    assert.equal(await db.tenant.count(), 2);
    assert.equal(await db.user.count(), 4);
    assert.equal(await db.record.count(), rows);
    const counts = await db.record.groupBy({ by: ['tenantId'], _count: true });
    assert.deepEqual(
      counts.map((c) => c._count).sort((a, b) => a - b),
      [Math.floor(rows / 2), Math.ceil(rows / 2)],
    );
    const avatar = await db.user.findFirstOrThrow({
      where: { avatarVersion: { not: null } },
    });
    assert.deepEqual(await readdir(avatars), [avatar.id]);
    assert.deepEqual(await readdir(avatars + '/' + avatar.id), [
      avatar.avatarVersion + '.webp',
    ]);
    const record = await db.record.findFirstOrThrow({
      where: { title: 'Recovery A 4', tenant: { code: CRITICAL_TENANT_A } },
    });
    assert.deepEqual(
      (await readdir(attachments)).sort(),
      [record.tenantId, 'files'].sort(),
    );
    return record.id;
  } finally {
    await db.$disconnect();
  }
}

function client(h: CriticalHarness, cookie: string) {
  return (method: 'get' | 'post' | 'put' | 'patch', path: string) =>
    request(h.app.getHttpServer())
      [method](path)
      .set('Origin', 'http://localhost:3000')
      .set('Cookie', cookie);
}

// Retain the old key outside the point and rotate the active key. No provider call.
async function credentialCheck(h: CriticalHarness, seed: boolean) {
  const path = process.env.DRILL_KEYRING_FILE;
  assert(path && isAbsolute(path));
  const db = h.adminDatabase;
  const marker = 'synthetic-recovery-probe';
  if (seed) {
    const keys = { previous: randomBytes(32).toString('base64') };
    const ring = new ModelKeyring(
      JSON.stringify({ activeKeyId: 'previous', keys }),
    );
    const id = randomUUID();
    const providerId = randomUUID();
    await db.aiModelProvider.create({
      data: {
        id: providerId,
        name: marker,
        preset: 'openai',
        enabled: false,
        credentials: {
          create: {
            id,
            version: 1,
            lastFour: marker.slice(-4),
            ...ring.seal(providerId, id, marker),
            verifier: ring.verifier(),
          },
        },
      },
    });
    await writeFile(
      path,
      JSON.stringify({
        activeKeyId: 'current',
        keys: { ...keys, current: randomBytes(32).toString('base64') },
      }),
      { flag: 'wx', mode: 0o600 },
    );
    return;
  }
  const envelope = await db.aiModelCredential.findFirstOrThrow({
    where: { provider: { name: marker, enabled: false } },
  });
  const ring = new ModelKeyring(await readFile(path, 'utf8'));
  assert.notEqual(envelope.keyId, ring.activeKeyId);
  assert(ring.open(envelope.providerId, envelope.id, envelope) === marker);
}

async function seed(h: CriticalHarness) {
  const f = await provisionCriticalFixture(h);
  const db = h.adminDatabase;
  await db.user.update({
    where: { id: f.tenantBAdmin.userId },
    data: { passwordHash: await new Argon2PasswordHasher().hash(password) },
  });
  // The critical fixture already contains four A records and one B record.
  const split = Math.floor(rows / 2);
  for (const [label, tenant, owner, count] of [
    ['A', f.tenantA, f.employee, split - 4],
    ['B', f.tenantB, f.tenantBAdmin, rows - split - 1],
  ] as const) {
    const lead = await db.record.findFirstOrThrow({
      where: { tenantId: tenant.id, object: { code: 'leads' } },
    });
    const inserted = await db.$executeRaw`
      WITH counter AS (
        UPDATE record_counters SET next_record_no = next_record_no + ${count}
        WHERE tenant_id = ${tenant.id}::uuid AND object_id = ${lead.objectId}::uuid
        RETURNING tenant_id, object_id, next_record_no
      )
      INSERT INTO records(tenant_id, object_id, record_no, owner_member_id, created_by_member_id,
                          title, data, status_key, updated_at)
      SELECT tenant_id, object_id, n, ${owner.memberId}::uuid, ${owner.memberId}::uuid,
             ${'Recovery ' + label + ' '} || n,
             jsonb_build_object('name', ${'Recovery ' + label + ' '} || n), ${lead.statusKey}, now()
      FROM counter CROSS JOIN LATERAL generate_series(next_record_no - ${count}, next_record_no - 1) n`;
    assert.equal(inserted, count);
  }
  const record = await db.record.findFirstOrThrow({
    where: { title: 'Recovery A 4' },
  });
  const call = client(h, f.employee.cookie);
  await call(
    'post',
    workspace + f.tenantA.code + records + '/' + record.id + '/attachments',
  )
    .attach('file', attachment, 'note.txt')
    .expect(201);
  const first = await call('post', files)
    .field('scope', 'PERSONAL')
    .attach('file', versions[0], 'plan.txt')
    .expect(201);
  await call(
    'post',
    files + '/' + (first.body as FileDetailDto).id + '/versions',
  )
    .attach('file', versions[1], 'plan.txt')
    .expect(201);
  await call('put', '/api/v1/me/avatar')
    .attach('file', pixel, 'profile.png')
    .expect(200);
  assert.equal(await db.record.count(), rows);
}

async function verify(h: CriticalHarness, recordId: string) {
  const [role] = await h.runtimeDatabase.$queryRaw<{ restricted: boolean }[]>`
    SELECT current_user = 'crm_app' AND NOT rolsuper AND NOT rolbypassrls
           AND row_security_active('public.records') AS restricted
    FROM pg_roles WHERE rolname = current_user`;
  assert.equal(role.restricted, true);
  // A reuses a pre-backup session. B logs in with the restored password hash.
  const call = client(h, 'crm_session=critical-employee-token');
  const other = request.agent(h.app.getHttpServer());
  await other
    .post('/api/v1/auth/login')
    .set('Origin', 'http://localhost:3000')
    .send({
      phone: '13911113004',
      password,
      deviceKey: 'recovery-drill',
      deviceSummary: 'Recovery drill',
    })
    .expect(200);
  const record = workspace + CRITICAL_TENANT_A + records + '/' + recordId;
  const b = workspace + CRITICAL_TENANT_B + records;
  const read = async () =>
    (await call('get', record).expect(200)).body as {
      version: number;
      values: { name: string };
    };
  const before = await read();
  assert.equal(before.values.name, 'Recovery A 4');
  await other.get(b).expect(200);
  await other.get(b + '/' + recordId).expect(404);
  await other.get(record).expect(403);
  const list = (await call('get', record + '/attachments').expect(200))
    .body as { id: string }[];
  assert.equal(list.length, 1);
  assert.deepEqual(
    (await call('get', record + '/attachments/' + list[0].id).expect(200)).body,
    attachment,
  );
  const page = (await call('get', files + '?scope=PERSONAL').expect(200))
    .body as FilesPageDto;
  assert.equal(page.total, 1);
  const file = files + '/' + page.items[0].id;
  const detail = (await call('get', file).expect(200)).body as FileDetailDto;
  assert.deepEqual(
    detail.versions.map((v) => v.versionNumber),
    [2, 1],
  );
  for (const v of detail.versions) {
    const download = await call(
      'get',
      file + '/download?versionId=' + v.id,
    ).expect(200);
    assert.deepEqual(download.body, versions[v.versionNumber - 1]);
  }
  const me = (await call('get', '/api/v1/me').expect(200)).body as {
    avatarUrl: string;
  };
  assert.match(me.avatarUrl, /^\/api\/v1\/users\//);
  assert.deepEqual(
    (await call('get', me.avatarUrl).expect(200)).body,
    await encodeAvatar(pixel),
  );
  await other.get(me.avatarUrl).expect(403);
  await call('patch', record)
    .send({ version: before.version, values: { name: 'Restored lead' } })
    .expect(200);
  const after = await read();
  assert.equal(after.version, before.version + 1);
  assert.equal(after.values.name, 'Restored lead');
  await call('patch', record)
    .send({ version: after.version, values: { name: before.values.name } })
    .expect(200);
}

async function main() {
  const mode = process.argv[2];
  assert(mode === 'seed' || mode === 'verify', 'Expected seed or verify');
  const recordId = await preflight(mode === 'seed');
  Object.assign(process.env, {
    CRM_RECOVERY_MODE: 'true',
    REDIS_URL: '',
    SMS_PROVIDER: '',
    MAIL_PROVIDER: '',
    TELEPHONY_LIVE_ENABLED: 'false',
    AI_MODEL_KEYRING: '',
    FILE_VECTOR_ENABLED: 'false',
    FILE_TEXT_ENABLED: 'false',
  });
  const h = await createCriticalHarness();
  try {
    await credentialCheck(h, mode === 'seed');
    if (mode === 'seed') await seed(h);
    else {
      assert(recordId);
      await verify(h, recordId);
    }
    console.log(JSON.stringify({ mode, rows, tenants: 2, originals: 4 }));
  } finally {
    // closeCriticalHarness also deletes fixture data. Keep the snapshot intact.
    await Promise.all([
      h.app.close(),
      h.adminDatabase.$disconnect(),
      h.runtimeDatabase.$disconnect(),
    ]);
  }
}

void main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
