import { FakeAiProvider } from '../src/modules/ai/providers/fake-ai.provider';
import type {
  AiProviderEvent,
  AiProviderTool,
} from '../src/modules/ai/ai-provider';
import type { KnowledgeConfigDto } from '../src/modules/ai/dto/knowledge.dto';
import { DatabaseService } from '../src/infrastructure/database/database.service';
import {
  InMemoryRateLimiter,
  RATE_LIMITER,
  type CallRateLimiter,
} from '../src/infrastructure/rate-limit/rate-limiter';
import { AiLedgerService } from '../src/modules/ai/governance/ai-ledger.service';
import { KnowledgeEmbeddingService } from '../src/modules/ai/governance/knowledge-embedding.service';
import { BackgroundJobsService } from '../src/modules/background-jobs/background-jobs.service';
import { BackgroundJobWorker } from '../src/modules/background-jobs/background-job-worker';
import { embeddingHandler } from '../src/modules/files/embedding-handler';
import { parseFiles } from './helpers/parse-files';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { ModelConfigurationStore } from '../src/modules/ai/governance/model-configuration.store';
import type {
  FileItemDto,
  FilesPageDto,
  FileSemanticStatusDto,
} from '../src/modules/files/files.dto';
import {
  closeCriticalHarness,
  createCriticalHarness,
  provisionCriticalFixture,
  type CriticalFixture,
  type CriticalActor,
  type CriticalHarness,
} from './helpers/critical-fixture';

// This optional suite requires the deployment's pgvector SQL. The model and
// HTTP response are synthetic. Request metering, permissions and SQL are real.
jest.setTimeout(30000);
const suite =
  process.env.TEST_FILE_VECTORS === 'true' ? describe : describe.skip;
