import { randomUUID } from 'node:crypto';
import request from 'supertest';
import type { DuplicatePageDto } from '../src/modules/records/dto/record-duplicates.dto';
import { RecordsService } from '../src/modules/records/records.service';
import type {
  DeletedRecordsPageDto,
  RestoreResultDto,
  RestoreRecordRefDto,
} from '../src/modules/records/dto/record-recovery.dto';
import {
  closeCriticalHarness,
  createCriticalHarness,
  provisionCriticalFixture,
  publishObject,
  type CriticalFixture,
  type CriticalHarness,
} from './helpers/critical-fixture';

jest.setTimeout(180_000);

describe('tenant-scoped record recovery (HTTP + PostgreSQL)', () => {
  let h: CriticalHarness;
  let f: CriticalFixture;
  beforeAll(async () => {
    h = await createCriticalHarness();
  });
  beforeEach(async () => {
    f = await provisionCriticalFixture(h);
  });
  afterAll(async () => {
    await closeCriticalHarness(h);
  });
  const base = (tenant = f.tenantA) =>
    '/api/v1/workspaces/' + tenant.code + '/objects/leads/';
  const http = (
    method: 'get' | 'post' | 'delete' | 'patch',
    url: string,
    cookie = f.admin.cookie,
  ) =>
    request(h.app.getHttpServer())
      [method](url)
      .set('Cookie', cookie)
      .set('Origin', 'http://localhost:3000');
  const preview = async (search = '', page = 1) =>
    (
      await http('get', base() + 'deleted-records')
        .query({ search, page, limit: 100 })
        .expect(200)
    ).body as DeletedRecordsPageDto;
  const restore = (
    publicationId: string,
    items: RestoreRecordRefDto[],
    cookie = f.admin.cookie,
    tenant = f.tenantA,
  ) =>
    http('post', base(tenant) + 'deleted-records/restore', cookie).send({
      publicationId,
      items,
      reason: '撤销本次误删',
    });
  const remove = (id: string, version = 1) =>
    http('delete', base() + 'records/' + id)
      .send({ version })
      .expect(200);

  it('rechecks new links and versions before merging a reviewed duplicate into the chosen record', async () => {
    const db = h.adminDatabase;
    const path = base() + 'record-duplicates/';
    const scan = { fieldKey: 'name', page: 1, publicationNumber: 1 };
    const read = async () =>
      (
        await http('post', path + 'scan')
          .send(scan)
          .expect(200)
      ).body as DuplicatePageDto;
    await http('post', path + 'scan', f.employee.cookie)
      .send(scan)
      .expect(403);
    await http('post', path + 'scan')
      .send({ ...scan, fieldKey: 'secret' })
      .expect(400);
    expect((await read()).items).toHaveLength(0);
    await db.record.update({
      where: { id: f.otherRecord.id },
      data: {
        title: '员工自己的线索',
        data: {
          name: '员工自己的线索',
          secret: '需保留的备注',
          retired: '未发布的值不计入差异',
        },
      },
    });
    const { items, publicationId } = await read();
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({
      differenceCount: 2,
      first: { ownerMemberId: f.employee.memberId, inPublicPool: false },
      other: {
        ownerMemberId: f.otherEmployee.memberId,
        inPublicPool: false,
        blockers: [],
      },
    });
    expect(JSON.stringify(items)).not.toContain('需保留的备注');
    const keep = { recordId: f.ownedRecord.id, version: 1 };
    const duplicate = { recordId: f.otherRecord.id, version: 1 };
    const input = {
      keep,
      duplicate,
      publicationId,
      fieldKey: 'name',
      takeFields: ['secret'],
      reason: '已核对相同客户',
    };
    const merge = () => http('post', path + 'merge');
    await http('post', path + 'merge', f.employee.cookie)
      .send(input)
      .expect(403);
    await merge()
      .send({ ...input, duplicate: keep })
      .expect(400);
    await merge()
      .send({ ...input, publicationId: randomUUID() })
      .expect(409);
    await merge()
      .send({ ...input, keep: { ...keep, version: 2 } })
      .expect(409);
    await merge()
      .send({ ...input, takeFields: ['unpublished'] })
      .expect(400);
    const task = await db.recordFollowUp.create({
      data: {
        recordId: duplicate.recordId,
        tenantId: f.tenantA.id,
        assigneeMemberId: f.otherEmployee.memberId,
        title: '确认资料',
        dueAt: new Date(),
      },
    });
    await merge().send(input).expect(409);
    expect((await read()).items[0].other.blockers).toContain('跟进待办');
    expect((await preview()).items).toHaveLength(0);
    expect(
      await db.record.findUnique({ where: { id: keep.recordId } }),
    ).toMatchObject({ version: 1, data: { secret: 'hidden-owned' } });
    // A linked record can be kept. Its own business and owner never move.
    const reverse = {
      ...input,
      duplicate: keep,
      keep: duplicate,
      takeFields: ['reviewCode'],
    };
    const responses = await Promise.all([
      merge().send(reverse),
      merge().send(reverse),
    ]);
    expect(responses.filter((r) => r.status === 200)).toHaveLength(1);
    expect(responses.every((r) => [200, 404, 409].includes(r.status))).toBe(
      true,
    );
    expect(
      await db.record.findUnique({ where: { id: duplicate.recordId } }),
    ).toMatchObject({
      version: 2,
      ownerMemberId: f.otherEmployee.memberId,
      data: { secret: '需保留的备注', reviewCode: 'initial-review-code' },
    });
    expect(
      await db.recordFollowUp.findUnique({ where: { id: task.id } }),
    ).toMatchObject({ recordId: duplicate.recordId });
    const audit = await db.auditLog.findMany({
      where: {
        tenantId: f.tenantA.id,
        action: 'record.merged',
        resourceId: duplicate.recordId,
      },
      select: { after: true },
    });
    expect(audit).toHaveLength(1);
    expect(audit[0].after).toMatchObject({
      recordNo: '2',
      duplicateNo: '1',
      fieldKey: 'name',
      matchFieldLabel: '姓名',
      takeFields: ['reviewCode'],
      takeFieldLabels: ['审核编号'],
    });
    expect(JSON.stringify(audit)).not.toContain('initial-review-code');
    expect((await read()).items).toHaveLength(0);
    const deleted = (await preview()).items[0];
    expect(deleted.recordId).toBe(keep.recordId);
    expect(deleted.deletionId).toBeTruthy();
    const result = await restore(publicationId, [
      {
        recordId: keep.recordId,
        version: deleted.version,
        deletionId: deleted.deletionId!,
      },
    ]).expect(200);
    expect(result.body).toMatchObject({ restored: 1 });
  });

  it('blocks a duplicate whose ownership expired between review and merge', async () => {
    const db = h.adminDatabase;
    await db.objectDefinition.update({
      where: { id: f.object.id },
      data: { poolEnabled: true },
    });
    await db.record.update({
      where: { id: f.otherRecord.id },
      data: { data: { name: '员工自己的线索' } },
    });
    const path = base() + 'record-duplicates/';
    const read = async () =>
      (
        await http('post', path + 'scan')
          .send({ fieldKey: 'name', page: 1, publicationNumber: 1 })
          .expect(200)
      ).body as DuplicatePageDto;
    const { items, publicationId } = await read();
    expect(items[0].other.blockers).toEqual([]);
    await db.record.update({
      where: { id: f.otherRecord.id },
      data: { ownershipExpiresAt: new Date(Date.now() - 1000) },
    });
    await http('post', path + 'merge')
      .send({
        fieldKey: 'name',
        publicationId,
        keep: { recordId: f.ownedRecord.id, version: 1 },
        duplicate: { recordId: f.otherRecord.id, version: 1 },
        takeFields: [],
        reason: '已核实',
      })
      .expect(409);
    expect((await read()).items[0].other.blockers).toContain('归属期限已到');
    expect((await preview()).items).toHaveLength(0);
  });

  it('compares exact public pool money values and prevents overwriting tags with an empty selection', async () => {
    const db = h.adminDatabase;
    const tenantId = f.tenantA.id;
    const quotes = await publishObject(db, {
      tenantId,
      publisherMemberId: f.admin.memberId,
      code: 'quotes',
      name: '报价',
      fields: [
        {
          key: 'name',
          label: '名称',
          type: 'TEXT',
          required: true,
          access: 'EDIT',
        },
        {
          key: 'amount',
          label: '金额',
          type: 'MONEY',
          required: false,
          access: 'EDIT',
        },
        {
          key: 'tags',
          label: '标签',
          type: 'MULTI_SELECT',
          config: { options: [{ key: 'a', label: '甲', isActive: true }] },
          required: false,
          access: 'EDIT',
        },
      ],
      access: {
        canCreate: true,
        canRead: true,
        canUpdate: true,
        readScope: 'ALL',
        updateScope: 'ALL',
      },
      now: new Date(),
    });
    await db.objectDefinition.update({
      where: { id: quotes.id },
      data: { poolEnabled: true },
    });
    // Keep legacy JSON numbers outside JavaScript's safe integer range.
    await db.$executeRaw`
      INSERT INTO records(tenant_id, object_id, record_no, title, data, in_public_pool, updated_at)
      SELECT ${tenantId}::uuid, ${quotes.id}::uuid, n, '续约',
             jsonb_build_object('name', '续约', 'amount', amount, 'tags',
               CASE WHEN n = 3 THEN '[]'::jsonb ELSE '["a"]'::jsonb END), n = 1, now()
      FROM (VALUES (1, '9007199254740993'::jsonb),
                   (2, '"9007199254740993.00"'::jsonb),
                   (3, '9007199254740992'::jsonb)) AS quotes(n, amount)`;
    const path = `/api/v1/workspaces/${f.tenantA.code}/objects/quotes/record-duplicates/`;
    const { items, publicationId } = (
      await http('post', path + 'scan')
        .send({ fieldKey: 'name', page: 1, publicationNumber: 1 })
        .expect(200)
    ).body as DuplicatePageDto;
    expect(items.map((pair) => pair.differenceCount)).toEqual([0, 2]);
    expect(items[0].first).toMatchObject({
      ownerMemberId: null,
      inPublicPool: true,
    });
    await http('post', path + 'merge')
      .send({
        fieldKey: 'name',
        publicationId,
        keep: { recordId: items[1].first.recordId, version: 1 },
        duplicate: { recordId: items[1].other.recordId, version: 1 },
        takeFields: ['tags'],
        reason: '已确认',
      })
      .expect(400);
  });

  it('blocks both directions when one side has a file and the other has a call', async () => {
    const db = h.adminDatabase;
    const tenant = f.tenantA.id;
    const first = f.ownedRecord.id;
    const other = f.otherRecord.id;
    const path = base() + 'record-duplicates/';
    await db.record.update({
      where: { id: other },
      data: { data: { name: '员工自己的线索' } },
    });
    const call = await db.telephonyCall.create({
      data: {
        tenantId: tenant,
        actorMemberId: f.otherEmployee.memberId,
        requestId: randomUUID(),
        objectId: f.object.id,
        objectCode: f.object.code,
        recordId: other,
        fieldKey: 'phone',
        mode: 'MOCK',
        status: 'ENDED',
        seatId: 'synthetic',
        callerPhone: '13900000001',
        calleePhone: '13900000002',
      },
    });
    const file = randomUUID();
    try {
      await db.$executeRaw`INSERT INTO record_attachments (id,tenant_id,record_id,filename,byte_size,content,created_by_member_id) VALUES (${file}::uuid,${tenant}::uuid,${first}::uuid,'example.txt',3,'abc',${f.employee.memberId}::uuid)`;
      const { publicationId, items } = (
        await http('post', path + 'scan')
          .send({ fieldKey: 'name', page: 1, publicationNumber: 1 })
          .expect(200)
      ).body as DuplicatePageDto;
      expect(items[0].first.blockers).toContain('附件');
      expect(items[0].other.blockers).toContain('通话');
      for (const [keep, drop] of [
        [first, other],
        [other, first],
      ]) {
        await http('post', path + 'merge')
          .send({
            publicationId,
            fieldKey: 'name',
            keep: { recordId: keep, version: 1 },
            duplicate: { recordId: drop, version: 1 },
            takeFields: [],
            reason: '同名复核',
          })
          .expect(409);
      }
      expect((await preview()).items).toHaveLength(0);
    } finally {
      await db.$executeRaw`DELETE FROM record_attachments WHERE id=${file}::uuid`;
      await db.telephonyCall.delete({ where: { id: call.id } });
    }
  });

  it('only restores an exact deletion once, preserving tasks, links and original files', async () => {
    const db = h.adminDatabase;
    const tenantId = f.tenantA.id;
    const id = f.ownedRecord.id;
    const other = f.otherRecord.id;
    try {
      await db.recordFollowUp.create({
        data: {
          tenantId,
          recordId: id,
          assigneeMemberId: f.employee.memberId,
          title: '回访',
          dueAt: new Date(),
        },
      });
      await db.$executeRaw`INSERT INTO record_relations (id,tenant_id,source_record_id,target_record_id) VALUES (${randomUUID()}::uuid,${tenantId}::uuid,${id}::uuid,${other}::uuid)`;
      await db.$executeRaw`INSERT INTO record_attachments (id,tenant_id,record_id,filename,byte_size,content,created_by_member_id) VALUES (${randomUUID()}::uuid,${tenantId}::uuid,${id}::uuid,'test.txt',3,'abc',${f.employee.memberId}::uuid)`;
      await remove(id);
      await http('get', base() + 'deleted-records', f.employee.cookie).expect(
        403,
      );
      const { items, publicationId } = await preview();
      expect(items).toHaveLength(1);
      const row = items[0];
      expect(row).toMatchObject({
        recordId: id,
        version: 2,
        attachments: 1,
        openFollowUps: 1,
        relations: 1,
        conflict: null,
      });
      const ref = { recordId: id, version: 2, deletionId: row.deletionId! };
      await restore(publicationId, [ref], f.employee.cookie).expect(403);
      await restore(publicationId, [ref, ref]).expect(400);
      const foreign = await restore(
        publicationId,
        [ref],
        f.tenantBAdmin.cookie,
        f.tenantB,
      ).expect(200);
      expect(foreign.body).toMatchObject({ restored: 0, skipped: 1 });
      expect(
        (await restore(randomUUID(), [ref]).expect(200)).body,
      ).toMatchObject({ conflicts: 1 });
      expect(
        (
          await restore(publicationId, [
            { ...ref, deletionId: randomUUID() },
          ]).expect(200)
        ).body,
      ).toMatchObject({ conflicts: 1 });
      // A file can disappear after preview. Never restore a dangling reference.
      const missing = randomUUID();
      await db.$executeRaw`INSERT INTO record_attachments (id,tenant_id,record_id,filename,byte_size,storage_key,created_by_member_id) VALUES (${missing}::uuid,${tenantId}::uuid,${id}::uuid,'missing.txt',3,${tenantId + '/' + missing},${f.employee.memberId}::uuid)`;
      expect(
        (await restore(publicationId, [ref]).expect(200)).body,
      ).toMatchObject({
        restored: 0,
        conflicts: 1,
        items: [{ message: '附件原件缺失或大小不符' }],
      });
      await db.$executeRaw`DELETE FROM record_attachments WHERE tenant_id=${tenantId}::uuid AND id=${missing}::uuid`;
      const pair = await Promise.all([
        restore(publicationId, [ref]).expect(200),
        restore(publicationId, [ref]).expect(200),
      ]);
      expect(
        pair.map((x) => (x.body as RestoreResultDto).restored).sort(),
      ).toEqual([0, 1]);
      await http('get', base() + 'records/' + id, f.employee.cookie).expect(
        200,
      );
      expect(
        await db.auditLog.count({
          where: { tenantId, action: 'record.restored', resourceId: id },
        }),
      ).toBe(1);
      await remove(id, 3);
      expect(
        (await restore(publicationId, [ref]).expect(200)).body,
      ).toMatchObject({ conflicts: 1 });
      expect((await preview()).items[0]).toMatchObject({
        version: 4,
        attachments: 1,
        openFollowUps: 1,
        relations: 1,
      });
    } finally {
      await db.$executeRaw`DELETE FROM record_relations WHERE tenant_id=${tenantId}::uuid`;
      await db.$executeRaw`DELETE FROM record_attachments WHERE tenant_id=${tenantId}::uuid`;
    }
  });

  it('shows the deletion history after handover but rejects the changed record', async () => {
    const id = f.ownedRecord.id;
    await remove(id);
    const { items, publicationId } = await preview();
    const deletionId = items[0].deletionId!;
    await http(
      'post',
      `/api/v1/workspaces/${f.tenantA.code}/members/${f.employee.memberId}/offboarding`,
    )
      .send({ recipientMemberId: f.admin.memberId })
      .expect(201);
    const [changed] = (await preview()).items;
    expect(changed).toMatchObject({
      ownerName: 'Critical Employee',
      deletedBy: 'Critical Admin',
      deletionId: null,
      conflict: '记录已变更或缺少匹配的删除审计',
    });
    // Neither the old reference nor a forged reference with the new version works.
    for (const version of [items[0].version, changed.version]) {
      const res = await restore(publicationId, [
        { recordId: id, version, deletionId },
      ]).expect(200);
      expect(res.body).toMatchObject({ restored: 0, conflicts: 1 });
    }
    const transferred = await h.adminDatabase.record.findUniqueOrThrow({
      where: { id },
    });
    expect(transferred.ownerMemberId).toBe(f.admin.memberId);
    expect(transferred.deletedAt).toBeInstanceOf(Date);
  });

  it.each(['valid', 'lost', 'permanent'] as const)(
    'rechecks protected ownership on restore with %s evidence',
    async (scenario) => {
      const db = h.adminDatabase;
      const tenantId = f.tenantA.id;
      const id = f.ownedRecord.id;
      const source = f.rollbackRecord.id;
      const link = randomUUID();
      const permanent = scenario === 'permanent';
      await db.objectDefinition.update({
        where: { id: f.object.id },
        data: {
          poolEnabled: true,
          poolLifecycleEnabled: true,
          poolProtectionRules: permanent
            ? []
            : [
                {
                  sourceObjectCode: f.rollbackObject.code,
                  statusKeys: ['open'],
                },
              ],
        },
      });
      try {
        if (permanent) {
          await db.record.update({
            where: { id },
            data: { poolStage: 'PROTECTED', poolProtectedAt: new Date() },
          });
        } else {
          await h.runtimeDatabase.$transaction(async (tx) => {
            await tx.$queryRaw`SELECT set_config('app.user_id',${f.admin.userId},true), set_config('app.tenant_id',${tenantId},true)`;
            await tx.$executeRaw`INSERT INTO record_relations(id,tenant_id,source_record_id,target_record_id)
              VALUES (${link}::uuid,${tenantId}::uuid,${source}::uuid,${id}::uuid)`;
          });
        }
        const before = await db.record.findUniqueOrThrow({ where: { id } });
        expect(before).toMatchObject({
          poolStage: 'PROTECTED',
          protectionNeedsReview: false,
        });
        await remove(id, before.version);
        const { items, publicationId } = await preview();
        if (scenario === 'lost') {
          await http(
            'delete',
            `/api/v1/workspaces/${f.tenantA.code}/objects/deals/records/${source}`,
          )
            .send({ version: f.rollbackRecord.version })
            .expect(200);
        }
        const { version, deletionId } = items[0];
        const result = await restore(publicationId, [
          { recordId: id, version, deletionId: deletionId! },
        ]).expect(200);
        expect(result.body).toMatchObject({ restored: 1, conflicts: 0 });
        expect(await db.record.findUnique({ where: { id } })).toMatchObject({
          deletedAt: null,
          ownerMemberId: before.ownerMemberId,
          poolStage: 'PROTECTED',
          ownershipExpiresAt: null,
          protectionNeedsReview: scenario === 'lost',
        });
        const review = await db.auditLog.count({
          where: {
            tenantId,
            resourceId: id,
            action: 'record.pool_protection_changed',
            after: { path: ['protectionNeedsReview'], equals: true },
          },
        });
        expect(review).toBe(scenario === 'lost' ? 1 : 0);
      } finally {
        await db.$executeRaw`DELETE FROM record_relations WHERE tenant_id=${tenantId}::uuid AND id=${link}::uuid`;
      }
    },
  );

  it('isolates a restoration which would re-protect another record', async () => {
    const db = h.adminDatabase;
    const tenantId = f.tenantA.id;
    const evidence = f.ownedRecord.id,
      plain = f.otherRecord.id,
      customer = f.rollbackRecord.id;
    const link = randomUUID();
    try {
      await db.$executeRaw`INSERT INTO record_relations(id,tenant_id,source_record_id,target_record_id) VALUES (${link}::uuid,${tenantId}::uuid,${evidence}::uuid,${customer}::uuid)`;
      await remove(evidence);
      await remove(plain);
      const { items, publicationId } = await preview();
      // A different object's protection rules can change after preview.
      await db.objectDefinition.update({
        where: { id: f.rollbackObject.id },
        data: {
          poolEnabled: true,
          poolLifecycleEnabled: true,
          poolProtectionRules: [
            { sourceObjectCode: 'leads', statusKeys: ['new'] },
          ],
        },
      });
      const before = await db.record.findUniqueOrThrow({
        where: { id: customer },
      });
      const refs = items.map(({ recordId, deletionId, version }) => ({
        recordId,
        deletionId: deletionId!,
        version,
      }));
      const result = await restore(publicationId, refs).expect(200);
      expect(result.body).toMatchObject({ restored: 1, conflicts: 1 });
      expect((await preview()).items).toMatchObject([
        {
          recordId: evidence,
          conflict: '恢复可能改变关联记录的公海保护，需人工核对',
        },
      ]);
      expect(
        await db.record.findUniqueOrThrow({ where: { id: customer } }),
      ).toEqual(before);
      expect(
        await db.auditLog.count({
          where: { tenantId, action: 'record.restored', resourceId: evidence },
        }),
      ).toBe(0);
    } finally {
      await db.$executeRaw`DELETE FROM record_relations WHERE tenant_id=${tenantId}::uuid AND id=${link}::uuid`;
    }
  });

  it('reconciles every selected record, unrelated writes and retries across tenants', async () => {
    const size = process.env.CRM_RECOVERY_DRILL === '1' ? 3000 : 5;
    const db = h.adminDatabase;
    const tenantId = f.tenantA.id;
    const objectId = f.object.id;
    const ids = Array.from({ length: size }, () => randomUUID());
    await db.record.createMany({
      data: ids.map((id, i) => ({
        id,
        tenantId,
        objectId,
        ownerMemberId: f.employee.memberId,
        recordNo: BigInt(4 + i),
        title: '演练-' + i,
        data: { name: '演练-' + i },
        statusKey: 'new',
      })),
    });
    await db.recordCounter.updateMany({
      where: { tenantId, objectId },
      data: { nextRecordNo: { increment: size } },
    });
    const context = {
      tenantId,
      tenantCode: f.tenantA.code,
      userId: f.admin.userId,
      memberId: f.admin.memberId,
      role: 'TENANT_ADMIN' as const,
    };
    const service = h.app.get(RecordsService);
    const { id: sessionId } = await db.session.findFirstOrThrow({
      where: { userId: f.admin.userId },
    });
    const orders = await publishObject(db, {
      tenantId: f.tenantB.id,
      publisherMemberId: f.tenantBAdmin.memberId,
      code: 'orders',
      name: '订单',
      fields: [
        {
          key: 'name',
          label: '订单名称',
          type: 'TEXT',
          required: true,
          access: 'EDIT',
        },
      ],
      access: {
        canCreate: true,
        canRead: true,
        canUpdate: true,
        readScope: 'ALL',
        updateScope: 'ALL',
      },
      now: new Date(),
    });
    await db.recordCounter.create({
      data: { tenantId: f.tenantB.id, objectId: orders.id, nextRecordNo: 1n },
    });
    for (let i = 0; i < size; i += 4) {
      await Promise.all(
        ids
          .slice(i, i + 4)
          .map((id) =>
            service.remove(
              context,
              'leads',
              id,
              { version: 1 },
              { requestId: 'drill-' + id, sessionId },
            ),
          ),
      );
    }
    await remove(f.otherRecord.id);
    const batches: RestoreRecordRefDto[][] = [];
    let publicationId = '';
    for (let n = 1; n <= Math.ceil(size / 100); n++) {
      const page = await preview('演练-', n);
      publicationId = page.publicationId;
      expect(page.total).toBe(size);
      batches.push(
        page.items.map(({ recordId, deletionId, version }) => ({
          recordId,
          deletionId: deletionId!,
          version,
        })),
      );
    }
    expect(new Set(batches.flat().map((i) => i.recordId))).toEqual(
      new Set(ids),
    );
    const changed = ids[0];
    await db.record.update({
      where: { id: changed },
      data: { version: { increment: 1 }, ownerMemberId: f.admin.memberId },
    });
    await http('patch', base() + 'records/' + f.ownedRecord.id)
      .send({ version: 1, values: { name: '正常跟进' } })
      .expect(200);
    const started = Date.now();
    const run = async () => {
      const totals = { restored: 0, skipped: 0, conflicts: 0 };
      for (const batch of batches) {
        const result = (await restore(publicationId, batch).expect(200))
          .body as RestoreResultDto;
        expect(result.items).toHaveLength(batch.length);
        totals.restored += result.restored;
        totals.skipped += result.skipped;
        totals.conflicts += result.conflicts;
      }
      return totals;
    };
    const [result, created] = await Promise.all([
      run(),
      http(
        'post',
        '/api/v1/workspaces/' + f.tenantB.code + '/objects/orders/records',
        f.tenantBAdmin.cookie,
      )
        .send({ values: { name: 'B-新订单' } })
        .expect(201),
    ]);
    expect(result).toEqual({ restored: size - 1, skipped: 0, conflicts: 1 });
    if (size === 3000)
      console.log({
        size,
        batches: batches.length,
        restoreMs: Date.now() - started,
        ...result,
      });
    expect(await run()).toEqual({
      restored: 0,
      skipped: size - 1,
      conflicts: 1,
    });
    const remaining = await db.record.findMany({
      where: { tenantId, deletedAt: { not: null } },
      select: { id: true },
    });
    expect(new Set(remaining.map((r) => r.id))).toEqual(
      new Set([f.otherRecord.id, changed]),
    );
    expect(
      await db.record.count({
        where: { tenantId, objectId, version: 3, deletedAt: null },
      }),
    ).toBe(size - 1);
    expect(
      await db.record.findUnique({ where: { id: f.ownedRecord.id } }),
    ).toMatchObject({ title: '正常跟进' });
    expect(
      await db.record.findUnique({
        where: { id: (created.body as { id: string }).id },
      }),
    ).toMatchObject({
      tenantId: f.tenantB.id,
      objectId: orders.id,
      title: 'B-新订单',
      version: 1,
    });
    expect(
      await db.auditLog.count({
        where: { tenantId, action: 'record.restored', reason: '撤销本次误删' },
      }),
    ).toBe(size - 1);
    expect(
      await db.auditLog.count({
        where: { tenantId, action: 'record.deleted' },
      }),
    ).toBe(size + 1);
    expect(
      await db.recordTransitionHistory.count({ where: { tenantId } }),
    ).toBe(0);
    expect(
      await db.recordAutomationExecution.count({ where: { tenantId } }),
    ).toBe(0);
  });
});
