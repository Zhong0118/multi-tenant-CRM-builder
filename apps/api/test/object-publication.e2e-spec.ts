import { parseFiles } from './helpers/parse-files';
import type { INestApplication } from '@nestjs/common';
import type { PrismaClient } from '@crm/database';
import request from 'supertest';
import sharp from 'sharp';
import type { AttachmentDto } from '../src/modules/attachments/attachments.dto';
import type { App } from 'supertest/types';

import { createHttpTestApp } from './helpers/http-app';
import { hashSessionToken } from '../src/modules/auth/session.service';

const origin = 'http://localhost:3000';
const tenantCode = 'e2e-publication-company';
const phones = ['+8613988812001', '+8613988812002'];

interface Fixture {
  tenantId: string;
  adminCookie: string;
  employeeCookie: string;
  employeeMemberId: string;
  adminUserId: string;
}

interface AnalysisResponse {
  blocking: Array<{ code: string; message: string }>;
  warnings: Array<{ code: string; message: string }>;
  changes: Array<{ kind: string; fieldKey: string }>;
}

interface PublicationResponse {
  number: number;
  sourceDraftVersion: number;
}

interface NavigationResponse {
  code: string;
  canCreate: boolean;
  canRead: boolean;
}

interface RuntimeSchemaResponse {
  object: { name: string };
  publication: { number: number };
  fields: Array<{ fieldKey: string; access: string }>;
  scopes: { read: string; update: string };
}

interface RecordResponse {
  id: string;
  version: number;
  recordNo: string;
  title: string;
  ownerMemberId: string | null;
  values: Record<string, unknown>;
}

interface DraftResponse {
  object: {
    id: string;
    version: number;
    status: string;
    publicationNumber: number | null;
    hasUnpublishedChanges: boolean;
  };
  fields: Array<{
    id: string;
    fieldKey: string;
    publishedType: string | null;
    employeeAccess: string;
  }>;
}

/**
 * The record suite seeds a publication straight into the database, so nothing
 * proved that the designer's own configuration chain produces a snapshot the
 * runtime can serve. This drives that chain over HTTP end to end.
 */
