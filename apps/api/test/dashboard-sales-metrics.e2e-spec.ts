import request from 'supertest';
import {
  useCriticalHarness,
  provisionCriticalFixture,
  publishObject,
  type CriticalFixture,
  type CriticalHarness,
} from './helpers/critical-fixture';

describe('Company-configured workbench metrics', () => {
  let h: CriticalHarness;
  let f: CriticalFixture;
  useCriticalHarness(async (harness) => {
    h = harness;
    f = await provisionCriticalFixture(h);
  });

  it('includes the final calendar day of a confirmed-order trend until an exclusive midnight boundary', async () => {
    const db = h.adminDatabase;
    const object = await publishObject(db, {
      tenantId: f.tenantA.id,
      publisherMemberId: f.admin.memberId,
      code: 'confirmed_orders',
      name: '已确认订单',
      now: new Date(),
      fields: [
        ['name', 'TEXT'],
        ['confirmed', 'BOOLEAN'],
        ['order_date', 'DATE'],
        ['amount', 'MONEY'],
      ].map(([key, type]) => ({
        key,
        label: key,
        type,
        access: 'EDIT',
        required: false,
      })),
      access: {
        canCreate: true,
        canRead: true,
        canUpdate: true,
        readScope: 'OWN',
        updateScope: 'OWN',
      },
    });
    await db.record.createMany({
      data: [
        [true, '2026-11-02', 80],
        [true, '2026-11-03', 20],
        [false, '2026-11-03', 999],
      ].map(([confirmed, day, amount], i) => ({
        tenantId: f.tenantA.id,
        objectId: object.id,
        ownerMemberId: f.employee.memberId,
        recordNo: BigInt(i + 1),
        title: '订单',
        data: { name: '订单', confirmed, order_date: day, amount },
      })),
    });
    const path = '/api/v1/workspaces/' + f.tenantA.code + '/dashboards/orders';
    const client = request(h.app.getHttpServer());
    const headers = { Cookie: f.admin.cookie, Origin: 'http://localhost:3000' };
    const settled = [{ fieldKey: 'confirmed', operator: 'EQ', value: true }];
    const configuration = {
      schemaVersion: 2,
      title: '订单趋势',
      widgets: [
        {
          id: 'orders_total',
          type: 'METRIC',
          title: '已确认开单量',
          audience: 'ALL',
          width: 'HALF',
          sortOrder: 0,
          objectCode: 'confirmed_orders',
          aggregation: 'COUNT',
          filters: [
            ...settled,
            { fieldKey: 'order_date', operator: 'DASHBOARD_PERIOD' },
          ],
        },
        {
          id: 'confirmed',
          type: 'TREND',
          title: '确认金额',
          audience: 'ALL',
          width: 'HALF',
          sortOrder: 0,
          objectCode: 'confirmed_orders',
          dateFieldKey: 'order_date',
          granularity: 'DAY',
          aggregation: 'SUM',
          valueFieldKey: 'amount',
          filters: settled,
        },
      ],
    };
    const draft = await client
      .put(path + '/configuration')
      .set(headers)
      .send({ expectedVersion: 0, configuration })
      .expect(200);
    const expectedVersion = (draft.body as { draftVersion: number })
      .draftVersion;
    const preview = (to: string) =>
      client
        .post(path + '/preview')
        .set(headers)
        .send({
          expectedVersion,
          period: { from: '2026-11-01T16:00:00.000Z', to },
        })
        .expect(201);
    await preview('2026-11-02T16:00:00.000Z').expect((res) =>
      expect(res.body).toMatchObject({
        widgets: [
          { state: 'READY', data: { value: 1 } },
          {
            state: 'READY',
            data: { items: [{ date: '2026-11-02', value: 80 }] },
          },
        ],
      }),
    );
    await preview('2026-11-03T04:00:00.000Z').expect((res) =>
      expect(res.body).toMatchObject({
        widgets: [
          { state: 'READY', data: { value: 2 } },
          {
            state: 'READY',
            data: {
              items: [
                { date: '2026-11-02', value: 80 },
                { date: '2026-11-03', value: 20 },
              ],
            },
          },
        ],
      }),
    );
    const publication = await client
      .post(path + '/publications')
      .set(headers)
      .send({ expectedVersion })
      .expect(201);
    const period = {
      from: '2026-11-03T01:00:00.000Z',
      to: '2026-11-03T04:00:00.000Z',
    };
    await client
      .get(path + '/overview')
      .set(headers)
      .query({ ...period, compare: 'previous' })
      .expect(200)
      .expect((res) =>
        expect(res.body).toMatchObject({
          widgets: [
            {
              source: { periodFields: ['order_date'], aggregation: 'COUNT' },
              data: { value: 1, previous: 1 },
            },
            { source: { money: true }, data: { items: [{ value: 20 }] } },
          ],
        }),
      );
    await client
      .get(path + '/metric-records')
      .set(headers)
      .query({
        ...period,
        publicationId: (publication.body as { id: string }).id,
        widgetId: 'orders_total',
      })
      .expect(200)
      .expect((res) =>
        expect(res.body).toEqual({
          items: [
            { id: expect.any(String) as string, title: '订单', value: null },
          ],
          hasMore: false,
          nextCursor: null,
        }),
      );
  });

  it('previews and publishes record counts across two objects using actual creation time, within each viewer’s scope', async () => {
    const root = '/api/v1/workspaces/' + f.tenantA.code;
    const path = root + '/dashboards/home';
    const client = request(h.app.getHttpServer());
    const headers = { Cookie: f.admin.cookie, Origin: 'http://localhost:3000' };
    const from = '2026-11-01T16:00:00.000Z',
      to = '2026-11-03T04:00:00.000Z';
    for (const [id, at] of [
      [f.ownedRecord.id, from],
      [f.otherRecord.id, '2026-11-03T02:00:00.000Z'],
      [f.workflowRecord.id, to],
    ]) {
      await h.adminDatabase.record.update({
        where: { id },
        data: { createdAt: new Date(at) },
      });
    }
    await h.adminDatabase.record.create({
      data: {
        tenantId: f.tenantA.id,
        objectId: f.rollbackTargetObject.id,
        ownerMemberId: f.employee.memberId,
        recordNo: 10n,
        title: '开单',
        data: { name: '开单' },
        createdAt: new Date(from),
      },
    });
    const metric = {
      type: 'METRIC',
      audience: 'ALL',
      width: 'HALF',
      sortOrder: 0,
      aggregation: 'COUNT',
      filters: [{ fieldKey: '$createdAt', operator: 'DASHBOARD_PERIOD' }],
    };
    const configuration = {
      schemaVersion: 2,
      title: '业绩',
      widgets: [
        {
          ...metric,
          id: 'new',
          title: '新增客户档案',
          objectCode: f.object.code,
        },
        {
          ...metric,
          id: 'orders',
          title: '新建开单',
          objectCode: f.rollbackTargetObject.code,
        },
        {
          ...metric,
          id: 'all',
          title: '累计',
          objectCode: f.object.code,
          filters: [],
        },
        {
          ...metric,
          id: 'trend',
          title: '新增趋势',
          objectCode: f.object.code,
          type: 'TREND',
          dateFieldKey: '$createdAt',
          granularity: 'DAY',
          filters: [],
        },
      ],
    };
    const saved = await client
      .put(path + '/configuration')
      .set(headers)
      .send({ expectedVersion: 0, configuration })
      .expect(200);
    const expectedVersion = (saved.body as { draftVersion: number })
      .draftVersion;
    const data = (value: number) => ({ state: 'READY', data: { value } });
    await client
      .post(path + '/preview')
      .set(headers)
      .send({ expectedVersion, period: { from, to } })
      .expect(201)
      .expect((res) =>
        expect(res.body).toMatchObject({
          widgets: [
            data(2),
            data(1),
            data(3),
            {
              state: 'READY',
              data: {
                items: [
                  { date: '2026-11-02', value: 1 },
                  { date: '2026-11-03', value: 1 },
                ],
              },
            },
          ],
        }),
      );
    await client
      .post(path + '/publications')
      .set(headers)
      .send({ expectedVersion })
      .expect(201);
    await client
      .patch(root + '/dashboards/defaults')
      .set(headers)
      .send({ adminDashboardCode: 'home', employeeDashboardCode: 'home' })
      .expect(200);
    const response = await client
      .get(root + '/dashboards/overview')
      .set('Cookie', f.employee.cookie)
      .query({ from, to })
      .expect(200)
      .expect((res) =>
        expect(res.body).toMatchObject({
          widgets: [
            data(1),
            data(1),
            data(2),
            {
              state: 'READY',
              data: { items: [{ date: '2026-11-02', value: 1 }] },
            },
          ],
        }),
      );
    const publicationId = (response.body as { publication: { id: string } })
      .publication.id;
    const query = { from, to, widgetId: 'new', publicationId };
    await client
      .get(path + '/metric-records')
      .set('Cookie', f.employee.cookie)
      .query(query)
      .expect(200)
      .expect((res) =>
        expect(res.body).toMatchObject({
          items: [{ id: f.ownedRecord.id, value: null }],
          hasMore: false,
        }),
      );
    await client
      .get(path + '/metric-records')
      .set('Cookie', f.tenantBAdmin.cookie)
      .query(query)
      .expect(403);
    await client
      .get(path + '/metric-records')
      .set('Cookie', f.employee.cookie)
      .query({ ...query, widgetId: 'trend' })
      .expect(404);
    await client
      .get(path + '/overview')
      .set('Cookie', f.employee.cookie)
      .query({ from, to, compare: 'previous' })
      .expect(200)
      .expect((res) => {
        const { widgets } = res.body as { widgets: Array<{ data: object }> };
        expect(widgets[0].data).toMatchObject({ value: 1, previous: 0 });
        expect(widgets[2].data).not.toHaveProperty('previous');
      });
    await client
      .get(path + '/overview')
      .set('Cookie', f.admin.cookie)
      .query({ from, to: '2026-11-02T16:00:00.000Z' })
      .expect(200)
      .expect((res) =>
        expect(res.body).toMatchObject({
          widgets: [
            data(1),
            data(1),
            data(3),
            {
              state: 'READY',
              data: { items: [{ date: '2026-11-02', value: 1 }] },
            },
          ],
        }),
      );
    await client
      .get(path + '/overview')
      .set('Cookie', f.tenantBAdmin.cookie)
      .query({ from, to })
      .expect(403);
  });

  it('pages live metric rows across tied updates without exposing another owner or hidden amounts', async () => {
    const db = h.adminDatabase;
    const object = await publishObject(db, {
      tenantId: f.tenantA.id,
      publisherMemberId: f.admin.memberId,
      code: 'paged_sales',
      name: '分页订单',
      now: new Date(),
      fields: [
        {
          key: 'stage',
          label: '订单阶段',
          type: 'SINGLE_SELECT',
          config: {
            options: [
              { key: 'draft', label: '草稿' },
              { key: 'confirmed', label: '已确认' },
              { key: 'cancelled', label: '已取消' },
            ],
          },
          required: false,
          access: 'READ_ONLY',
        },
        {
          key: 'name',
          label: '名称',
          type: 'TEXT',
          required: false,
          access: 'READ_ONLY',
        },
        {
          key: 'amount',
          label: '金额',
          type: 'MONEY',
          required: false,
          access: 'READ_ONLY',
        },
      ],
      access: {
        canCreate: false,
        canRead: true,
        canUpdate: false,
        readScope: 'OWN',
        updateScope: 'NONE',
      },
    });
    const at = new Date('2026-10-01T00:00:00.123Z');
    const record = {
      tenantId: f.tenantA.id,
      objectId: object.id,
      ownerMemberId: f.employee.memberId,
      title: '订单名称',
      createdAt: at,
      updatedAt: at,
      data: { name: '订单名称', amount: 100, stage: 'confirmed' },
    };
    await db.record.createMany({
      data: [
        ...Array.from({ length: 21 }, (_, i) => ({
          ...record,
          recordNo: BigInt(i + 1),
        })),
        {
          ...record,
          recordNo: 22n,
          updatedAt: new Date(at.getTime() - 1),
          data: { ...record.data, stage: 'draft' },
        },
        {
          ...record,
          recordNo: 23n,
          data: { name: record.title, stage: 'draft' },
        },
        { ...record, recordNo: 24n, ownerMemberId: f.otherEmployee.memberId },
        {
          ...record,
          recordNo: 25n,
          createdAt: new Date('2026-12-01T00:00:00Z'),
        },
      ],
    });
    const expected = await db.record.findMany({
      where: { objectId: object.id, recordNo: { lte: 22n } },
      orderBy: [{ updatedAt: 'desc' }, { id: 'desc' }],
      select: { id: true },
    });
    const path =
      '/api/v1/workspaces/' + f.tenantA.code + '/dashboards/sales-pages';
    const client = request(h.app.getHttpServer());
    const headers = { Cookie: f.admin.cookie, Origin: 'http://localhost:3000' };
    const configuration = {
      schemaVersion: 2,
      title: '订单分析',
      widgets: [
        {
          id: 'paid',
          title: '成交额',
          objectCode: 'paged_sales',
          type: 'METRIC',
          audience: 'ALL',
          width: 'HALF',
          sortOrder: 0,
          aggregation: 'SUM',
          valueFieldKey: 'amount',
          filters: [{ fieldKey: '$createdAt', operator: 'DASHBOARD_PERIOD' }],
        },
        {
          id: 'stages',
          title: '各阶段金额',
          objectCode: 'paged_sales',
          type: 'STATUS_DISTRIBUTION',
          audience: 'ALL',
          width: 'HALF',
          sortOrder: 1,
          aggregation: 'SUM',
          valueFieldKey: 'amount',
          groupByFieldKey: 'stage',
          optionKeys: ['draft', 'confirmed'],
          display: 'BAR',
          filters: [{ fieldKey: '$createdAt', operator: 'DASHBOARD_PERIOD' }],
        },
      ],
    };
    const draft = await client
      .put(path + '/configuration')
      .set(headers)
      .send({ expectedVersion: 0, configuration })
      .expect(200);
    const publication = await client
      .post(path + '/publications')
      .set(headers)
      .send({
        expectedVersion: (draft.body as { draftVersion: number }).draftVersion,
      })
      .expect(201);
    const query = {
      from: '2026-10-01T00:00:00Z',
      to: '2026-11-01T00:00:00Z',
      widgetId: 'paid',
      publicationId: (publication.body as { id: string }).id,
    };
    const details = (
      extra: Record<string, string>,
      cookie = f.employee.cookie,
    ) =>
      client
        .get(path + '/metric-records')
        .set('Cookie', cookie)
        .query({ ...query, ...extra });
    const first = (await details({}).expect(200)).body as {
      items: unknown[];
      nextCursor: string;
      hasMore: boolean;
    };
    const items = expected.map(({ id }) => ({
      id,
      title: record.title,
      value: '100',
    }));
    expect(first.items).toEqual(items.slice(0, 20));
    expect(first.hasMore).toBe(true);
    expect(first.nextCursor).toEqual(expect.any(String));
    const cursor = first.nextCursor;
    const group = { widgetId: 'stages', optionKey: 'confirmed' };
    const page = (await details(group).expect(200)).body as {
      nextCursor: string;
      items: unknown[];
    };
    expect(page.items).toEqual(items.slice(0, 20));
    await details({ ...group, cursor: page.nextCursor })
      .expect(200)
      .expect((res) =>
        expect(res.body).toMatchObject({
          items: items.slice(20, 21),
          hasMore: false,
        }),
      );
    await details({ ...group, optionKey: 'draft' })
      .expect(200)
      .expect((res) =>
        expect(res.body).toMatchObject({ items: items.slice(21) }),
      );
    await details({
      ...group,
      optionKey: 'draft',
      cursor: page.nextCursor,
    }).expect(400);
    await details({ widgetId: 'stages' }).expect(404);
    await details({ ...group, optionKey: 'cancelled' }).expect(404);
    await details({ optionKey: 'draft' }).expect(404);
    await db.record.create({
      data: { ...record, recordNo: 26n, updatedAt: new Date() },
    });
    await details({ cursor })
      .expect(200)
      .expect((res) =>
        expect(res.body).toEqual({
          items: items.slice(20),
          hasMore: false,
          nextCursor: null,
        }),
      );
    await details({ cursor: 'not-a-cursor' }).expect(400);
    await details({ cursor, to: '2026-10-10T00:00:00Z' }).expect(400);
    await details({ cursor }, f.otherEmployee.cookie).expect(400);
    await details({ cursor }, f.tenantBAdmin.cookie).expect(403);
    await db.record.updateMany({
      where: { id: { in: expected.slice(20).map((row) => row.id) } },
      data: { ownerMemberId: f.otherEmployee.memberId },
    });
    await details({ cursor })
      .expect(200)
      .expect((res) =>
        expect(res.body).toEqual({
          items: [],
          hasMore: false,
          nextCursor: null,
        }),
      );
    const key = { tenantId: f.tenantA.id, objectId: object.id };
    const field = await db.fieldDefinition.create({
      data: { ...key, fieldKey: 'amount', label: '金额', type: 'MONEY' },
    });
    const override = await db.memberFieldPermission.create({
      data: {
        ...key,
        fieldId: field.id,
        memberId: f.employee.memberId,
        access: 'HIDDEN',
      },
    });
    try {
      await details({ cursor }).expect(404);
      await details({}).expect(404);
      await details(group).expect(404);
    } finally {
      await db.memberFieldPermission.delete({ where: { id: override.id } });
    }
  });

  it('persists the complete dashboard order and rejects partial or employee changes', async () => {
    const client = request(h.app.getHttpServer());
    const path = `/api/v1/workspaces/${f.tenantA.code}/dashboards`;
    const headers = { Cookie: f.admin.cookie, Origin: 'http://localhost:3000' };
    for (const name of ['回款进度', '销售排名']) {
      await client.post(path).set(headers).send({ name }).expect(201);
    }
    const read = async () => {
      const list = await client.get(path).set(headers).expect(200);
      return (list.body as { code: string }[]).map((item) => item.code);
    };
    const original = await read();
    const dashboardCodes = [...original].reverse();
    const order = path + '/order';
    await client.put(order).set(headers).send({ dashboardCodes }).expect(200);
    expect(await read()).toEqual(dashboardCodes);
    await client
      .put(order)
      .set(headers)
      .send({ dashboardCodes: original.slice(1) })
      .expect(400);
    await client
      .put(order)
      .set({ ...headers, Cookie: f.employee.cookie })
      .send({ dashboardCodes: original })
      .expect(403);
    expect(await read()).toEqual(dashboardCodes);
    const events = await h.adminDatabase.auditLog.findMany({
      where: { tenantId: f.tenantA.id, action: 'dashboard.order_updated' },
      select: { actorId: true, after: true },
    });
    expect(events).toEqual([
      { actorId: f.admin.userId, after: { dashboardCodes } },
    ]);
  });
});