suite('permission-scoped semantic file retrieval', () => {
  let h: CriticalHarness, f: CriticalFixture;
  const planId = randomUUID();
  const previous = process.env.FILE_VECTOR_ENABLED;
  const previousText = process.env.FILE_TEXT_ENABLED;
  const previousStorage = process.env.ATTACHMENTS_STORAGE_DIR;
  const base = () => '/api/v1/workspaces/' + f.tenantA.code + '/files';
  const call = (
    actor: CriticalActor,
    method: 'get' | 'put' | 'post' | 'delete',
    suffix: string,
  ) =>
    request(h.app.getHttpServer())
      [method](base() + suffix)
      .set('Origin', 'http://localhost:3000')
      .set('Cookie', actor.cookie);
  const config = async (actor: CriticalActor) =>
    (
      (await call(actor, 'get', '?library=COMPANY').expect(200))
        .body as FilesPageDto
    ).semantic;
  const setting = (modelKey: string, enabled = true, actor = f.admin) =>
    call(actor, 'put', '/semantic-access').send({ modelKey, enabled });
  const status = async (path: string, actor = f.admin) =>
    (await call(actor, 'get', path).expect(200)).body as FileSemanticStatusDto;
  const build = (path: string, modelKey: string, actor = f.admin) =>
    call(actor, 'post', path).send({ modelKey });
  const automate = (
    modelKey: string,
    enabled = true,
    library = 'COMPANY',
    actor = f.admin,
  ) =>
    call(actor, 'put', '/semantic-automation').send({
      modelKey,
      enabled,
      library,
    });
  let worker: BackgroundJobWorker;
  async function runBatch() {
    await h.adminDatabase
      .$executeRaw`UPDATE background_jobs SET due_at=now() WHERE kind='KNOWLEDGE_EMBED' AND tenant_id=${f.tenantA.id}::uuid AND status='QUEUED'`;
    expect(await worker.runOnce(new AbortController().signal)).toBe(true);
  }
  const search = async (
    modelKey: string,
    q: string,
    library = 'COMPANY',
    actor = f.employee,
  ) =>
    (
      await call(actor, 'post', '/semantic-search')
        .send({ library, q, modelKey })
        .expect(200)
    ).body as FilesPageDto;
  const add = async (text: string, personal = false, category = 'Policy') => {
    const actor = personal ? f.employee : f.admin;
    let upload = call(actor, 'post', '').field(
      'scope',
      personal ? 'PERSONAL' : 'COMPANY',
    );
    if (!personal) upload = upload.field('status', 'PUBLISHED');
    const file = (
      await upload.attach('file', Buffer.from(text), 'manual.md').expect(201)
    ).body as FileItemDto;
    await parseFiles(h);
    const path = `/${file.id}/versions/${file.versionId}/knowledge`;
    await call(actor, 'put', path).send({ category }).expect(204);
    return { file, path: path + '/semantic' };
  };
  const model = {
    purpose: 'embedding' as const,
    provider: 'test',
    providerId: randomUUID(),
    revisionId: randomUUID(),
    assignmentVersion: 1,
    model: 'synthetic',
    protocol: 'chat' as const,
    dimensions: 1024,
    baseURL: 'https://models.example/v1',
    apiKey: 'synthetic',
    contextTokens: null,
    maxOutputTokens: null,
    inputPrice: null,
    outputPrice: null,
    currency: null,
  };
  function fakeModel(rerankStatus?: () => number) {
    jest
      .spyOn(h.app.get(ModelConfigurationStore), 'resolve')
      .mockImplementation((_, purpose) =>
        Promise.resolve(
          purpose === 'embedding'
            ? model
            : purpose === 'rerank' && rerankStatus
              ? { ...model, purpose }
              : null,
        ),
      );
    return jest.spyOn(globalThis, 'fetch').mockImplementation((_url, init) => {
      if (typeof init?.body !== 'string') throw new Error('Expected JSON');
      if (
        rerankStatus &&
        typeof _url === 'string' &&
        _url.endsWith('/rerank')
      ) {
        const status = rerankStatus();
        return Promise.resolve(
          status === 200
            ? Response.json({
                results: [
                  { index: 1, relevance_score: 1 },
                  { index: 0, relevance_score: 0 },
                ],
              })
            : new Response(null, { status }),
        );
      }
      const { input } = JSON.parse(init.body) as { input: string[] };
      return Promise.resolve(
        Response.json({
          data: input.map((text, index) => {
            const vector = Array<number>(1024).fill(0);
            vector[/退款|退钱/.test(text) ? 0 : 1] = 1;
            return { index, embedding: vector };
          }),
          usage: { prompt_tokens: input.length * 2 },
        }),
      );
    });
  }
  beforeAll(async () => {
    h = await createCriticalHarness();
    f = await provisionCriticalFixture(h);
    const db = h.adminDatabase;
    await db.$executeRaw`INSERT INTO ai_model_providers(id,name,preset) VALUES(${model.providerId}::uuid,'Synthetic','test')`;
    await db.$executeRaw`INSERT INTO ai_model_revisions(id,provider_id,preset,base_url,protocol,embeddings)
      VALUES(${model.revisionId}::uuid,${model.providerId}::uuid,'test',${model.baseURL},'chat',true)`;
    await db.$executeRaw`UPDATE ai_model_providers SET active_revision_id=${model.revisionId}::uuid WHERE id=${model.providerId}::uuid`;
    await db.$executeRaw`INSERT INTO ai_config_models(revision_id,name,capabilities) VALUES (${model.revisionId}::uuid,${model.model},ARRAY['embedding','rerank'])`;
    await db.$executeRaw`INSERT INTO ai_model_assignments(purpose,provider_id,revision_id,model_name,version,dimensions)
      VALUES('embedding',${model.providerId}::uuid,${model.revisionId}::uuid,${model.model},1,1024)`;
    await h.adminDatabase
      .$executeRaw`INSERT INTO ai_plans(id,name,features,monthly_tokens)
      VALUES(${planId}::uuid,${'vector ' + planId},ARRAY['knowledge_search','knowledge_index'],1000000)`;
    await h.adminDatabase
      .$executeRaw`UPDATE tenant_ai_configs SET plan_id=${planId}::uuid WHERE tenant_id=${f.tenantA.id}::uuid`;
  });
  beforeEach(async () => {
    delete process.env.ATTACHMENTS_STORAGE_DIR;
    process.env.FILE_TEXT_ENABLED = 'true';
    process.env.FILE_VECTOR_ENABLED = 'true';
    model.assignmentVersion = 1;
    const jobs = new BackgroundJobsService(h.app.get(DatabaseService));
    const ledger = h.app.get(AiLedgerService);
    const embeddings = new KnowledgeEmbeddingService(
      h.app.get(ModelConfigurationStore),
      ledger,
      new InMemoryRateLimiter(),
    );
    worker = new BackgroundJobWorker(
      jobs,
      { KNOWLEDGE_EMBED: embeddingHandler(jobs, ledger, embeddings) },
      async () => {},
    );
    await h.adminDatabase
      .$executeRaw`UPDATE ai_plans SET monthly_tokens=1000000 WHERE id=${planId}::uuid`;
    await h.adminDatabase
      .$executeRaw`DELETE FROM file_semantic_access WHERE tenant_id=${f.tenantA.id}::uuid`;
  });
  afterEach(() => jest.restoreAllMocks());
  afterAll(async () => {
    if (previousText === undefined) delete process.env.FILE_TEXT_ENABLED;
    else process.env.FILE_TEXT_ENABLED = previousText;
    if (previousStorage === undefined)
      delete process.env.ATTACHMENTS_STORAGE_DIR;
    else process.env.ATTACHMENTS_STORAGE_DIR = previousStorage;
    if (previous === undefined) delete process.env.FILE_VECTOR_ENABLED;
    else process.env.FILE_VECTOR_ENABLED = previous;
    if (!h) return;
    const db = h.adminDatabase;
    await db.$executeRaw`DELETE FROM ai_model_assignments WHERE provider_id=${model.providerId}::uuid`;
    await db.$executeRaw`DELETE FROM ai_model_providers WHERE id=${model.providerId}::uuid`;
    await db.$executeRaw`UPDATE tenant_ai_configs SET plan_id=NULL WHERE plan_id=${planId}::uuid`;
    await db.$executeRaw`DELETE FROM ai_plans WHERE id=${planId}::uuid`;
    if (f) {
      await db.$executeRaw`DELETE FROM record_attachments WHERE tenant_id=${f.tenantA.id}::uuid`;
      await db.$executeRaw`UPDATE workspace_files SET current_version_id=NULL WHERE tenant_id=${f.tenantA.id}::uuid`;
      await db.$executeRaw`DELETE FROM workspace_file_versions WHERE tenant_id=${f.tenantA.id}::uuid`;
      await db.$executeRaw`DELETE FROM workspace_files WHERE tenant_id=${f.tenantA.id}::uuid`;
    }
    await closeCriticalHarness(h);
  });

  it('uses ready hybrid results in assistant turns, falls back locally and revokes grants on text reassignment', async () => {
    const limiter = new InMemoryRateLimiter();
    jest
      .spyOn(h.app.get<CallRateLimiter>(RATE_LIMITER), 'consume')
      .mockImplementation((input) => limiter.consume(input));
    let rerankStatus = 200;
    const network = fakeModel(() => rerankStatus);
    const db = h.adminDatabase;
    const ai = (
      actor: CriticalActor,
      method: 'put' | 'get' | 'post',
      suffix: string,
    ) =>
      request(h.app.getHttpServer())
        [method]('/api/v1/workspaces/' + f.tenantA.code + '/ai/' + suffix)
        .set('Origin', 'http://localhost:3000')
        .set('Cookie', actor.cookie);
    await db.$executeRaw`INSERT INTO ai_model_assignments(purpose,provider_id,revision_id,model_name,version)
      VALUES('rerank',${model.providerId}::uuid,${model.revisionId}::uuid,${model.model},1)`;
    await db.$executeRaw`UPDATE ai_plans SET features=features || ARRAY['assistant','knowledge_rerank'] WHERE id=${planId}::uuid`;
    const text = (await ai(f.admin, 'get', 'knowledge').expect(200))
      .body as KnowledgeConfigDto;
    await ai(f.admin, 'put', 'knowledge/assistant')
      .send({
        library: 'COMPANY',
        modelKey: text.modelKey,
        rerankKey: text.rerankKey,
        enabled: true,
      })
      .expect(204);
    const { modelKey } = (await config(f.admin))!;
    await setting(modelKey).expect(204);
    const { path } = await add('退款标准为七天。', false, '售后');
    let exposed: AiProviderTool | undefined;
    let result: unknown;
    jest
      .spyOn(FakeAiProvider.prototype, 'streamTurn')
      .mockImplementation(
        async function* (input): AsyncGenerator<AiProviderEvent> {
          exposed = input.tools.find((t) => t.name === 'search_knowledge');
          result = await exposed?.execute(
            { query: input.messages.at(-1)!.content, category: '售后' },
            'k',
          );
          yield { type: 'TEXT_DELTA', text: '已核对' };
          yield { type: 'COMPLETED' };
        },
      );
    const run = (content: string) =>
      ai(f.employee, 'post', 'turns').send({ content }).expect(200);
    await run('退款标准');
    expect(JSON.stringify(result)).toContain('七天');
    expect(network).not.toHaveBeenCalled();
    await build(path, (await status(path)).config!.modelKey).expect(200);
    await runBatch();
    network.mockClear();
    await run('退钱');
    expect(network).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(result)).toContain('七天');
    const other = await add('退钱找财务。', false, '售后');
    const contents = () =>
      (result as { items: { expandedText: string }[] }).items.map(
        (item) => item.expandedText,
      );
    await run('退钱');
    expect(contents()).toEqual(['退款标准为七天。', '退钱找财务。']);
    for (rerankStatus of [429, 500]) {
      await run('退钱');
      expect(contents()).toEqual(['退钱找财务。', '退款标准为七天。']);
    }
    await call(f.admin, 'delete', other.path.replace('/semantic', '')).expect(
      204,
    );
    network.mockClear();
    network.mockRejectedValueOnce(new Error('offline'));
    await run('退款标准');
    expect(network).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(result)).toContain('七天');
    model.assignmentVersion++;
    await run('退款标准');
    expect(network).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(result)).toContain('七天');
    await db.$executeRaw`INSERT INTO ai_model_assignments(purpose,provider_id,revision_id,model_name,version)
      VALUES('text',${model.providerId}::uuid,${model.revisionId}::uuid,${model.model},1)`;
    expect(
      await db.assistantKnowledgeAccess.count({
        where: { tenantId: f.tenantA.id },
      }),
    ).toBe(0);
    expect(
      await db.auditLog.count({
        where: {
          tenantId: f.tenantA.id,
          action: 'file.assistant_access_invalidated',
        },
      }),
    ).toBe(1);
    expect(
      await exposed!.execute({ query: '退款标准' }, 'stale'),
    ).toMatchObject({ unavailable: true });
    await run('退钱');
    expect(exposed).toBeUndefined();
    await db.$executeRaw`DELETE FROM ai_model_assignments WHERE purpose='text' AND provider_id=${model.providerId}::uuid`;
    await db.$executeRaw`DELETE FROM ai_model_assignments WHERE purpose='rerank' AND provider_id=${model.providerId}::uuid`;
    await db.$executeRaw`UPDATE ai_plans SET features=array_remove(array_remove(features,'assistant'),'knowledge_rerank') WHERE id=${planId}::uuid`;
    await call(f.admin, 'delete', path.replace('/semantic', '')).expect(204);
  });

  it('runs four batches without a client, deduplicates starts and refunds a busy claim', async () => {
    const network = fakeModel();
    const { modelKey } = (await config(f.admin))!;
    await setting(modelKey).expect(204);
    const { path, file } = await add(
      Array.from({ length: 38 }, (_, i) => '## 条款' + i + '\n发货要求').join(
        '\n',
      ),
    );
    const first = await status(path);
    expect(first.jobId).toBeUndefined();
    await Promise.all(
      [1, 2].map(() => build(path, first.config!.modelKey).expect(200)),
    );
    const jobId = (await status(path)).jobId!;
    const db = h.adminDatabase;
    await db.$executeRaw`INSERT INTO file_vector_indexes(tenant_id,entry_id,source_id,model_key,lease_id,lease_until)
      SELECT tenant_id,id,version_id,${modelKey},gen_random_uuid(),now()+interval '30 seconds' FROM file_knowledge_entries WHERE version_id=${file.versionId}::uuid`;
    await runBatch();
    expect(network).not.toHaveBeenCalled();
    await db.$executeRaw`UPDATE file_vector_indexes SET lease_until=now() WHERE source_id=${file.versionId}::uuid`;
    for (let i = 0; i < 4; i++) {
      expect(
        await db.backgroundJob.findUnique({ where: { id: jobId } }),
      ).toMatchObject({ status: 'QUEUED', attempts: 0 });
      await runBatch();
    }
    expect(await status(path)).toMatchObject({
      total: 38,
      completed: 38,
      jobStatus: 'SUCCEEDED',
    });
    expect(network).toHaveBeenCalledTimes(4);
    await call(f.admin, 'delete', path.replace('/semantic', '')).expect(204);
  });
  it('invalidates vector leases and confirmations when a parser replaces legacy text', async () => {
    const network = fakeModel();
    await setting((await config(f.admin))!.modelKey).expect(204);
    const { file, path } = await add('新版退款须核对金额');
    const id = file.versionId;
    await h.adminDatabase.workspaceFileVersion.update({
      where: { id },
      data: { extractedText: '旧规则', parserRevision: null },
    });
    const key = (await status(path)).config!.modelKey;
    await build(path, key).expect(200);
    await runBatch();
    expect(await status(path)).toMatchObject({ completed: 1 });
    await call(f.admin, 'post', `/${file.id}/versions/${id}/parse`).expect(200);
    await parseFiles(h);
    const after = await status(path);
    expect(after).toMatchObject({ completed: 0, hasVectors: false, total: 1 });
    expect(after.config!.modelKey).not.toBe(key);
    await build(path, key).expect(409);
    expect(network).toHaveBeenCalledTimes(1);
    expect(
      await h.adminDatabase
        .$queryRaw`SELECT substring(v.extracted_text FROM c.start_at+1 FOR c.end_at-c.start_at) AS body FROM file_search_chunks c JOIN workspace_file_versions v ON v.id=c.version_id WHERE c.source_id=${id}::uuid`,
    ).toEqual([{ body: '新版退款须核对金额' }]);
    await call(
      f.admin,
      'delete',
      `/${file.id}/versions/${id}/knowledge`,
    ).expect(204);
  });
  it('requires explicit grants, resumes missing chunks and searches only a complete model revision', async () => {
    const network = fakeModel();
    process.env.FILE_VECTOR_ENABLED = 'false';
    expect(await config(f.admin)).toBeUndefined();
    process.env.FILE_VECTOR_ENABLED = 'true';
    const { modelKey, enabled } = (await config(f.admin))!;
    expect(enabled).toBe(false);
    expect(await config(f.employee)).toBeUndefined();
    await setting(modelKey, true, f.employee).expect(403);
    await setting(modelKey).expect(204);
    const source = await add(
      Array.from(
        { length: 11 },
        (_, i) => '## 条款' + i + '\n' + (i === 10 ? '退款需审批' : '发货要求'),
      ).join('\n'),
    );
    const initial = await status(source.path);
    expect(initial.total).toBe(11);
    const key = initial.config!.modelKey;
    await build(source.path, key, f.employee).expect(403);
    await build(source.path, modelKey).expect(409);
    expect(network).not.toHaveBeenCalled();
    const partial = await build(source.path, key).expect(200);
    expect(partial.body).toMatchObject({ completed: 0, jobStatus: 'QUEUED' });
    await runBatch();
    expect(await status(source.path)).toMatchObject({
      completed: 10,
      busy: false,
    });
    expect(await search(modelKey, '退款')).toMatchObject({
      semanticMode: 'keyword',
      total: 1,
    });
    expect(network).toHaveBeenCalledTimes(1);
    network.mockRejectedValueOnce(new Error('private transport failure'));
    await runBatch();
    expect(await status(source.path)).toMatchObject({
      completed: 10,
      busy: false,
    });
    await build(source.path, key).expect(200);
    await build(source.path, key).expect(200);
    await runBatch();
    expect(network).toHaveBeenCalledTimes(3);
    const other = await add('运费规定');
    await build(other.path, (await status(other.path)).config!.modelKey).expect(
      200,
    );
    await runBatch();
    const result = await search(modelKey, '怎么退钱');
    expect(result.semanticMode).toBe('semantic');
    expect(result.items.map((i) => i.id)).toEqual([
      source.file.id,
      other.file.id,
    ]);
    expect(result.items[0].searchHit).toMatchObject({
      heading: '条款10',
      terms: [],
    });
    expect(result.items[0]).not.toHaveProperty('entry_id');
    expect(result.items[0].excerpt).toContain('退款');
    const calls = network.mock.calls.length;
    model.assignmentVersion++;
    expect(await search(modelKey, '退款')).toMatchObject({
      semanticMode: 'keyword',
      total: 1,
    });
    expect(await config(f.employee)).toBeUndefined();
    expect(network).toHaveBeenCalledTimes(calls);
    model.assignmentVersion--;
    await setting(modelKey, false).expect(204);
    expect(await search(modelKey, '退款')).toMatchObject({
      semanticMode: 'keyword',
    });
    await call(f.admin, 'delete', source.path).expect(204);
    expect(await status(source.path)).toMatchObject({ hasVectors: false });
    expect(network).toHaveBeenCalledTimes(calls);
  });

  it('requires new consent and a full rebuild after a same-dimension model change', async () => {
    const network = fakeModel();
    const category = 'Model change';
    const hybrid = async (modelKey: string) =>
      (
        await call(f.employee, 'post', '/semantic-search')
          .send({
            library: 'COMPANY',
            category,
            q: '退钱',
            mode: 'hybrid',
            modelKey,
          })
          .expect(200)
      ).body as FilesPageDto;
    const { modelKey: old } = (await config(f.admin))!;
    await setting(old).expect(204);
    const { file, path } = await add(
      Array.from({ length: 11 }, (_, i) => '## 条款' + i + '\n退款审批').join(
        '\n',
      ),
      false,
      category,
    );
    const previous = (await status(path)).config!.modelKey;
    await build(path, previous).expect(200);
    await build(path, previous).expect(200);
    await runBatch();
    await runBatch();
    const match = {
      semanticMode: 'hybrid',
      items: [{ id: file.id, matchSource: 'semantic' }],
    };
    expect(await hybrid(old)).toMatchObject(match);
    network.mockClear();

    jest
      .spyOn(h.app.get(ModelConfigurationStore), 'resolve')
      .mockResolvedValue({
        ...model,
        model: 'replacement',
        revisionId: randomUUID(),
        assignmentVersion: 2,
      });
    const current = (await config(f.admin))!;
    expect(current.enabled).toBe(false);
    expect(current.modelKey).not.toBe(old);
    expect(await config(f.employee)).toBeUndefined();
    await setting(old).expect(409);
    await setting(current.modelKey).expect(204);
    await build(path, previous).expect(409);
    const fresh = await status(path);
    expect(fresh).toMatchObject({ total: 11, completed: 0, hasVectors: true });
    const fallback = { semanticMode: 'keyword', total: 0 };
    expect(await hybrid(current.modelKey)).toMatchObject(fallback);
    expect(network).not.toHaveBeenCalled();

    const key = fresh.config!.modelKey;
    await build(path, key).expect(200);
    await runBatch();
    expect(await status(path)).toMatchObject({
      completed: 10,
    });
    expect(await hybrid(current.modelKey)).toMatchObject(fallback);
    expect(network).toHaveBeenCalledTimes(1);
    await build(path, key).expect(200);
    await runBatch();
    expect(await status(path)).toMatchObject({
      completed: 11,
    });
    expect(await hybrid(old)).toMatchObject(fallback);
    expect(await hybrid(current.modelKey)).toMatchObject(match);
    expect(network).toHaveBeenCalledTimes(3);
    expect(
      await h.adminDatabase.$queryRaw`SELECT model_key, count(*)::int AS chunks
        FROM file_vectors WHERE source_id=${file.versionId}::uuid GROUP BY model_key`,
    ).toEqual([{ model_key: current.modelKey, chunks: 11 }]);
  });

  it('fuses authorized sources once, keeps lexical-only files and skips model calls for identifiers', async () => {
    const network = fakeModel();
    const { modelKey } = (await config(f.admin))!;
    await setting(modelKey).expect(204);
    const category = 'Returns';
    const hybrid = async (q: string) =>
      (
        await call(f.employee, 'post', '/semantic-search')
          .send({ library: 'COMPANY', category, q, mode: 'hybrid', modelKey })
          .expect(200)
      ).body as FilesPageDto;
    const indexed = await add('合同 HT-2026-00380 可申请退款', false, category);
    const local = await add(
      '合同 HT-2026-0038 退钱须主管签字',
      false,
      category,
    );
    const outside = await add('退钱须主管签字');
    for (const { path } of [indexed, outside])
      await build(path, (await status(path)).config!.modelKey).expect(200);
    await runBatch();
    await runBatch();
    network.mockClear();
    expect(await hybrid('ht-2026-0038 退款')).toMatchObject({
      semanticMode: 'keyword',
      total: 1,
      items: [{ id: local.file.id }],
    });
    expect((await hybrid('HT-2026-003')).items).toEqual([]);
    const prefix = Array.from({ length: 33 }, (_, i) => 'q' + i).join(' ');
    expect(await hybrid(prefix + ' HT-2026-0038.pdf')).toMatchObject({
      semanticMode: 'keyword',
      total: 1,
      items: [{ id: local.file.id }],
    });
    expect(network).not.toHaveBeenCalled();

    const result = await hybrid('退钱');
    expect(result).toMatchObject({
      semanticMode: 'hybrid',
      total: 2,
      items: [
        {
          id: local.file.id,
          matchSource: 'keyword',
          searchHit: { terms: ['退钱'] },
        },
        {
          id: indexed.file.id,
          matchSource: 'semantic',
          searchHit: { terms: [] },
        },
      ],
    });
    expect(network).toHaveBeenCalledTimes(1);
    expect(await hybrid('退款')).toMatchObject({
      semanticMode: 'hybrid',
      total: 1,
      items: [
        {
          id: indexed.file.id,
          matchSource: 'both',
          searchHit: { terms: ['退款'] },
        },
      ],
    });
    network.mockRejectedValueOnce(new Error('offline'));
    expect(await hybrid('退钱')).toMatchObject({
      semanticMode: 'keyword',
      total: 1,
      items: [{ id: local.file.id }],
    });
  });

  it('fences in-flight writes and isolates personal vectors even from company admins', async () => {
    const network = fakeModel();
    const { modelKey } = (await config(f.admin))!;
    await setting(modelKey).expect(204);
    const { path, file } = await add('私人退款条款', true);
    const key = (await status(path, f.employee)).config!.modelKey;
    const send = network.getMockImplementation()!;
    network.mockImplementationOnce(async (...args) => {
      await call(f.employee, 'delete', path).expect(204);
      return send(...args);
    });
    await build(path, key, f.employee).expect(200);
    await runBatch();
    const fresh = await status(path, f.employee);
    expect(fresh.hasVectors).toBe(false);
    // An open tab must not recreate a deleted index with an old confirmation.
    await build(path, key, f.employee).expect(409);
    expect(network).toHaveBeenCalledTimes(1);
    await build(path, fresh.config!.modelKey, f.employee).expect(200);
    await runBatch();
    await call(f.admin, 'get', path).expect(404);
    expect(await search(modelKey, '退钱', 'PERSONAL', f.admin)).toMatchObject({
      total: 0,
      semanticMode: 'keyword',
    });
    const actual = await search(modelKey, '退钱', 'PERSONAL');
    expect(actual).toMatchObject({
      total: 1,
      semanticMode: 'semantic',
      items: [{ id: file.id }],
    });
    const calls = network.mock.calls.length;
    await h.adminDatabase
      .$executeRaw`UPDATE ai_plans SET monthly_tokens=0 WHERE id=${planId}::uuid`;
    expect(await search(modelKey, '退款', 'PERSONAL')).toMatchObject({
      total: 1,
      semanticMode: 'keyword',
    });
    await call(f.employee, 'delete', path.replace('/semantic', '')).expect(204);
    expect(
      await h.adminDatabase
        .$queryRaw`SELECT 1 FROM file_vectors WHERE source_id=${file.versionId}::uuid`,
    ).toEqual([]);
    expect(network).toHaveBeenCalledTimes(calls);
  });

  it('opts in per library, pauses for quota and excludes deleted indexes from repairs', async () => {
    const network = fakeModel();
    const db = h.adminDatabase;
    const { modelKey } = (await config(f.admin))!;
    await setting(modelKey).expect(204);
    expect((await config(f.admin))!.automatic).toBe(false);
    await automate(modelKey, true, 'COMPANY', f.employee).expect(403);
    await automate(modelKey).expect(204);
    expect((await config(f.admin))!.automatic).toBe(true);
    const draft = (
      await call(f.admin, 'post', '')
        .field('scope', 'COMPANY')
        .field('status', 'DRAFT')
        .attach('file', Buffer.from('future'), 'draft.md')
        .expect(201)
    ).body as FileItemDto;
    await parseFiles(h);
    const draftPath = '/' + draft.id + '/versions/' + draft.versionId;
    await call(f.admin, 'put', draftPath + '/knowledge')
      .send({ category: 'Future' })
      .expect(400);
    await call(f.admin, 'post', draftPath + '/publish')
      .send({ effectiveFrom: new Date(Date.now() + 86400000).toISOString() })
      .expect(200);
    await call(f.admin, 'put', draftPath + '/knowledge')
      .send({ category: 'Future' })
      .expect(400);
    expect(
      await db.backgroundJob.count({
        where: { kind: 'KNOWLEDGE_EMBED', sourceId: draft.versionId },
      }),
    ).toBe(0);
    const privateFile = await add('个人资料', true);
    expect((await status(privateFile.path, f.employee)).jobId).toBeUndefined();
    const { path, file } = await add('自动建立');
    const queued = await status(path);
    expect(queued.jobStatus).toBe('QUEUED');
    await build(path, queued.config!.modelKey).expect(200);
    expect(
      await db.backgroundJob.count({
        where: { kind: 'KNOWLEDGE_EMBED', sourceId: file.versionId },
      }),
    ).toBe(1);
    await db.$executeRaw`UPDATE ai_plans SET monthly_tokens=0 WHERE id=${planId}::uuid`;
    await runBatch();
    expect(await status(path)).toMatchObject({
      jobStatus: 'PAUSED',
      busy: false,
      errorCode: 'AI_TENANT_QUOTA_EXHAUSTED',
    });
    expect(network).not.toHaveBeenCalled();
    await db.$executeRaw`UPDATE ai_plans SET monthly_tokens=1000000 WHERE id=${planId}::uuid`;
    const control = (action: string) =>
      call(f.admin, 'put', path)
        .send({ action, jobId: queued.jobId })
        .expect(200);
    await control('resume');
    await control('pause');
    await control('resume');
    network.mockResolvedValueOnce(new Response(null, { status: 429 }));
    await runBatch();
    expect(await status(path)).toMatchObject({
      jobStatus: 'QUEUED',
      errorCode: 'RATE_LIMITED',
    });
    await runBatch();
    expect(await status(path)).toMatchObject({
      completed: 1,
      jobStatus: 'SUCCEEDED',
    });
    await call(f.admin, 'delete', path).expect(204);
    await db.$executeRaw`DELETE FROM file_search_chunks WHERE source_id=${file.versionId}::uuid`;
    await call(f.admin, 'put', path.replace('/semantic', '/index')).expect(204);
    expect(
      await db.backgroundJob.count({
        where: { kind: 'KNOWLEDGE_EMBED', sourceId: file.versionId },
      }),
    ).toBe(1);
    await automate(modelKey, true, 'PERSONAL', f.employee).expect(204);
    const mine = await add('只有本人可见', true);
    const personal = await status(mine.path, f.employee);
    expect(personal.jobStatus).toBe('QUEUED');
    await call(f.otherEmployee, 'get', mine.path).expect(404);
    const other = await call(
      f.otherEmployee,
      'get',
      '?library=PERSONAL',
    ).expect(200);
    expect((other.body as FilesPageDto).semantic?.automatic).toBe(false);
    await automate(modelKey, false).expect(204);
    expect((await status(mine.path, f.employee)).jobStatus).toBe('QUEUED');
    await call(f.employee, 'put', mine.path)
      .send({ action: 'cancel', jobId: personal.jobId })
      .expect(200);
    expect((await status(mine.path, f.employee)).jobStatus).toBe('CANCELLED');
    for (const item of [privateFile, mine])
      await call(
        f.employee,
        'delete',
        item.path.replace('/semantic', ''),
      ).expect(204);
  });
  it('never dispatches an uncollected file, cancels deleted sources and bounds real failures', async () => {
    const network = fakeModel();
    const { modelKey } = (await config(f.admin))!;
    await setting(modelKey).expect(204);
    await automate(modelKey).expect(204);
    const plain = (
      await call(f.admin, 'post', '')
        .field('scope', 'COMPANY')
        .field('status', 'PUBLISHED')
        .attach('file', Buffer.from('未收录'), 'plain.md')
        .expect(201)
    ).body as FileItemDto;
    await parseFiles(h);
    expect(await worker.runOnce(new AbortController().signal)).toBe(false);
    const removed = await add('删除原件');
    const jobId = (await status(removed.path)).jobId!;
    await call(f.admin, 'delete', '/' + removed.file.id).expect(204);
    expect(
      await h.adminDatabase.backgroundJob.findUnique({ where: { id: jobId } }),
    ).toMatchObject({ status: 'CANCELLED' });
    const path = '/' + plain.id + '/versions/' + plain.versionId + '/knowledge';
    await call(f.admin, 'put', path).send({ category: 'Timeout' }).expect(204);
    const url = path + '/semantic';
    for (let attempt = 1; attempt <= 3; attempt++) {
      network.mockResolvedValueOnce(new Response(null, { status: 429 }));
      await runBatch();
      expect(await status(url)).toMatchObject({
        jobStatus: attempt === 3 ? 'FAILED' : 'QUEUED',
        errorCode: 'RATE_LIMITED',
        completed: 0,
        busy: false,
      });
    }
    expect(network).toHaveBeenCalledTimes(3);
  });
  it('checks automation after budget admission and fences model reassignment during dispatch', async () => {
    const network = fakeModel();
    const { modelKey } = (await config(f.admin))!;
    await setting(modelKey).expect(204);
    await automate(modelKey).expect(204);
    const legacy = await add('重建分块');
    await h.adminDatabase.workspaceFileVersion.update({
      where: { id: legacy.file.versionId },
      data: { extractedText: '旧正文', parserRevision: null },
    });
    await call(
      f.admin,
      'post',
      '/' + legacy.file.id + '/versions/' + legacy.file.versionId + '/parse',
    ).expect(200);
    await parseFiles(h);
    expect(await status(legacy.path)).toMatchObject({ jobStatus: 'QUEUED' });
    await call(f.admin, 'delete', legacy.path.replace('/semantic', '')).expect(
      204,
    );
    const { path } = await add('撤权前');
    const ledger = h.app.get(AiLedgerService);
    const reserve = ledger.reserve.bind(ledger);
    jest.spyOn(ledger, 'reserve').mockImplementationOnce(async (...args) => {
      await reserve(...args);
      await automate(modelKey, false).expect(204);
    });
    await runBatch();
    expect(network).not.toHaveBeenCalled();
    expect(await status(path)).toMatchObject({
      jobStatus: 'CANCELLED',
      completed: 0,
      busy: false,
    });
    await automate(modelKey).expect(204);
    const next = await add('切换模型');
    const send = network.getMockImplementation()!;
    network.mockImplementationOnce(async (...args) => {
      await h.adminDatabase
        .$executeRaw`UPDATE ai_model_assignments SET version=version+1 WHERE provider_id=${model.providerId}::uuid`;
      return send(...args);
    });
    await runBatch();
    expect(network).toHaveBeenCalledTimes(1);
    expect(await status(next.path)).toMatchObject({
      jobStatus: 'CANCELLED',
      completed: 0,
      busy: false,
    });
  });
  it('drops a record attachment transferred while the query is being embedded', async () => {
    const network = fakeModel();
    const { modelKey } = (await config(f.admin))!;
    await setting(modelKey).expect(204);
    const { employee, object, ownedRecord, otherEmployee } = f;
    const response = await request(h.app.getHttpServer())
      .post(
        `/api/v1/workspaces/${f.tenantA.code}/objects/${object.code}/records/${ownedRecord.id}/attachments`,
      )
      .set('Origin', 'http://localhost:3000')
      .set('Cookie', employee.cookie)
      .attach('file', Buffer.from('退款申请'), 'refund.md')
      .expect(201);
    const { id } = response.body as { id: string };
    await parseFiles(h);
    const path = `/${id}/versions/${id}/knowledge`;
    await call(employee, 'put', path).send({ category: 'Policy' }).expect(204);
    const url = path + '/semantic';
    const firstKey = (await status(url, employee)).config!.modelKey;
    await build(url, firstKey, employee).expect(200);
    const ledger = h.app.get(AiLedgerService);
    const reserve = ledger.reserve.bind(ledger);
    jest.spyOn(ledger, 'reserve').mockImplementationOnce(async (...args) => {
      await reserve(...args);
      await h.adminDatabase.record.update({
        where: { id: ownedRecord.id },
        data: { ownerMemberId: otherEmployee.memberId },
      });
    });
    await runBatch();
    expect(network).not.toHaveBeenCalled();
    await h.adminDatabase.record.update({
      where: { id: ownedRecord.id },
      data: { ownerMemberId: employee.memberId },
    });
    expect(await status(url, employee)).toMatchObject({
      jobStatus: 'CANCELLED',
      completed: 0,
    });
    await build(url, firstKey, employee).expect(409);
    await build(
      url,
      (await status(url, employee)).config!.modelKey,
      employee,
    ).expect(200);
    await runBatch();
    const send = network.getMockImplementation()!;
    network.mockImplementationOnce(async (...args) => {
      await h.adminDatabase.record.update({
        where: { id: ownedRecord.id },
        data: { ownerMemberId: otherEmployee.memberId },
      });
      return send(...args);
    });
    const result = await search(modelKey, '退款', 'PERSONAL');
    expect(result).toMatchObject({
      items: [],
      total: 0,
      categories: [],
      semanticMode: 'keyword',
    });
    await call(employee, 'get', url).expect(404);
    expect(network).toHaveBeenCalledTimes(2);
  });
});