describe('Object publication chain (e2e)', () => {
  let app: INestApplication<App>;
  let adminDatabase: PrismaClient;
  let fixture: Fixture;

  beforeAll(async () => {
    process.env.NODE_ENV = 'test';
    process.env.DEV_VERIFICATION_CODE = '123456';
    process.env.WEB_ORIGIN = origin;
    process.env.DATABASE_URL = requiredEnvironment('TEST_DATABASE_URL');
    const { createDatabaseClient } = await import('@crm/database');
    adminDatabase = createDatabaseClient(
      requiredEnvironment('TEST_DATABASE_ADMIN_URL'),
    );
    app = await createHttpTestApp();
  });

  beforeEach(async () => {
    await cleanup(adminDatabase);
    fixture = await provision(adminDatabase);
  });

  afterAll(async () => {
    await cleanup(adminDatabase);
    await app?.close();
    await adminDatabase?.$disconnect();
  });

  it('publishes attachment columns, binds files to rows and enforces revocation at every read', async () => {
    const { adminCookie, employeeCookie } = fixture;
    const base = `/api/v1/workspaces/${tenantCode}`;
    const api = (
      method: 'post' | 'put' | 'get' | 'delete',
      path: string,
      cookie = employeeCookie,
    ) =>
      request(app.getHttpServer())
        [method](base + path)
        .set('Origin', origin)
        .set('Cookie', cookie);
    const { object } = (
      await api('post', '/object-definitions', adminCookie)
        .send({
          code: 'journals',
          name: '优刊',
          titleFieldKey: 'name',
          initialFields: [
            {
              fieldKey: 'name',
              label: '期刊名称',
              type: 'TEXT',
              required: true,
            },
          ],
        })
        .expect(201)
    ).body as DraftResponse;
    const def = '/object-definitions/' + object.id;
    let expectedVersion = object.version;
    async function add(
      fieldKey: string,
      label: string,
      display: string,
      maxFiles: number,
    ) {
      const draft = (
        await api('post', def + '/fields', adminCookie)
          .send({
            expectedVersion,
            fieldKey,
            label,
            type: 'ATTACHMENT',
            required: false,
            config: { display, maxFiles },
          })
          .expect(201)
      ).body as DraftResponse;
      expectedVersion = draft.object.version;
      return draft.fields.find((field) => field.fieldKey === fieldKey)!.id;
    }
    const cover = await add('cover', '封面', 'image', 1);
    const docs = await add('docs', '投稿资料', 'file', 3);
    async function publish(access: string) {
      const changed = (
        await api('put', def + '/permissions', adminCookie)
          .send({
            expectedVersion,
            canCreate: true,
            canRead: true,
            canUpdate: true,
            canDelete: false,
            readScope: 'OWN',
            updateScope: 'OWN',
            fields: { name: 'EDIT', cover: access, docs: access },
          })
          .expect(200)
      ).body as DraftResponse;
      await api('post', def + '/publications', adminCookie)
        .send({ expectedVersion: changed.object.version })
        .expect(201);
      expectedVersion = (
        (await api('get', def, adminCookie).expect(200)).body as DraftResponse
      ).object.version;
    }
    await publish('EDIT');
    const records = '/objects/journals/records';
    const { id } = (
      await api('post', records)
        .send({ values: { name: '合成样刊' } })
        .expect(201)
    ).body as { id: string };
    const path = records + '/' + id,
      attachments = path + '/attachments';
    const image = await sharp({
      create: { width: 300, height: 400, channels: 3, background: '#126a66' },
    })
      .png()
      .toBuffer();
    const post = (
      fieldId: string,
      name: string,
      content: Buffer,
      replaceId?: string,
    ) =>
      api('post', attachments)
        .query({ fieldId, ...(replaceId ? { replaceId } : {}) })
        .attach('file', content, name);
    await post(cover, 'bad.png', Buffer.from('invalid')).expect(400);
    const concurrent = await Promise.all([
      post(cover, 'cover.png', image),
      post(cover, 'cover.png', image),
    ]);
    expect(concurrent.map((r) => r.status).sort()).toEqual([201, 400]);
    const first = concurrent.find((r) => r.status === 201)!
      .body as AttachmentDto;
    const thumb = await api('get', attachments + '/' + first.id + '/thumbnail')
      .expect(200)
      .expect('Content-Type', /image\/webp/);
    expect((await sharp(thumb.body as Buffer).metadata()).height).toBe(160);
    await post(cover, 'bad.md', Buffer.from('invalid'), first.id).expect(400);
    await api('get', attachments + '/' + first.id).expect(200);
    const next = (await post(cover, 'new.png', image, first.id).expect(201))
      .body as AttachmentDto;
    await post(cover, 'stale.png', image, first.id).expect(409);
    await api('get', attachments + '/' + first.id).expect(404);
    const ids: string[] = [];
    for (const name of ['a.txt', 'b.md']) {
      ids.push(
        (
          (
            await post(docs, name, Buffer.from('journal-guidelines')).expect(
              201,
            )
          ).body as AttachmentDto
        ).id,
      );
    }
    const order = (ids: string[]) =>
      api('put', attachments + '/order').send({ fieldId: docs, ids });
    await order([ids[1], next.id]).expect(409);
    await order([ids[1], ids[0]]).expect(204);
    const columns = {
      cover: [expect.objectContaining({ id: next.id, isImage: true })],
      docs: [
        expect.objectContaining({ id: ids[1] }),
        expect.objectContaining({ id: ids[0] }),
      ],
    };
    expect((await api('get', records).expect(200)).body).toMatchObject({
      items: [{ id, attachmentFields: columns }],
    });
    expect((await api('get', path).expect(200)).body).toMatchObject({
      attachmentFields: columns,
      values: { name: '合成样刊' },
    });
    for (const cover of [[next.id], null]) {
      await api('post', records)
        .send({ values: { name: '不能伪造', cover } })
        .expect(400);
    }
    const version = `/files/${ids[0]}/versions/${ids[0]}`;
    await parseFiles({ app });
    await api('put', version + '/knowledge')
      .send({ category: '投稿' })
      .expect(204);
    const search = () =>
      api('get', '/files?library=PERSONAL&q=journal').expect(200);
    expect((await search()).body).toMatchObject({ total: 1 });
    await publish('READ_ONLY');
    await api('get', attachments + '/' + next.id + '/thumbnail').expect(200);
    await api('delete', attachments + '/' + next.id).expect(403);
    const files = (await api('get', '/files?scope=RECORD').expect(200))
      .body as { total: number; items: { id: string; canManage: boolean }[] };
    expect(files.total).toBe(3);
    expect(files.items.find((item) => item.id === next.id)?.canManage).toBe(
      false,
    );
    await publish('HIDDEN');
    expect((await search()).body).toMatchObject({ total: 0 });
    await api('get', version + '/text?library=PERSONAL').expect(404);
    expect((await api('get', path).expect(200)).body).not.toHaveProperty(
      'attachmentFields',
    );
    await api('get', attachments).expect(200, []);
    for (const url of [
      attachments + '/' + next.id,
      attachments + '/' + next.id + '/thumbnail',
      '/files/' + ids[0] + '/download',
    ]) {
      await api('get', url).expect(404);
    }
    expect(
      (await api('get', '/files?scope=RECORD').expect(200)).body,
    ).toMatchObject({ total: 0 });
    await api('get', attachments + '/' + next.id, adminCookie).expect(200);
  });

  it('publishes a journal where employees submit entries and only an administrator reviews them', async () => {
    const base = `/api/v1/workspaces/${tenantCode}`;
    const api = (
      cookie: string,
      method: 'post' | 'put' | 'patch' | 'get',
      path: string,
    ) =>
      request(app.getHttpServer())
        [method](base + path)
        .set('Origin', origin)
        .set('Cookie', cookie);
    const { adminCookie, employeeCookie } = fixture;
    const created = await api(adminCookie, 'post', '/object-definitions')
      .send({
        code: 'journal',
        name: '期刊',
        titleFieldKey: 'journal_name',
        initialFields: [
          {
            fieldKey: 'journal_name',
            label: '期刊名称',
            type: 'TEXT',
            required: true,
          },
          {
            fieldKey: 'journal_date',
            label: '日期',
            type: 'DATE',
            required: true,
          },
          {
            fieldKey: 'admin_confirmation',
            label: '管理员确认',
            type: 'TEXT',
            required: false,
          },
          {
            fieldKey: 'final_rating',
            label: '最终评级',
            type: 'TEXT',
            required: false,
          },
        ],
      })
      .expect(201);
    const { object } = created.body as DraftResponse;
    const definition = '/object-definitions/' + object.id;
    const permitted = await api(adminCookie, 'put', definition + '/permissions')
      .send({
        expectedVersion: object.version,
        canCreate: true,
        canRead: true,
        canImport: true,
        canUpdate: true,
        canDelete: false,
        readScope: 'OWN',
        updateScope: 'OWN',
        fields: {
          journal_name: 'EDIT',
          journal_date: 'EDIT',
          admin_confirmation: 'READ_ONLY',
          final_rating: 'READ_ONLY',
        },
      })
      .expect(200);
    await api(adminCookie, 'post', definition + '/publications')
      .send({
        expectedVersion: (permitted.body as DraftResponse).object.version,
      })
      .expect(201);

    const records = '/objects/journal/records';
    const entry = { journal_name: '合成样刊', journal_date: '2026-10-28' };
    const review = { admin_confirmation: '已确认', final_rating: 'A' };
    const submitted = await api(employeeCookie, 'post', records)
      .send({ values: entry })
      .expect(201);
    const { id, version, ownerMemberId } = submitted.body as RecordResponse;
    expect(ownerMemberId).toBe(fixture.employeeMemberId);
    const detail = records + '/' + id;
    const rows = Object.entries(review).map(([field, value], i) => ({
      rowNumber: i + 2,
      values: { ...entry, [field]: value },
    }));
    for (const { values } of rows) {
      await api(employeeCookie, 'patch', detail)
        .send({ version, values })
        .expect(403);
    }
    for (const dryRun of [true, false]) {
      const result = await api(employeeCookie, 'post', records + '/import')
        .send({ rows, dryRun })
        .expect(201);
      expect(result.body).toMatchObject({
        created: 0,
        failed: 2,
        items: Object.keys(review).map((field) => ({
          status: 'FAILED',
          error: { code: 'FIELD_READ_ONLY', fields: [field] },
        })),
      });
    }
    expect(
      await adminDatabase.record.count({
        where: { tenantId: fixture.tenantId, objectId: object.id },
      }),
    ).toBe(1);
    await api(adminCookie, 'patch', detail)
      .send({ version, values: review })
      .expect(200);
    const viewed = await api(employeeCookie, 'get', detail).expect(200);
    expect(viewed.body).toMatchObject({
      version: version + 1,
      values: { ...entry, ...review },
    });
    const changes = await adminDatabase.auditLog.findMany({
      where: {
        tenantId: fixture.tenantId,
        resourceId: id,
        action: 'record.updated',
      },
      select: { actorId: true, after: true },
    });
    expect(changes).toMatchObject([
      { actorId: fixture.adminUserId, after: { values: review } },
    ]);
  });

  it('configures, publishes and then serves an object employees can use', async () => {
    expect(new URL(await app.getUrl()).hostname).toBe('127.0.0.1');
    const server = app.getHttpServer();
    const base = `/api/v1/workspaces/${tenantCode}`;
    const admin = (method: 'post' | 'put' | 'get' | 'patch', url: string) =>
      request(server)
        [method](url)
        .set('Origin', origin)
        .set('Cookie', fixture.adminCookie);

    // An object with no fields cannot be published.
    const created = await admin('post', `${base}/object-definitions`)
      .send({ name: '客户资料', code: 'customers' })
      .expect(201);
    const objectId = (created.body as DraftResponse).object.id;
    expect((created.body as DraftResponse).object.status).toBe('DRAFT');
    expect((created.body as DraftResponse).object.publicationNumber).toBeNull();

    const emptyAnalysis = await admin(
      'post',
      `${base}/object-definitions/${objectId}/publication-analysis`,
    )
      .send({ expectedVersion: 1 })
      .expect(200);
    expect(
      (emptyAnalysis.body as AnalysisResponse).blocking.length,
    ).toBeGreaterThan(0);

    await admin('post', `${base}/object-definitions/${objectId}/publications`)
      .send({ expectedVersion: 1 })
      .expect(422);

    // Configure a title field, a read-only field and a hidden field.
    let version = 1;
    const addField = async (body: Record<string, unknown>) => {
      const response = await admin(
        'post',
        `${base}/object-definitions/${objectId}/fields`,
      )
        .send({ expectedVersion: version, ...body })
        .expect(201);
      version = (response.body as DraftResponse).object.version;
      return response.body as DraftResponse;
    };

    await addField({
      fieldKey: 'name',
      label: '客户名称',
      type: 'TEXT',
      required: true,
    });
    await addField({
      fieldKey: 'amount',
      label: '合同金额',
      type: 'MONEY',
      required: false,
      validation: { scale: 2 },
    });
    await addField({
      fieldKey: 'rating',
      label: '客户评级',
      type: 'SINGLE_SELECT',
      required: false,
      config: { options: [{ key: 'gold', label: '金牌' }] },
    });
    const withFields = await addField({
      fieldKey: 'internal_score',
      label: '内部评分',
      type: 'NUMBER',
      required: false,
    });
    expect(
      withFields.fields.every((field) => field.publishedType === null),
    ).toBe(true);

    const viewed = await admin(
      'put',
      `${base}/object-definitions/${objectId}/default-view`,
    )
      .send({
        expectedVersion: version,
        name: '默认视图',
        columnFieldKeys: ['name', 'amount', 'rating'],
        sort: { field: 'updatedAt', direction: 'desc' },
      })
      .expect(200);
    version = (viewed.body as DraftResponse).object.version;

    const permitted = await admin(
      'put',
      `${base}/object-definitions/${objectId}/permissions`,
    )
      .send({
        expectedVersion: version,
        canCreate: true,
        canRead: true,
        canUpdate: true,
        canDelete: false,
        readScope: 'OWN',
        updateScope: 'OWN',
        fields: {
          name: 'EDIT',
          amount: 'EDIT',
          rating: 'READ_ONLY',
          internal_score: 'HIDDEN',
        },
      })
      .expect(200);
    version = (permitted.body as DraftResponse).object.version;

    // A stale expected version must not publish.
    await admin('post', `${base}/object-definitions/${objectId}/publications`)
      .send({ expectedVersion: version - 1 })
      .expect(409);

    const published = await admin(
      'post',
      `${base}/object-definitions/${objectId}/publications`,
    )
      .send({ expectedVersion: version })
      .expect(201);
    const publication = published.body as PublicationResponse;
    expect(publication.number).toBe(1);
    expect(publication.sourceDraftVersion).toBe(version);

    const afterPublish = await admin(
      'get',
      `${base}/object-definitions/${objectId}`,
    ).expect(200);
    const draft = afterPublish.body as DraftResponse;
    expect(draft.object.status).toBe('ACTIVE');
    expect(draft.object.publicationNumber).toBe(1);
    expect(draft.object.hasUnpublishedChanges).toBe(false);
    // A published field's type is locked from here on.
    expect(draft.fields.map((field) => field.publishedType)).toEqual([
      'TEXT',
      'MONEY',
      'SINGLE_SELECT',
      'NUMBER',
    ]);

    // The employee now sees the object, without the hidden field.
    const employee = (method: 'get' | 'post' | 'patch', url: string) =>
      request(server)
        [method](url)
        .set('Origin', origin)
        .set('Cookie', fixture.employeeCookie);

    const navigation = await employee('get', `${base}/objects`).expect(200);
    const objects = navigation.body as NavigationResponse[];
    expect(objects).toHaveLength(1);
    expect(objects[0]).toMatchObject({
      code: 'customers',
      canCreate: true,
      canRead: true,
    });

    const schema = await employee(
      'get',
      `${base}/objects/customers/schema`,
    ).expect(200);
    const runtime = schema.body as RuntimeSchemaResponse;
    expect(runtime.fields.map((field) => field.fieldKey)).toEqual([
      'name',
      'amount',
      'rating',
    ]);
    expect(runtime.scopes).toEqual({ read: 'OWN', update: 'OWN' });

    // The published snapshot drives validation: money is normalized, a hidden
    // field cannot be forged, and a read-only field cannot be written.
    const record = await employee('post', `${base}/objects/customers/records`)
      .send({ values: { name: '验证客户', amount: '1200.5' } })
      .expect(201);
    const createdRecord = record.body as RecordResponse;
    expect(createdRecord.values.amount).toBe('1200.50');
    expect(createdRecord.recordNo).toBe('1');
    expect(createdRecord.title).toBe('验证客户');
    expect(createdRecord.ownerMemberId).toBe(fixture.employeeMemberId);

    await employee('post', `${base}/objects/customers/records`)
      .send({ values: { name: '越权', internal_score: 9 } })
      .expect(403);
    await employee('post', `${base}/objects/customers/records`)
      .send({ values: { name: '越权', rating: 'gold' } })
      .expect(403);

    // Editing the draft again must not disturb the version employees use.
    const renamed = await admin(
      'patch',
      `${base}/object-definitions/${objectId}`,
    )
      .send({ expectedVersion: version, name: '客户档案' })
      .expect(200);
    expect((renamed.body as DraftResponse).object.hasUnpublishedChanges).toBe(
      true,
    );
    expect((renamed.body as DraftResponse).object.publicationNumber).toBe(1);

    const unchanged = await employee(
      'get',
      `${base}/objects/customers/schema`,
    ).expect(200);
    const live = unchanged.body as RuntimeSchemaResponse;
    expect(live.object.name).toBe('客户资料');
    expect(live.publication.number).toBe(1);

    // Retiring a field edits the draft first, then hides it from both roles
    // without dropping stored values, including during subsequent record edits.
    version = (renamed.body as DraftResponse).object.version;
    const amountId = (renamed.body as DraftResponse).fields.find(
      (field) => field.fieldKey === 'amount',
    )!.id;
    const fieldUrl = `${base}/object-definitions/${objectId}/fields/${amountId}`;
    const retired = await admin('patch', fieldUrl)
      .send({ expectedVersion: version, status: 'INACTIVE' })
      .expect(200);
    version = (retired.body as DraftResponse).object.version;
    expect(
      (
        (await employee('get', `${base}/objects/customers/schema`).expect(200))
          .body as RuntimeSchemaResponse
      ).fields,
    ).toEqual(
      expect.arrayContaining([expect.objectContaining({ fieldKey: 'amount' })]),
    );
    await admin('post', `${base}/object-definitions/${objectId}/publications`)
      .send({ expectedVersion: version })
      .expect(201);
    for (const actor of [admin, employee]) {
      const runtime = await actor(
        'get',
        `${base}/objects/customers/schema`,
      ).expect(200);
      expect((runtime.body as RuntimeSchemaResponse).fields).not.toEqual(
        expect.arrayContaining([
          expect.objectContaining({ fieldKey: 'amount' }),
        ]),
      );
      const detail = await actor(
        'get',
        `${base}/objects/customers/records/${createdRecord.id}`,
      ).expect(200);
      expect((detail.body as RecordResponse).values).not.toHaveProperty(
        'amount',
      );
    }
    await employee(
      'patch',
      `${base}/objects/customers/records/${createdRecord.id}`,
    )
      .send({ version: createdRecord.version, values: { amount: '8.00' } })
      .expect(400);
    const retiredDraft = await admin(
      'get',
      `${base}/object-definitions/${objectId}`,
    ).expect(200);
    expect(
      (retiredDraft.body as DraftResponse).fields.find(
        (field) => field.id === amountId,
      )?.publishedType,
    ).toBe('MONEY');
    await admin('patch', fieldUrl)
      .send({ expectedVersion: version, type: 'TEXT' })
      .expect(400);
    await employee(
      'patch',
      `${base}/objects/customers/records/${createdRecord.id}`,
    )
      .send({
        version: createdRecord.version,
        values: { name: '停用期间更新' },
      })
      .expect(200);
    const stored = await adminDatabase.record.findUniqueOrThrow({
      where: { id: createdRecord.id },
    });
    expect(stored.data).toMatchObject({ amount: '1200.50' });
    const restored = await admin('patch', fieldUrl)
      .send({ expectedVersion: version, status: 'ACTIVE' })
      .expect(200);
    version = (restored.body as DraftResponse).object.version;
    await admin('post', `${base}/object-definitions/${objectId}/publications`)
      .send({ expectedVersion: version })
      .expect(201);
    const restoredRecord = await employee(
      'get',
      `${base}/objects/customers/records/${createdRecord.id}`,
    ).expect(200);
    expect((restoredRecord.body as RecordResponse).values).toMatchObject({
      amount: '1200.50',
      name: '停用期间更新',
    });
  });
});

