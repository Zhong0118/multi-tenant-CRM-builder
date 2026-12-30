import { DatabaseService } from '../src/infrastructure/database/database.service';
import { BackgroundJobsService } from '../src/modules/background-jobs/background-jobs.service';
import { offlineHandlers } from '../src/modules/files/file-parse';
import { parseFiles } from './helpers/parse-files';
import request from 'supertest';
import sharp from 'sharp';
import type { AttachmentDto } from '../src/modules/attachments/attachments.dto';
import type { ObjectDraftResponseDto } from '../src/modules/objects/dto/object.dto';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AuditService } from '../src/modules/audit/audit.service';
import type {
  FileDetailDto,
  FileItemDto,
  FilesPageDto,
} from '../src/modules/files/files.dto';
import {
  createCriticalHarness,
  provisionCriticalFixture,
  closeCriticalHarness,
  type CriticalHarness,
  type CriticalFixture,
  type CriticalActor,
} from './helpers/critical-fixture';

describe('workspace files', () => {
  let h: CriticalHarness, f: CriticalFixture, disk: string;
  const previousRoot = process.env.ATTACHMENTS_STORAGE_DIR;
  const previousText = process.env.FILE_TEXT_ENABLED;
  const base = () => `/api/v1/workspaces/${f.tenantA.code}`;
  const center = () => base() + '/files';
  function call(
    method: 'get' | 'post' | 'put' | 'delete',
    actor: CriticalActor,
    path: string,
  ) {
    return request(h.app.getHttpServer())
      [method](path)
      .set('Origin', 'http://localhost:3000')
      .set('Cookie', actor.cookie);
  }
  function upload(
    actor: CriticalActor,
    scope: string,
    extra: Record<string, string> = {},
  ) {
    let r = call('post', actor, center()).field('scope', scope);
    for (const [key, value] of Object.entries(extra)) r = r.field(key, value);
    return r.attach('file', Buffer.from('first'), 'policy.md');
  }
  const detail = async (actor: CriticalActor, id: string) =>
    (await call('get', actor, center() + '/' + id).expect(200))
      .body as FileDetailDto;
  const page = async (actor: CriticalActor, query = '', path = center()) =>
    (await call('get', actor, path + query).expect(200)).body as FilesPageDto;
  const versionPath = (file: FileItemDto, path = center()) =>
    `${path}/${file.id}/versions/${file.versionId}`;
  const collect = (actor: CriticalActor, version: string, category: string) =>
    call('put', actor, version + '/knowledge').send({ category });
  const company = '?library=COMPANY';
  const personal = '?library=PERSONAL';
  const emptyLibrary = { total: 0, items: [], categories: [] };
  // Query without application filters to check the runtime role's RLS as well.
  const storedCategories = (actor: CriticalActor, tenantId: string) =>
    h.runtimeDatabase.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT set_config('app.tenant_id',${tenantId},true),set_config('app.user_id',${actor.userId},true)`;
      return tx.$queryRaw`SELECT category FROM file_knowledge_entries ORDER BY category`;
    });
  const absent = async (actor: CriticalActor, id: string, path = center()) => {
    for (const suffix of ['', '/download'])
      await call('get', actor, path + '/' + id + suffix).expect(404);
    await call('delete', actor, path + '/' + id).expect(404);
  };
  const group = () =>
    call('post', f.admin, base() + '/member-groups')
      .send({
        name: 'Files group',
        leaderMemberId: f.employee.memberId,
        memberIds: [f.employee.memberId, f.otherEmployee.memberId],
      })
      .expect(201);
  beforeAll(async () => {
    h = await createCriticalHarness();
  });
  beforeEach(async () => {
    process.env.FILE_TEXT_ENABLED = 'true';
    delete process.env.ATTACHMENTS_STORAGE_DIR;
    disk = await mkdtemp(join(tmpdir(), 'crm-files-'));
    f = await provisionCriticalFixture(h);
  });
  afterEach(async () => {
    jest.restoreAllMocks();
    if (previousText === undefined) delete process.env.FILE_TEXT_ENABLED;
    else process.env.FILE_TEXT_ENABLED = previousText;
    if (previousRoot === undefined) delete process.env.ATTACHMENTS_STORAGE_DIR;
    else process.env.ATTACHMENTS_STORAGE_DIR = previousRoot;
    await rm(disk, { recursive: true, force: true });
    const db = h.adminDatabase;
    const tenants = [f.tenantA.id, f.tenantB.id];
    await db.$executeRaw`UPDATE workspace_files SET current_version_id=NULL WHERE tenant_id=ANY(${tenants}::uuid[])`;
    await db.$executeRaw`DELETE FROM workspace_file_versions WHERE tenant_id=ANY(${tenants}::uuid[])`;
    await db.$executeRaw`DELETE FROM workspace_files WHERE tenant_id=ANY(${tenants}::uuid[])`;
    await db.$executeRaw`DELETE FROM record_attachments WHERE tenant_id=${f.tenantA.id}::uuid`;
    await db.memberFieldPermission.deleteMany({
      where: { tenantId: f.tenantA.id },
    });
  });
  afterAll(async () => {
    await closeCriticalHarness(h);
  });

  const sheet = Buffer.from('名称,编号\n𠮷📎,首行\n合同,ABC-2026');
  async function uploadSheet(attachment = false) {
    const { employee, object, ownedRecord } = f;
    if (attachment) {
      const url =
        base() +
        '/objects/' +
        object.code +
        '/records/' +
        ownedRecord.id +
        '/attachments';
      const { id } = (
        await call('post', employee, url)
          .attach('file', sheet, 'data.csv')
          .expect(201)
      ).body as AttachmentDto;
      return detail(employee, id);
    }
    return (
      await call('post', employee, center())
        .field('scope', 'PERSONAL')
        .attach('file', sheet, 'data.csv')
        .expect(201)
    ).body as FileItemDto;
  }
  it.each([false, true])(
    'downloads before parsing, indexes verified row coordinates, preserves a good index after failed retry (record=%s)',
    async (record) => {
      process.env.ATTACHMENTS_STORAGE_DIR = disk;
      const file = await uploadSheet(record);
      expect(file).toMatchObject({ parseStatus: 'PENDING', parseQueued: true });
      const version = versionPath(file);
      const download = center() + '/' + file.id + '/download';
      expect(
        (await call('get', f.employee, download).expect(200)).body,
      ).toEqual(sheet);
      await call('get', f.employee, version + '/text').expect(404);
      process.env.FILE_TEXT_ENABLED = 'false';
      expect(await parseFiles(h)).toBe(0);
      process.env.FILE_TEXT_ENABLED = 'true';
      expect(await parseFiles(h)).toBe(1);
      expect(await detail(f.employee, file.id)).toMatchObject({
        parseStatus: 'READY',
        parseQueued: false,
        parserRevision: 'office-1',
      });
      expect((await page(f.employee, personal)).total).toBe(0);
      const literal = (await page(f.employee, '?q=ABC-2026')).items[0]
        .searchHit;
      expect(literal?.location).toMatchObject({ row: 3 });
      await collect(f.employee, version, '合同').expect(204);
      const find = async () =>
        (await page(f.employee, personal + '&q=ABC-2026')).items[0];
      const hit = (await find()).searchHit!;
      expect(hit.location).toMatchObject({ row: 3, headerRow: 1 });
      expect(literal).toMatchObject({
        start: hit.start,
        end: hit.end,
        location: hit.location,
        paragraph: hit.paragraph,
      });
      const { text } = (
        await call('get', f.employee, version + '/text').expect(200)
      ).body as { text: string };
      expect(Array.from(text).slice(hit.start, hit.end).join('')).toBe(
        'ABC-2026',
      );
      const path = process.env.ATTACHMENTS_STORAGE_DIR;
      process.env.ATTACHMENTS_STORAGE_DIR = join(disk, 'missing');
      await call('post', f.employee, version + '/parse').expect(200);
      await parseFiles(h);
      process.env.ATTACHMENTS_STORAGE_DIR = path;
      const retained = await detail(f.employee, file.id);
      expect(retained.parseStatus).toBe('READY');
      expect(retained.parseError).toContain('原件');
      expect((await find()).searchHit).toEqual(hit);
      expect(
        (await call('get', f.employee, download).expect(200)).body,
      ).toEqual(sheet);
    },
  );
  it.each([false, true])(
    'backfills legacy unsupported data only at an authorized request (record=%s)',
    async (record) => {
      process.env.FILE_TEXT_ENABLED = 'false';
      const file = await uploadSheet(record);
      expect(
        await h.adminDatabase.backgroundJob.count({
          where: { sourceId: file.versionId },
        }),
      ).toBe(0);
      expect(await parseFiles(h)).toBe(0);
      const where = { id: file.versionId };
      const data = { parseStatus: 'UNSUPPORTED' };
      if (record)
        await h.adminDatabase.recordAttachment.update({ where, data });
      else await h.adminDatabase.workspaceFileVersion.update({ where, data });
      process.env.FILE_TEXT_ENABLED = 'true';
      const url = versionPath(file) + '/parse';
      await call('post', f.otherEmployee, url).expect(404);
      await Promise.all(
        [1, 2].map(() => call('post', f.employee, url).expect(200)),
      );
      expect(await parseFiles(h)).toBe(1);
      expect((await detail(f.employee, file.id)).parseStatus).toBe('READY');
      expect(await page(f.employee, personal)).toMatchObject(emptyLibrary);
    },
  );
  it.each(['cancel', 'delete', 'transfer', 'lease'])(
    'fences late parse writes after %s',
    async (change) => {
      const file = await uploadSheet(change === 'transfer');
      const jobs = new BackgroundJobsService(h.app.get(DatabaseService));
      const claim = (await jobs.claim(['FILE_PARSE']))!;
      const handler = offlineHandlers().FILE_PARSE;
      if (!handler || typeof handler === 'function') throw Error();
      const run = await jobs.prepare(claim, handler.prepare);
      const parsing = run!(new AbortController().signal);
      if (change === 'cancel')
        expect(await jobs.requestCancel(claim, claim.jobId)).toBe(true);
      if (change === 'delete')
        await call('delete', f.employee, center() + '/' + file.id).expect(204);
      if (change === 'transfer')
        await h.adminDatabase.record.update({
          where: { id: f.ownedRecord.id },
          data: { ownerMemberId: f.otherEmployee.memberId },
        });
      if (change === 'lease')
        await h.adminDatabase.backgroundJob.update({
          where: { id: claim.jobId },
          data: { leaseUntil: new Date(0) },
        });
      const result = await parsing;
      if (result.action !== 'complete') throw Error();
      const commit = jobs.complete(claim, result.commit);
      if (change === 'cancel' || change === 'lease')
        expect(await commit).toBe(false);
      else await expect(commit).rejects.toMatchObject({ status: 404 });
      const where = { id: file.versionId };
      const row =
        change === 'transfer'
          ? await h.adminDatabase.recordAttachment.findUnique({ where })
          : await h.adminDatabase.workspaceFileVersion.findUnique({ where });
      expect(row).toMatchObject({ extractedText: null, parseMetadata: null });
      expect(
        await h.adminDatabase.auditLog.count({
          where: { resourceId: file.id, action: 'file.parsed' },
        }),
      ).toBe(0);
    },
  );

  it('limits company drafts, scheduled, expired, withdrawn and superseded versions at every read', async () => {
    const { admin, employee, otherEmployee: peer } = f;
    await upload(employee, 'COMPANY', { status: 'PUBLISHED' }).expect(403);
    const { id } = (await upload(employee, 'COMPANY').expect(201))
      .body as FileDetailDto;
    await parseFiles(h);
    const v1 = (await detail(employee, id)).versions[0];
    expect(v1).toMatchObject({ status: 'DRAFT', parseStatus: 'READY' });
    const textPath = (version: string) =>
      '/' + id + '/versions/' + version + '/text';
    await call('get', peer, center() + textPath(v1.id)).expect(404);
    expect((await page(peer)).total).toBe(0);
    await absent(peer, id);
    const path = center() + '/' + id;
    const change = (version: string, verb: string, dates = {}) =>
      call('post', admin, path + '/versions/' + version + '/' + verb)
        .send(dates)
        .expect(200);
    const next = async (name: string) => {
      await call('post', admin, path + '/versions')
        .attach('file', Buffer.from(name), name + '.txt')
        .expect(201);
      await parseFiles(h);
      return (await detail(admin, id)).versions[0].id;
    };
    await call('post', employee, path + '/versions/' + v1.id + '/publish')
      .send({})
      .expect(403);
    await change(v1.id, 'publish');
    expect((await page(peer)).items[0].id).toBe(id);
    expect((await page(peer, '?q=FiRsT')).items[0]).toMatchObject({
      id,
      versionId: v1.id,
      excerpt: 'first',
    });
    await call('get', peer, center() + textPath(v1.id))
      .expect('Cache-Control', 'private, no-store')
      .expect(200, { text: 'first' });
    await call('post', employee, path + '/versions/' + v1.id + '/parse').expect(
      403,
    );
    // A published file in tenant A remains invisible even to tenant B's administrator.
    const other = '/api/v1/workspaces/' + f.tenantB.code + '/files';
    expect((await page(f.tenantBAdmin, '', other)).total).toBe(0);
    await absent(f.tenantBAdmin, id, other);
    await call('get', f.tenantBAdmin, other + textPath(v1.id)).expect(404);
    const future = await next('scheduled');
    await change(future, 'publish', { effectiveFrom: '2099-01-01T00:00:00Z' });
    expect((await detail(peer, id)).versions.map((v) => v.id)).toEqual([v1.id]);
    await call('get', peer, path + '/download?versionId=' + future).expect(404);
    await call('get', peer, center() + textPath(future)).expect(404);
    expect((await page(peer, '?q=scheduled')).total).toBe(0);
    const current = await next('new-release');
    await change(current, 'publish');
    expect((await detail(peer, id)).versions.map((v) => v.id)).toEqual([
      current,
    ]);
    expect(
      (await call('get', peer, path + '/download').expect(200)).body,
    ).toEqual(Buffer.from('new-release'));
    await call('get', peer, path + '/download?versionId=' + v1.id).expect(404);
    expect((await page(peer, '?q=first')).total).toBe(0);
    await call('get', peer, center() + textPath(v1.id)).expect(404);
    await change(current, 'withdraw');
    await call('get', peer, center() + textPath(current)).expect(404);
    await call('get', admin, center() + textPath(current)).expect(404);
    expect((await page(peer)).total).toBe(0);
    await absent(peer, id);
    const expired = await next('expired');
    await change(expired, 'publish', {
      effectiveFrom: '2001-01-01T00:00:00Z',
      effectiveUntil: '2002-01-01T00:00:00Z',
    });
    expect((await page(peer)).total).toBe(0);
    expect((await detail(admin, id)).versions).toHaveLength(4);
    await call('get', admin, path + '/download?versionId=' + v1.id).expect(200);
    await call('delete', admin, path).expect(204);
    const events = await h.adminDatabase.auditLog.findMany({
      where: { resourceId: id },
      select: { action: true },
    });
    expect(new Set(events.map((e) => e.action))).toEqual(
      new Set([
        'file.created',
        'file.parsed',
        'file.version_created',
        'file.published',
        'file.withdrawn',
        'file.deleted',
      ]),
    );
  });
  it('isolates same-name company policies and makes repeated collection idempotent', async () => {
    const { admin, employee, tenantBAdmin } = f;
    const other = '/api/v1/workspaces/' + f.tenantB.code + '/files';
    const a = (
      await upload(admin, 'COMPANY', { status: 'PUBLISHED' }).expect(201)
    ).body as FileItemDto;
    const b = (
      await call('post', tenantBAdmin, other)
        .field('scope', 'COMPANY')
        .field('status', 'PUBLISHED')
        .attach('file', Buffer.from('second'), 'policy.md')
        .expect(201)
    ).body as FileItemDto;
    await parseFiles(h);
    const version = versionPath(a);
    await collect(employee, version, 'Sales').expect(403);
    await collect(admin, version, 'x'.repeat(41)).expect(400);
    await Promise.all(
      [1, 2].map(() => collect(admin, version, ' Sales ').expect(204)),
    );
    expect(
      await h.adminDatabase.auditLog.count({
        where: { resourceId: a.id, action: 'file.knowledge_added' },
      }),
    ).toBe(1);
    await collect(tenantBAdmin, versionPath(b, other), 'Other').expect(204);
    expect(await storedCategories(employee, f.tenantA.id)).toEqual([
      { category: 'Sales' },
    ]);
    expect(await storedCategories(tenantBAdmin, f.tenantB.id)).toEqual([
      { category: 'Other' },
    ]);
    const download =
      center() +
      '/' +
      a.id +
      '/download' +
      company +
      '&versionId=' +
      a.versionId;
    await call('get', employee, download).expect(200);
    await call(
      'get',
      employee,
      center() + '/' + a.id + '/download' + company,
    ).expect(400);
    expect(await page(employee, company + '&q=first')).toMatchObject({
      total: 1,
      categories: ['Sales'],
      items: [
        {
          id: a.id,
          excerpt: 'first',
          knowledge: {
            library: 'COMPANY',
            category: 'Sales',
            canManage: false,
          },
        },
      ],
    });
    expect(await page(tenantBAdmin, company + '&q=first', other)).toMatchObject(
      {
        total: 0,
        items: [],
        categories: ['Other'],
      },
    );
    await call(
      'get',
      tenantBAdmin,
      versionPath(a, other) + '/text' + company,
    ).expect(404);
    await call('get', employee, version + '/text' + personal).expect(404);
    await call('get', employee, version + '/text' + company).expect(200, {
      text: 'first',
    });
    await call('delete', employee, version + '/knowledge').expect(403);
    await collect(admin, version, 'Renewal').expect(204);
    expect(await page(employee, company + '&category=Sales')).toMatchObject({
      total: 0,
      categories: ['Renewal'],
    });
    await call('delete', admin, version + '/knowledge').expect(204);
    await call('get', employee, download).expect(404);
    await call(
      'get',
      employee,
      center() + '/' + a.id + '/download?versionId=' + a.versionId,
    ).expect(200);
    expect(await page(employee, company)).toMatchObject(emptyLibrary);
    await call('get', employee, version + '/text' + company).expect(404);
    await call('get', employee, version + '/text').expect(200, {
      text: 'first',
    });
  });
  it('ranks Chinese passages before pagination and distinguishes similar contract IDs', async () => {
    const { admin, employee } = f;
    const publish = async (text: string, category: string) => {
      const item = (
        await call('post', admin, center())
          .field('scope', 'COMPANY')
          .field('status', 'PUBLISHED')
          .attach('file', Buffer.from(text), category + '.md')
          .expect(201)
      ).body as FileItemDto;
      await parseFiles(h);
      await collect(admin, versionPath(item), category).expect(204);
      return item;
    };
    const text =
      '# 客户服务制度📎\n## 服务范围\n退款流程仅供参考\n\n## 售后政策\n第六条 退款须由部门主管确认并审批。\nHT-2026-0038';
    const policy = await publish(text, 'Policy');
    const other = await publish('退款流程说明 HT-2026-00380', 'Outline');
    const search = (q: string, extra = '') =>
      page(
        employee,
        company + '&q=' + encodeURIComponent(q) + '&limit=1' + extra,
      );
    const q = '审批 退款';
    const result = await search(q);
    expect(result.total).toBe(2);
    const [first] = result.items;
    expect(first.id).toBe(policy.id);
    const hit = first.searchHit!;
    expect(hit.heading).toContain('售后政策');
    expect(hit.terms).toEqual(expect.arrayContaining(['退款', '审批']));
    expect(Array.from(text).slice(hit.start, hit.end).join('')).toBe(
      first.excerpt,
    );
    expect(first).not.toHaveProperty('rank');
    expect((await search(q, '&page=2')).items[0].id).toBe(other.id);
    expect(await search(q, '&category=Outline')).toMatchObject({
      total: 1,
      items: [{ id: other.id }],
    });
    expect(await search('ht-2026-003')).toMatchObject({ total: 0 });
    expect(await search('%')).toMatchObject({ total: 0 });
    expect(await search('ht-2026-0038')).toMatchObject({
      total: 1,
      items: [{ id: policy.id }],
    });
    expect(await search('HT-2026-0038 退款')).toMatchObject({
      total: 1,
      items: [{ id: policy.id }],
    });
    await call('delete', admin, versionPath(policy) + '/knowledge').expect(204);
    expect(await search('审批')).toMatchObject({ total: 0 });
  });
  it('keeps legacy entries readable and repairs only the existing authorized membership', async () => {
    const { admin, employee } = f;
    const item = (
      await upload(admin, 'COMPANY', { status: 'PUBLISHED' }).expect(201)
    ).body as FileItemDto;
    await parseFiles(h);
    const version = versionPath(item);
    const repair = (actor: CriticalActor) =>
      call('put', actor, version + '/knowledge/index');
    await collect(admin, version, 'Sales').expect(204);
    await h.adminDatabase
      .$executeRaw`DELETE FROM file_search_chunks WHERE source_id=${item.versionId}::uuid`;
    expect((await page(employee, company + '&q=first')).items[0]).toMatchObject(
      {
        knowledge: { category: 'Sales', indexed: false },
        excerpt: 'first',
        searchHit: null,
      },
    );
    await repair(employee).expect(403);
    await repair(admin).expect(204);
    await repair(admin).expect(204);
    expect((await page(employee, company + '&q=first')).items[0]).toMatchObject(
      {
        knowledge: { category: 'Sales', indexed: true },
        searchHit: { start: 0, end: 5 },
      },
    );
    expect(
      await h.adminDatabase.auditLog.count({
        where: { resourceId: item.id, action: 'file.knowledge_added' },
      }),
    ).toBe(1);
    await call('delete', admin, version + '/knowledge').expect(204);
    await repair(admin).expect(404);
    expect(await page(employee, company)).toMatchObject(emptyLibrary);
    await call('delete', admin, center() + '/' + item.id).expect(204);
    expect(
      await h.adminDatabase
        .$queryRaw`SELECT 1 FROM file_search_chunks WHERE source_id=${item.versionId}::uuid`,
    ).toEqual([]);
  });
  it('pins the effective company version until replacement or withdrawal', async () => {
    const { admin, employee } = f;
    const file = (
      await upload(admin, 'COMPANY', { status: 'PUBLISHED' }).expect(201)
    ).body as FileItemDto;
    await parseFiles(h);
    const v1 = versionPath(file);
    await collect(admin, v1, 'Policy').expect(204);
    const draft = async () => {
      const upload = await call(
        'post',
        admin,
        center() + '/' + file.id + '/versions',
      )
        .attach('file', Buffer.from('new policy'), 'policy.md')
        .expect(201);
      await parseFiles(h);
      return versionPath(upload.body as FileItemDto);
    };
    const future = await draft();
    await collect(admin, future, 'Draft').expect(400);
    await call('post', admin, future + '/publish')
      .send({ effectiveFrom: '2099-01-01T00:00:00Z' })
      .expect(200);
    await collect(admin, future, 'Future').expect(400);
    const current = await draft();
    expect((await page(admin, company)).items[0].versionId).toBe(
      file.versionId,
    );
    await call('post', admin, current + '/publish')
      .send({})
      .expect(200);
    expect(await page(employee, company)).toMatchObject(emptyLibrary);
    await call('get', admin, v1 + '/text' + company).expect(404);
    await collect(admin, v1, 'Old').expect(400);
    await collect(admin, current, 'Current').expect(204);
    await call('post', admin, current + '/withdraw')
      .send({})
      .expect(200);
    expect(await page(admin, company)).toMatchObject(emptyLibrary);
    await call('get', employee, current + '/text' + company).expect(404);
  });
  it('keeps personal references private and hides archived or superseded sources', async () => {
    const { employee, admin, object } = f;
    const file = (await upload(employee, 'PERSONAL').expect(201))
      .body as FileItemDto;
    const mine = versionPath(file);
    const shared = (
      await upload(admin, 'OBJECT', { objectCode: object.code }).expect(201)
    ).body as FileItemDto;
    await parseFiles(h);
    const ref = versionPath(shared);
    await collect(employee, mine, ' ').expect(204);
    await collect(employee, ref, 'Templates').expect(204);
    expect(await storedCategories(admin, f.tenantA.id)).toEqual([]);
    const privateChunks = (actor: CriticalActor, tenantId: string) =>
      h.runtimeDatabase.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT set_config('app.tenant_id',${tenantId},true),set_config('app.user_id',${actor.userId},true)`;
        return tx.$queryRaw`SELECT start_at FROM file_search_chunks WHERE source_id=${file.versionId}::uuid`;
      });
    expect(await privateChunks(employee, f.tenantA.id)).toEqual([
      { start_at: 0 },
    ]);
    expect(await privateChunks(admin, f.tenantA.id)).toEqual([]);
    expect(await privateChunks(employee, f.tenantB.id)).toEqual([]);
    process.env.FILE_TEXT_ENABLED = 'false';
    expect(await page(employee, personal)).toMatchObject({
      ...emptyLibrary,
      textEnabled: false,
    });
    await call('get', employee, mine + '/text' + personal).expect(404);
    process.env.FILE_TEXT_ENABLED = 'true';
    expect(
      await page(employee, personal + '&q=first&category=Templates'),
    ).toMatchObject({
      total: 1,
      items: [{ id: shared.id, excerpt: 'first' }],
    });
    expect(await page(admin, personal)).toMatchObject(emptyLibrary);
    await call('get', admin, ref + '/text' + personal).expect(404);
    await call('get', admin, ref + '/text').expect(200);
    await call('get', admin, mine + '/text' + personal).expect(404);
    const audit = await call(
      'get',
      admin,
      base() + '/audit?action=file.knowledge_added',
    ).expect(200);
    expect(audit.body).toMatchObject({ items: [], total: 0 });
    await h.adminDatabase.objectDefinition.update({
      where: { id: object.id },
      data: { status: 'ARCHIVED' },
    });
    expect(await page(employee, personal)).toMatchObject({
      total: 1,
      categories: ['未分类'],
    });
    await call('get', employee, ref + '/text' + personal).expect(404);
    await call('post', employee, center() + '/' + file.id + '/versions')
      .attach('file', Buffer.from('replacement'), 'policy.md')
      .expect(201);
    expect(await page(employee, personal)).toMatchObject(emptyLibrary);
    await call('get', employee, mine + '/text' + personal).expect(404);
    await collect(employee, mine, 'Old').expect(400);
  });
  it('extracts legacy originals once, restricts excerpts and keeps the original when search is disabled', async () => {
    const { employee, admin } = f;
    process.env.FILE_TEXT_ENABLED = 'false';
    process.env.ATTACHMENTS_STORAGE_DIR = disk;
    const content =
      '报价\r\n' + '前文'.repeat(180) + '合同期限 100%_A' + '后文'.repeat(180);
    const { id, versionId } = (
      await call('post', employee, center())
        .field('scope', 'PERSONAL')
        .attach('file', Buffer.from(content), 'terms.md')
        .expect(201)
    ).body as FileDetailDto;
    const path = center() + '/' + id;
    const version = path + '/versions/' + versionId;
    const query = '?q=' + encodeURIComponent('合同期限 100%_a');
    process.env.FILE_TEXT_ENABLED = 'true';
    expect((await detail(employee, id)).parseStatus).toBe('PENDING');
    await call('post', admin, version + '/parse').expect(404);
    await Promise.all(
      [1, 2].map(() => call('post', employee, version + '/parse').expect(200)),
    );
    expect(await parseFiles(h)).toBe(1);
    expect(
      await h.adminDatabase.auditLog.count({
        where: { resourceId: id, action: 'file.parsed' },
      }),
    ).toBe(1);
    const hit = (await page(employee, query)).items[0];
    expect(hit.excerpt).toContain('合同期限 100%_A');
    expect(hit.excerpt!.length).toBeLessThanOrEqual(260);
    expect(hit).not.toHaveProperty('text');
    expect((await page(employee)).items[0].excerpt).toBeNull();
    expect((await page(admin, query)).total).toBe(0);
    await call('get', admin, version + '/text').expect(404);
    await call('get', employee, version + '/text').expect(200, {
      text: content.replace('\r\n', '\n'),
    });
    process.env.FILE_TEXT_ENABLED = 'false';
    expect((await page(employee, query)).total).toBe(0);
    expect((await page(employee, '?q=terms')).total).toBe(1);
    await call('get', employee, version + '/text').expect(404);
    expect(
      (await call('get', employee, path + '/download').expect(200)).body,
    ).toEqual(Buffer.from(content));
    await call('delete', employee, path).expect(204);
    expect(
      await h.adminDatabase
        .$queryRaw`SELECT extracted_text FROM workspace_file_versions WHERE id=${versionId}::uuid`,
    ).toEqual([{ extracted_text: null }]);
  });
  it('reports invalid text without publishing a partial body or losing the original on retry', async () => {
    const data = Buffer.from([0xff, 0xff, 0x41]);
    const file = (
      await call('post', f.employee, center())
        .field('scope', 'PERSONAL')
        .attach('file', data, 'bad.txt')
        .expect(201)
    ).body as FileDetailDto;
    expect(file.parseStatus).toBe('PENDING');
    await parseFiles(h);
    const failed = await detail(f.employee, file.id);
    expect(failed.parseStatus).toBe('FAILED');
    expect(failed.parseError).toContain('UTF-8');
    const path = center() + '/' + file.id;
    const version = path + '/versions/' + file.versionId;
    await collect(f.employee, version, 'Invalid').expect(400);
    const retry = await call('post', f.employee, version + '/parse').expect(
      200,
    );
    expect(retry.body).toMatchObject({
      id: file.versionId,
      parseStatus: 'PENDING',
    });
    await parseFiles(h);
    expect((await detail(f.employee, file.id)).parseStatus).toBe('FAILED');
    await call('get', f.employee, version + '/text').expect(404);
    expect(
      (await call('get', f.employee, path + '/download').expect(200)).body,
    ).toEqual(data);
  });
  it('conceals personal versions from coworkers, group leaders, administrators and other tenants', async () => {
    const { employee, admin, otherEmployee: owner, tenantBAdmin } = f;
    const { id } = (await upload(owner, 'PERSONAL').expect(201))
      .body as FileDetailDto;
    process.env.ATTACHMENTS_STORAGE_DIR = disk;
    await call('post', owner, center() + '/' + id + '/versions')
      .attach('file', Buffer.from('second'), 'private.csv')
      .expect(201);
    await parseFiles(h);
    const file = await detail(owner, id);
    expect(file).toMatchObject({
      versionNumber: 2,
      parseStatus: 'READY',
    });
    expect(file.versions).toBeInstanceOf(Array);
    expect(file.versions).toHaveLength(2);
    await absent(employee, id);
    expect((await page(employee)).total).toBe(0);
    const audit = await call(
      'get',
      admin,
      base() + '/audit?action=file.',
    ).expect(200);
    expect(audit.body).toMatchObject({ items: [], total: 0 });
    expect(
      await h.adminDatabase.auditLog.count({ where: { resourceId: id } }),
    ).toBe(5);
    await group();
    for (const actor of [employee, admin]) {
      expect((await page(actor)).total).toBe(0);
      await absent(actor, id);
      await call('post', actor, center() + '/' + id + '/versions')
        .attach('file', Buffer.from('x'), 'x.txt')
        .expect(404);
    }
    const other = '/api/v1/workspaces/' + f.tenantB.code + '/files';
    expect((await page(tenantBAdmin, '', other)).total).toBe(0);
    await absent(tenantBAdmin, id, other);
    await call('get', tenantBAdmin, center()).expect(404);
    await absent(tenantBAdmin, id);
    expect(
      (await call('get', owner, center() + '/' + id + '/download').expect(200))
        .body,
    ).toEqual(Buffer.from('second'));
    await call('delete', owner, center() + '/' + id).expect(204);
    expect(await readdir(join(disk, 'files', f.tenantA.id))).toEqual([]);
    const [row] = await h.adminDatabase.$queryRaw<
      { count: number }[]
    >`SELECT count(*)::int FROM workspace_file_versions WHERE file_id=${id}::uuid AND deleted_at IS NOT NULL AND storage_key IS NULL AND content IS NULL`;
    expect(row.count).toBe(2);
  });
  it('returns RECORD_NOT_FOUND when a visible version has lost its disk original', async () => {
    process.env.ATTACHMENTS_STORAGE_DIR = disk;
    const { id } = (await upload(f.employee, 'PERSONAL').expect(201))
      .body as FileDetailDto;
    const [version] = (await detail(f.employee, id)).versions;
    const path = center() + '/' + id + '/download';
    await call('get', f.employee, path).expect(200);
    await rm(join(disk, 'files', f.tenantA.id, version.id));
    for (const suffix of ['', '?versionId=' + version.id]) {
      const response = await call('get', f.employee, path + suffix).expect(404);
      expect(response.body).toMatchObject({ code: 'RECORD_NOT_FOUND' });
    }
  });
  it('rechecks published object access and archival on every request', async () => {
    const { admin, employee, object } = f;
    await upload(employee, 'OBJECT', { objectCode: object.code }).expect(403);
    const { id } = (
      await upload(admin, 'OBJECT', { objectCode: object.code }).expect(201)
    ).body as FileDetailDto;
    expect(
      (
        await page(
          employee,
          '?scope=OBJECT&objectCode=' + object.code + '&q=PoLiCy',
        )
      ).items[0],
    ).toMatchObject({ id, canManage: false });
    await call('get', employee, center() + '/' + id + '/download').expect(200);
    await call('delete', employee, center() + '/' + id).expect(403);
    const permission = await h.adminDatabase.objectPermission.create({
      data: {
        tenantId: f.tenantA.id,
        objectId: object.id,
        subjectType: 'MEMBER',
        subjectMemberId: employee.memberId,
        canRead: false,
        readScope: 'NONE',
      },
    });
    await absent(employee, id);
    expect((await page(employee)).total).toBe(0);
    await h.adminDatabase.objectPermission.delete({
      where: { id: permission.id },
    });
    await detail(employee, id);
    await h.adminDatabase.objectDefinition.update({
      where: { id: object.id },
      data: { status: 'ARCHIVED' },
    });
    expect((await page(employee)).total).toBe(0);
    await absent(employee, id);
  });
  it('aggregates bytea and disk record originals and applies live record access before pagination', async () => {
    const { admin, employee, otherEmployee, object, ownedRecord, tenantA } = f,
      db = h.adminDatabase;
    const path =
      base() +
      '/objects/' +
      object.code +
      '/records/' +
      ownedRecord.id +
      '/attachments';
    const add = async (name: string) =>
      (
        (
          await call('post', employee, path)
            .attach('file', Buffer.from(name), name + '.md')
            .expect(201)
        ).body as { id: string }
      ).id;
    const first = await add('bytea');
    process.env.ATTACHMENTS_STORAGE_DIR = disk;
    const second = await add('disk');
    await parseFiles(h);
    const version = center() + '/' + second + '/versions/' + second;
    const body = version + '/text';
    await collect(employee, version, 'Follow-up').expect(204);
    expect(await page(employee, personal + '&q=disk')).toMatchObject({
      total: 1,
      items: [{ id: second, searchHit: { start: 0, end: 4 } }],
    });
    await call('get', employee, body + personal).expect(200, { text: 'disk' });
    await call('get', employee, body).expect(200, { text: 'disk' });
    await call(
      'get',
      employee,
      center() + '/' + first + '/versions/' + second + '/text',
    ).expect(404);
    expect(
      ((await call('get', employee, path).expect(200)).body as { id: string }[])
        .map((a) => a.id)
        .sort(),
    ).toEqual([first, second].sort());
    const visible = async (yes: boolean) => {
      const list = await page(employee, '?scope=RECORD&limit=1');
      expect(list.total).toBe(yes ? 2 : 0);
      expect(list.items.length).toBe(yes ? 1 : 0);
      for (const [id, name] of [
        [first, 'bytea'],
        [second, 'disk'],
      ]) {
        const response = await call(
          'get',
          employee,
          center() + '/' + id + '/download',
        ).expect(yes ? 200 : 404);
        if (yes) {
          expect(response.body).toEqual(Buffer.from(name));
          expect(response.headers['x-content-type-options']).toBe('nosniff');
        }
      }
    };
    await visible(true);
    expect((await page(employee, '?page=99&limit=1')).total).toBe(2);
    expect(
      (await page(employee, '?scope=RECORD&q=disk')).items.map((a) => a.id),
    ).toEqual([second]);
    const record = (data: Parameters<typeof db.record.update>[0]['data']) =>
      db.record.update({ where: { id: ownedRecord.id }, data });
    await record({ ownerMemberId: otherEmployee.memberId });
    expect(await page(employee, personal + '&q=disk')).toMatchObject(
      emptyLibrary,
    );
    expect(await page(otherEmployee, personal)).toMatchObject(emptyLibrary);
    await call('get', employee, body + personal).expect(404);
    await call('get', otherEmployee, body + personal).expect(404);
    await call('get', employee, body).expect(404);
    expect((await page(employee, '?scope=RECORD&q=disk')).total).toBe(0);
    expect(
      (await page(otherEmployee, '?scope=RECORD&q=disk')).items[0].excerpt,
    ).toBe('disk');
    await visible(false);
    await group();
    const key = { tenantId: tenantA.id, objectId: object.id };
    const title = await db.fieldDefinition.create({
      data: { ...key, fieldKey: 'name', label: '姓名', type: 'TEXT' },
    });
    await db.memberFieldPermission.create({
      data: {
        ...key,
        memberId: employee.memberId,
        fieldId: title.id,
        access: 'HIDDEN',
      },
    });
    const permission = await db.objectPermission.create({
      data: {
        ...key,
        subjectType: 'MEMBER',
        subjectMemberId: employee.memberId,
        canRead: true,
        readScope: 'GROUP',
        groupFieldAccess: { name: 'READ_ONLY' },
      },
    });
    await visible(true);
    await record({ deletedAt: new Date() });
    await visible(false);
    await record({ deletedAt: null });
    await db.objectDefinition.update({
      where: { id: object.id },
      data: { status: 'ARCHIVED' },
    });
    await visible(false);
    await db.objectDefinition.update({
      where: { id: object.id },
      data: { status: 'ACTIVE', poolEnabled: true },
    });
    await record({
      ownerMemberId: null,
      inPublicPool: true,
      poolStage: 'LEAD_POOL',
    });
    await visible(false);
    // Restoring the actor's own title grants pool read access, never pool deletion.
    await db.memberFieldPermission.deleteMany({
      where: { ...key, memberId: employee.memberId },
    });
    await visible(true);
    await call('delete', employee, center() + '/' + first).expect(403);
    await record({
      ownerMemberId: otherEmployee.memberId,
      inPublicPool: false,
      poolStage: null,
    });
    await visible(true);
    await db.objectPermission.delete({ where: { id: permission.id } });
    await visible(false);
    await call('delete', admin, center() + '/' + second).expect(204);
    expect(
      await db.auditLog.count({
        where: { resourceId: second, action: 'attachment.deleted' },
      }),
    ).toBe(1);
    expect(
      await db.$queryRaw`SELECT id FROM workspace_files WHERE tenant_id=${tenantA.id}::uuid`,
    ).toEqual([]);
  });
  it('classifies ordinary files and copies confirmed versions under live column rights', async () => {
    process.env.ATTACHMENTS_STORAGE_DIR = disk;
    const { admin, employee, tenantA } = f;
    const objectCode = 'journals';
    const definitions = base() + '/object-definitions';
    const { object } = (
      await call('post', admin, definitions)
        .send({
          code: objectCode,
          name: '样刊',
          titleFieldKey: 'name',
          initialFields: [
            { fieldKey: 'name', label: '刊名', type: 'TEXT', required: true },
          ],
        })
        .expect(201)
    ).body as ObjectDraftResponseDto;
    const def = definitions + '/' + object.id;
    const draft = (
      await call('post', admin, def + '/fields')
        .send({
          expectedVersion: object.version,
          fieldKey: 'docs',
          label: '资料',
          type: 'ATTACHMENT',
          required: false,
          config: { display: 'file', maxFiles: 2 },
        })
        .expect(201)
    ).body as ObjectDraftResponseDto;
    const fieldId = draft.fields.find((x) => x.fieldKey === 'docs')!.id;
    const granted = (
      await call('put', admin, def + '/permissions')
        .send({
          expectedVersion: draft.object.version,
          canCreate: true,
          canRead: true,
          canUpdate: true,
          canDelete: false,
          readScope: 'OWN',
          updateScope: 'OWN',
          fields: { name: 'EDIT', docs: 'EDIT' },
        })
        .expect(200)
    ).body as ObjectDraftResponseDto;
    await call('post', admin, def + '/publications')
      .send({ expectedVersion: granted.object.version })
      .expect(201);
    const records = base() + '/objects/' + objectCode + '/records';
    const { id: recordId } = (
      await call('post', employee, records)
        .send({ values: { name: '样刊' } })
        .expect(201)
    ).body as { id: string };
    const path = records + '/' + recordId + '/attachments';
    const ordinary = (
      await call('post', employee, path)
        .attach('file', Buffer.from('private-note'), 'note.txt')
        .expect(201)
    ).body as AttachmentDto;
    await parseFiles(h);
    const version = center() + '/' + ordinary.id + '/versions/' + ordinary.id;
    await collect(employee, version, '收藏').expect(204);
    const move = (actor: CriticalActor, id: string) =>
      call('put', actor, path + '/' + id + '/field').send({ fieldId });
    const image = await sharp({
      create: { width: 2, height: 2, channels: 3, background: '#126a66' },
    })
      .png()
      .toBuffer();
    const { id: cover } = (
      await call('post', employee, path)
        .attach('file', image, 'cover.png')
        .expect(201)
    ).body as AttachmentDto;
    await h.adminDatabase
      .$executeRaw`UPDATE record_attachments SET thumbnail=NULL WHERE id=${cover}::uuid`;
    expect((await move(employee, cover).expect(200)).body).toMatchObject({
      id: cover,
      fieldId,
      isImage: true,
    });
    await move(employee, cover).expect(409);
    await call('get', employee, path + '/' + cover + '/thumbnail').expect(200);
    const note = (await upload(employee, 'PERSONAL').expect(201))
      .body as FileItemDto;
    const published = (
      await upload(admin, 'COMPANY', { status: 'PUBLISHED' }).expect(201)
    ).body as FileItemDto;
    const draftVersion = (
      await call('post', admin, center() + '/' + published.id + '/versions')
        .attach('file', Buffer.from('draft'), 'draft.txt')
        .expect(201)
    ).body as FileItemDto;
    const picker = '?copyToRecord=true&scope=ALL&limit=6';
    expect(await page(employee, picker)).toMatchObject({
      total: 1,
      items: [{ id: note.id }],
    });
    expect(await page(employee, picker + '&imagesOnly=true')).toMatchObject({
      total: 0,
    });
    expect(await page(admin, picker)).toMatchObject({
      total: 1,
      items: [{ versionId: published.versionId }],
    });
    const copy = (
      actor: CriticalActor,
      { id, versionId }: Pick<FileItemDto, 'id' | 'versionId'>,
      confirmShare = true,
    ) =>
      call('post', actor, center() + '/' + id + '/copy-to-record').send({
        objectCode,
        recordId,
        fieldId,
        versionId,
        confirmShare,
      });
    await copy(employee, note, false).expect(400);
    await copy(admin, note).expect(404);
    await copy(employee, published).expect(404);
    await copy(admin, draftVersion).expect(404);
    await copy(employee, { id: ordinary.id, versionId: ordinary.id }).expect(
      404,
    );
    const { id } = (await copy(employee, note).expect(201))
      .body as AttachmentDto;
    expect(id).not.toBe(note.id);
    const audit = await h.adminDatabase.auditLog.findFirstOrThrow({
      where: { resourceId: id, action: 'attachment.copied' },
    });
    expect(audit.after).toMatchObject({
      recordId,
      fieldId,
      sourceFileId: note.id,
      sourceVersionId: note.versionId,
    });
    await move(employee, ordinary.id).expect(400);
    await call('delete', employee, path + '/' + id).expect(204);
    expect(
      (
        await call(
          'get',
          employee,
          center() + '/' + note.id + '/download',
        ).expect(200)
      ).body,
    ).toEqual(Buffer.from('first'));
    await h.adminDatabase.memberFieldPermission.create({
      data: {
        tenantId: tenantA.id,
        objectId: object.id,
        memberId: employee.memberId,
        fieldId,
        access: 'HIDDEN',
      },
    });
    await move(employee, ordinary.id).expect(404);
    await copy(employee, note).expect(404);
    await move(admin, ordinary.id).expect(200);
    expect(await page(employee, personal + '&q=private-note')).toMatchObject(
      emptyLibrary,
    );
    await call('get', employee, version + '/text').expect(404);
    await call('get', employee, path + '/' + cover + '/thumbnail').expect(404);
    await call(
      'get',
      employee,
      center() + '/' + ordinary.id + '/download',
    ).expect(404);
    await call('get', admin, path + '/' + ordinary.id).expect(200);
  });
  it('rolls back both staged content and metadata when an upload transaction fails', async () => {
    process.env.ATTACHMENTS_STORAGE_DIR = disk;
    const audit = h.app.get(AuditService),
      append = audit.append.bind(audit);
    jest.spyOn(audit, 'append').mockImplementation((tx, e) => {
      if (e.action === 'file.version_created')
        throw new Error('forced rollback');
      return append(tx, e);
    });
    await upload(f.employee, 'PERSONAL').expect(500);
    expect((await page(f.employee)).total).toBe(0);
    expect(await readdir(join(disk, 'files', f.tenantA.id))).toEqual([]);
  });
});