async function provision(database: PrismaClient): Promise<Fixture> {
  const now = new Date();
  const tenant = await database.tenant.create({
    data: {
      name: '发布链路测试公司',
      code: tenantCode,
      status: 'ACTIVE',
      activatedAt: now,
    },
  });

  const [adminUser, employeeUser] = await Promise.all(
    phones.map((phone, index) =>
      database.user.create({
        data: {
          displayName: `发布测试用户 ${index + 1}`,
          phone,
          phoneVerifiedAt: now,
          passwordHash: 'not-used-by-direct-session-fixture',
          status: 'ACTIVE',
        },
      }),
    ),
  );
  const [adminMember, employeeMember] = await Promise.all([
    database.tenantMember.create({
      data: {
        tenantId: tenant.id,
        userId: adminUser.id,
        role: 'TENANT_ADMIN',
        status: 'ACTIVE',
        joinedAt: now,
      },
    }),
    database.tenantMember.create({
      data: {
        tenantId: tenant.id,
        userId: employeeUser.id,
        role: 'EMPLOYEE',
        status: 'ACTIVE',
        joinedAt: now,
      },
    }),
  ]);
  void adminMember;

  const adminToken = 'e2e-publication-admin-token';
  const employeeToken = 'e2e-publication-employee-token';
  const expiresAt = new Date(now.getTime() + 60 * 60 * 1000);
  await Promise.all([
    database.session.create({
      data: {
        userId: adminUser.id,
        tokenHash: hashSessionToken(adminToken),
        expiresAt,
      },
    }),
    database.session.create({
      data: {
        userId: employeeUser.id,
        tokenHash: hashSessionToken(employeeToken),
        expiresAt,
      },
    }),
  ]);

  return {
    tenantId: tenant.id,
    adminCookie: `crm_session=${adminToken}`,
    employeeCookie: `crm_session=${employeeToken}`,
    employeeMemberId: employeeMember.id,
    adminUserId: adminUser.id,
  };
}

async function cleanup(database: PrismaClient): Promise<void> {
  const tenants = await database.tenant.findMany({
    where: { code: tenantCode },
    select: { id: true },
  });
  const tenantIds = tenants.map(({ id }) => id);
  const users = await database.user.findMany({
    where: { phone: { in: phones } },
    select: { id: true },
  });
  const userIds = users.map(({ id }) => id);

  if (tenantIds.length > 0) {
    const where = { tenantId: { in: tenantIds } };
    await database.auditLog.deleteMany({ where });
    await database.$executeRaw`DELETE FROM record_attachments WHERE tenant_id = ANY(${tenantIds}::uuid[])`;
    await database.record.deleteMany({ where });
    await database.recordCounter.deleteMany({ where });
    await database.objectDefinition.updateMany({
      where,
      data: { activePublicationId: null },
    });
    await database.objectPublication.deleteMany({ where });
    await database.fieldPermission.deleteMany({ where });
    await database.objectPermission.deleteMany({ where });
    await database.viewDefinition.deleteMany({ where });
    await database.fieldDefinition.deleteMany({ where });
    await database.objectDefinition.deleteMany({ where });
    await database.tenantMember.deleteMany({ where });
  }
  if (userIds.length > 0) {
    await database.session.deleteMany({ where: { userId: { in: userIds } } });
    await database.user.deleteMany({ where: { id: { in: userIds } } });
  }
  if (tenantIds.length > 0) {
    await database.tenant.deleteMany({ where: { id: { in: tenantIds } } });
  }
}

function requiredEnvironment(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is required for e2e tests`);
  return value;
}
