import { randomUUID } from 'node:crypto';
import sharp from 'sharp';
import request from 'supertest';
import { DatabaseService } from '../src/infrastructure/database/database.service';
import { InMemoryRateLimiter } from '../src/infrastructure/rate-limit/rate-limiter';
import { AiLedgerService } from '../src/modules/ai/governance/ai-ledger.service';
import { DocumentOcrService } from '../src/modules/ai/governance/document-ocr.service';
import { ModelConfigurationStore } from '../src/modules/ai/governance/model-configuration.store';
import type {
  KnowledgeConfigDto,
  KnowledgePreviewDto,
} from '../src/modules/ai/dto/knowledge.dto';
import { FakeAiProvider } from '../src/modules/ai/providers/fake-ai.provider';
import { BackgroundJobWorker } from '../src/modules/background-jobs/background-job-worker';
import { BackgroundJobsService } from '../src/modules/background-jobs/background-jobs.service';
import type {
  FileItemDto,
  FileOcrStatusDto,
  FilesPageDto,
} from '../src/modules/files/files.dto';
import { ocrHandler } from '../src/modules/files/ocr-handler';
import { parseFiles } from './helpers/parse-files';
import {
  closeCriticalHarness,
  createCriticalHarness,
  provisionCriticalFixture,
  type CriticalHarness,
  type CriticalFixture,
} from './helpers/critical-fixture';

function scan(count: number) {
  const pages = Array.from({ length: count }, (_, i) => i + 3);
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    `<< /Type /Pages /Count ${count} /Kids [${pages.map((n) => n + ' 0 R').join(' ')}] >>`,
    ...pages.map(
      () =>
        '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 280] /Resources << >> >>',
    ),
  ];
  let pdf = '%PDF-1.4\n';
  const offsets = objects.map((body, i) => {
    const at = pdf.length;
    pdf += `${i + 1} 0 obj\n${body}\nendobj\n`;
    return String(at).padStart(10, '0') + ' 00000 n \n';
  });
  return Buffer.from(
    pdf +
      `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.join('')}trailer\n<< /Root 1 0 R /Size ${objects.length + 1} >>\nstartxref\n${pdf.length}\n%%EOF\n`,
  );
}

jest.setTimeout(30000);
describe('explicit document OCR', () => {
  let h: CriticalHarness,
    f: CriticalFixture,
    worker: BackgroundJobWorker,
    png: Buffer;
  const plan = randomUUID();
  const model = {
    purpose: 'vision' as const,
    provider: 'test',
    providerId: randomUUID(),
    revisionId: randomUUID(),
    assignmentVersion: 1,
    model: 'synthetic',
    protocol: 'chat' as const,
    baseURL: 'https://models.example/v1',
    apiKey: 'synthetic',
    contextTokens: null,
    maxOutputTokens: null,
    inputPrice: '1',
    outputPrice: '2',
    currency: 'CNY',
  };
  const call = (
    method: 'get' | 'post' | 'put' | 'delete',
    path: string,
    actor = f.admin,
  ) =>
    request(h.app.getHttpServer())
      [method]('/api/v1/workspaces/' + f.tenantA.code + path)
      .set('Origin', 'http://localhost:3000')
      .set('Cookie', actor.cookie);
  const upload = async (bytes = png, name = 'scan.png') => {
    const file = (
      await call('post', '/files')
        .field('scope', 'COMPANY')
        .field('status', 'PUBLISHED')
        .attach('file', bytes, name)
        .expect(201)
    ).body as FileItemDto;
    return '/files/' + file.id + '/versions/' + file.versionId;
  };
  const status = async (path: string, actor = f.admin) =>
    (await call('get', path + '/ocr', actor).expect(200))
      .body as FileOcrStatusDto;
  async function start(path: string, actor = f.admin) {
    const { config } = await status(path, actor);
    expect(config?.model).toBe('synthetic');
    return (
      await call('post', path + '/ocr', actor)
        .send({ modelKey: config!.modelKey })
        .expect(200)
    ).body as FileOcrStatusDto;
  }
  async function run() {
    await h.adminDatabase
      .$executeRaw`UPDATE background_jobs SET due_at=now() WHERE kind='FILE_OCR' AND tenant_id=${f.tenantA.id}::uuid AND status='QUEUED'`;
    expect(await worker.runOnce(new AbortController().signal)).toBe(true);
  }
  const reply = (content: string) =>
    Response.json({
      choices: [
        {
          index: 0,
          message: { role: 'assistant', content },
          finish_reason: 'stop',
        },
      ],
      usage: { prompt_tokens: 70, completion_tokens: 8, total_tokens: 78 },
    });
  const network = jest.fn<ReturnType<typeof fetch>, Parameters<typeof fetch>>();
  beforeAll(async () => {
    h = await createCriticalHarness();
    f = await provisionCriticalFixture(h);
    png = await sharp({
      create: { width: 50, height: 20, channels: 3, background: 'white' },
    })
      .png()
      .toBuffer();
    const db = h.adminDatabase;
    await db.$executeRaw`INSERT INTO ai_model_providers(id,name,preset) VALUES(${model.providerId}::uuid,'Synthetic','test')`;
    await db.$executeRaw`INSERT INTO ai_model_revisions(id,provider_id,preset,base_url,protocol,embeddings) VALUES(${model.revisionId}::uuid,${model.providerId}::uuid,'test',${model.baseURL},'chat',false)`;
    await db.$executeRaw`UPDATE ai_model_providers SET active_revision_id=${model.revisionId}::uuid WHERE id=${model.providerId}::uuid`;
    await db.$executeRaw`INSERT INTO ai_config_models(revision_id,name,capabilities) VALUES (${model.revisionId}::uuid,${model.model},ARRAY['vision'])`;
    await db.$executeRaw`INSERT INTO ai_model_assignments(purpose,provider_id,revision_id,model_name,version) VALUES('vision',${model.providerId}::uuid,${model.revisionId}::uuid,${model.model},1)`;
    await db.$executeRaw`INSERT INTO ai_plans(id,name,features,monthly_tokens) VALUES(${plan}::uuid,${'ocr ' + plan},ARRAY['assistant','document_ocr'],1000000)`;
    await db.$executeRaw`UPDATE tenant_ai_configs SET plan_id=${plan}::uuid WHERE tenant_id=${f.tenantA.id}::uuid`;
  });
  beforeEach(async () => {
    jest.replaceProperty(process, 'env', {
      ...process.env,
      FILE_OCR_ENABLED: 'true',
      FILE_TEXT_ENABLED: 'true',
      ATTACHMENTS_STORAGE_DIR: '',
    });
    const models = h.app.get(ModelConfigurationStore);
    jest
      .spyOn(models, 'resolve')
      .mockImplementation((_, purpose) =>
        Promise.resolve(purpose === 'vision' ? model : null),
      );
    const jobs = new BackgroundJobsService(h.app.get(DatabaseService));
    worker = new BackgroundJobWorker(
      jobs,
      {
        FILE_OCR: ocrHandler(
          jobs,
          new DocumentOcrService(
            models,
            h.app.get(AiLedgerService),
            new InMemoryRateLimiter(),
          ),
        ),
      },
      async () => {},
    );
    network.mockReset().mockRejectedValue(new Error('unexpected upstream'));
    jest.spyOn(globalThis, 'fetch').mockImplementation(network);
    await h.adminDatabase
      .$executeRaw`UPDATE ai_plans SET monthly_tokens=1000000,features=ARRAY['assistant','document_ocr'] WHERE id=${plan}::uuid`;
  });
  afterEach(() => jest.restoreAllMocks());
  afterAll(async () => {
    const db = h.adminDatabase;
    await db.$executeRaw`DELETE FROM ai_model_assignments WHERE provider_id=${model.providerId}::uuid`;
    await db.$executeRaw`DELETE FROM ai_model_providers WHERE id=${model.providerId}::uuid`;
    await db.$executeRaw`UPDATE tenant_ai_configs SET plan_id=NULL WHERE plan_id=${plan}::uuid`;
    await db.$executeRaw`DELETE FROM ai_plans WHERE id=${plan}::uuid`;
    await db.$executeRaw`DELETE FROM record_attachments WHERE tenant_id=${f.tenantA.id}::uuid`;
    await db.$executeRaw`UPDATE workspace_files SET current_version_id=NULL WHERE tenant_id=${f.tenantA.id}::uuid`;
    await db.$executeRaw`DELETE FROM workspace_file_versions WHERE tenant_id=${f.tenantA.id}::uuid`;
    await db.$executeRaw`DELETE FROM workspace_files WHERE tenant_id=${f.tenantA.id}::uuid`;
    await closeCriticalHarness(h);
  });

  it('only sends confirmed images, meters, answers and replaces collected chunks', async () => {
    const path = await upload();
    expect(await parseFiles(h)).toBe(0);
    expect(await worker.runOnce(new AbortController().signal)).toBe(false);
    await call('get', path + '/ocr', f.employee).expect(403);
    await call('post', path + '/ocr')
      .send({ modelKey: '0'.repeat(64) })
      .expect(409);
    expect(network).not.toHaveBeenCalled();
    const text = '退款须由部门主管审批。';
    network.mockResolvedValueOnce(reply(text));
    await start(path);
    await run();
    expect(await status(path)).toMatchObject({
      jobStatus: 'SUCCEEDED',
      completed: 1,
      total: 1,
    });
    expect(network).toHaveBeenCalledTimes(1);
    expect(
      await h.adminDatabase
        .$queryRaw`SELECT purpose,input_tokens::int,output_tokens::int FROM ai_model_calls WHERE tenant_id=${f.tenantA.id}::uuid AND feature='document_ocr'`,
    ).toEqual([{ purpose: 'vision', input_tokens: 70, output_tokens: 8 }]);
    await call('put', path + '/knowledge')
      .send({ category: '发票' })
      .expect(204);
    const ai = '/ai/knowledge';
    const { modelKey } = (await call('get', ai).expect(200))
      .body as KnowledgeConfigDto;
    await call('put', ai).send({ enabled: true, modelKey }).expect(204);
    const input = { q: '退款由谁审批', modelKey, library: 'COMPANY' };
    const { items } = (
      await call('post', ai + '/preview', f.employee)
        .send(input)
        .expect(200)
    ).body as KnowledgePreviewDto;
    expect(items).toHaveLength(1);
    const fake = jest
      .spyOn(FakeAiProvider.prototype, 'generateKnowledge')
      .mockImplementation(async (input) => {
        await input.onSend();
        return {
          status: 'supported',
          evidence: [input.sentences.find((s) => s.text === text)!.id],
        };
      });
    await call('post', ai + '/answers', f.employee)
      .send({
        ...input,
        passages: items.map(({ fileId, versionId, hit, token }) => ({
          fileId,
          versionId,
          start: hit.start,
          token,
        })),
      })
      .expect(200);
    expect(fake).toHaveBeenCalled();
    if (process.env.TEST_FILE_VECTORS === 'true') {
      process.env.FILE_VECTOR_ENABLED = 'true';
      const db = h.adminDatabase;
      await db.$executeRaw`UPDATE ai_plans SET features=features || ARRAY['knowledge_search','knowledge_index'] WHERE id=${plan}::uuid`;
      await db.$executeRaw`UPDATE ai_model_revisions SET embeddings=true WHERE id=${model.revisionId}::uuid`;
      await db.$executeRaw`UPDATE ai_config_models SET capabilities=ARRAY['vision','embedding'] WHERE revision_id=${model.revisionId}::uuid`;
      await db.$executeRaw`INSERT INTO ai_model_assignments(purpose,provider_id,revision_id,model_name,version,dimensions) VALUES('embedding',${model.providerId}::uuid,${model.revisionId}::uuid,${model.model},1,1024)`;
      jest
        .spyOn(h.app.get(ModelConfigurationStore), 'resolve')
        .mockImplementation((_, purpose) =>
          Promise.resolve(
            purpose === 'vision'
              ? model
              : purpose === 'embedding'
                ? { ...model, purpose, dimensions: 1024 }
                : null,
          ),
        );
      const config = (await call('get', '/files?library=COMPANY').expect(200))
        .body as FilesPageDto;
      const grant = { enabled: true, modelKey: config.semantic!.modelKey };
      await call('put', '/files/semantic-access').send(grant).expect(204);
      await call('put', '/files/semantic-automation')
        .send({ ...grant, library: 'COMPANY' })
        .expect(204);
    }
    network.mockResolvedValueOnce(reply('新版收据 OCR-321'));
    await start(path);
    await run();
    expect(
      await h.adminDatabase.backgroundJob.count({
        where: {
          sourceId: path.split('/').at(-1),
          kind: 'KNOWLEDGE_EMBED',
          status: 'QUEUED',
        },
      }),
    ).toBe(process.env.TEST_FILE_VECTORS === 'true' ? 1 : 0);
    const search = async (q: string) =>
      (
        await call(
          'get',
          '/files?library=COMPANY&q=' + encodeURIComponent(q),
          f.employee,
        ).expect(200)
      ).body as FilesPageDto;
    expect((await search('退款')).items).toHaveLength(0);
    expect((await search('OCR-321')).items[0]?.searchHit).toMatchObject({
      page: 1,
    });
  });

  it('resumes a scanned PDF after quota pause and 429 without resending page one', async () => {
    const path = await upload(scan(2), 'scan.pdf');
    await parseFiles(h);
    expect(network).not.toHaveBeenCalled();
    const { jobId } = await start(path);
    network
      .mockResolvedValueOnce(reply('第一页'))
      .mockResolvedValueOnce(new Response(null, { status: 429 }))
      .mockResolvedValueOnce(reply('第二页 REF-927'));
    await run();
    expect(await status(path)).toMatchObject({
      completed: 1,
      total: 2,
      jobStatus: 'QUEUED',
    });
    await h.adminDatabase
      .$executeRaw`UPDATE ai_plans SET monthly_tokens=0 WHERE id=${plan}::uuid`;
    await run();
    expect(await status(path)).toMatchObject({
      jobStatus: 'PAUSED',
      completed: 1,
    });
    await h.adminDatabase
      .$executeRaw`UPDATE ai_plans SET monthly_tokens=1000000 WHERE id=${plan}::uuid`;
    await call('put', path + '/ocr')
      .send({ jobId, action: 'resume' })
      .expect(200);
    await run();
    expect(await status(path)).toMatchObject({
      jobStatus: 'QUEUED',
      errorCode: 'RATE_LIMITED',
    });
    await run();
    expect(network).toHaveBeenCalledTimes(3);
    expect((await call('get', path + '/text').expect(200)).body).toMatchObject({
      text: '第一页\f第二页 REF-927',
    });
    await call('put', path + '/knowledge')
      .send({ category: '合同' })
      .expect(204);
    const page = (
      await call('get', '/files?library=COMPANY&q=REF-927').expect(200)
    ).body as FilesPageDto;
    expect(page.items[0].searchHit?.page).toBe(2);
    expect(
      await h.adminDatabase.documentOcrPage.count({ where: { jobId } }),
    ).toBe(0);
  });

  it('reads a scanned record attachment under the owner and keeps prior text on an empty retry', async () => {
    const actor = f.employee;
    const { id } = (
      await call(
        'post',
        '/objects/' +
          f.object.code +
          '/records/' +
          f.ownedRecord.id +
          '/attachments',
        actor,
      )
        .attach('file', scan(1), 'record.pdf')
        .expect(201)
    ).body as { id: string };
    const path = '/files/' + id + '/versions/' + id;
    await parseFiles(h);
    expect(network).not.toHaveBeenCalled();
    await call('get', path + '/ocr', f.otherEmployee).expect(404);
    network
      .mockResolvedValueOnce(reply('原件 ABC-55'))
      .mockResolvedValueOnce(reply('   '));
    await start(path, actor);
    await run();
    expect(await status(path, actor)).toMatchObject({ jobStatus: 'SUCCEEDED' });
    await start(path, actor);
    await run();
    expect(await status(path, actor)).toMatchObject({
      jobStatus: 'FAILED',
      errorCode: 'OCR_EMPTY',
    });
    expect(
      (await call('get', path + '/text', actor).expect(200)).body,
    ).toMatchObject({ text: '原件 ABC-55' });
  });

  it('rejects unlicensed and oversized sources before dispatch', async () => {
    const path = await upload(scan(11), 'scan.pdf');
    await parseFiles(h);
    await start(path);
    await run();
    expect(await status(path)).toMatchObject({
      jobStatus: 'FAILED',
      errorCode: 'OCR_PAGE_LIMIT',
    });
    const huge = await sharp({
      create: { width: 8100, height: 4000, channels: 3, background: 'white' },
    })
      .png()
      .toBuffer();
    const image = await upload(huge);
    await start(image);
    await run();
    expect(await status(image)).toMatchObject({
      errorCode: 'OCR_INVALID_IMAGE',
    });
    const key = (await status(image)).config!.modelKey;
    await h.adminDatabase
      .$executeRaw`UPDATE ai_plans SET features=ARRAY['assistant'] WHERE id=${plan}::uuid`;
    expect((await status(image)).config).toBeUndefined();
    await call('post', image + '/ocr')
      .send({ modelKey: key })
      .expect(403);
    expect(network).not.toHaveBeenCalled();
  });

  it('binds controls to one job and aborts an in-flight request on reassignment', async () => {
    const path = await upload();
    process.env.FILE_OCR_ENABLED = 'false';
    expect((await status(path)).config).toBeUndefined();
    process.env.FILE_OCR_ENABLED = 'true';
    const { jobId } = await start(path);
    expect((await start(path)).jobId).toBe(jobId);
    await call('put', path + '/ocr')
      .send({ jobId, action: 'pause' })
      .expect(200);
    expect(await worker.runOnce(new AbortController().signal)).toBe(false);
    await call('put', path + '/ocr')
      .send({ jobId, action: 'resume' })
      .expect(200);
    let aborted = false;
    network.mockImplementationOnce(async (_, init) => {
      await h.adminDatabase
        .$executeRaw`UPDATE ai_model_assignments SET version=version+1 WHERE purpose='vision'`;
      await new Promise<void>((resolve) =>
        init?.signal?.addEventListener(
          'abort',
          () => {
            aborted = true;
            resolve();
          },
          { once: true },
        ),
      );
      return reply('过期');
    });
    try {
      await run();
      expect(aborted).toBe(true);
      expect(await status(path)).toMatchObject({ jobStatus: 'CANCELLED' });
    } finally {
      await h.adminDatabase
        .$executeRaw`UPDATE ai_model_assignments SET version=1 WHERE purpose='vision'`;
    }
  });
  it.each(['cancel', 'delete', 'plan', 'transfer'])(
    'discards late responses after %s',
    async (change) => {
      const record = change === 'transfer';
      const actor = record ? f.employee : f.admin;
      let path: string;
      if (record) {
        const { id } = (
          await call(
            'post',
            '/objects/' +
              f.object.code +
              '/records/' +
              f.ownedRecord.id +
              '/attachments',
            actor,
          )
            .attach('file', png, 'scan.png')
            .expect(201)
        ).body as { id: string };
        path = '/files/' + id + '/versions/' + id;
      } else path = await upload();
      const { jobId } = await start(path, actor);
      network.mockImplementationOnce(async () => {
        if (record)
          await h.adminDatabase.record.update({
            where: { id: f.ownedRecord.id },
            data: { ownerMemberId: f.otherEmployee.memberId },
          });
        if (change === 'cancel')
          await call('put', path + '/ocr')
            .send({ action: 'cancel', jobId })
            .expect(200);
        if (change === 'delete')
          await call('delete', path.split('/versions')[0]).expect(204);
        if (change === 'plan')
          await h.adminDatabase
            .$executeRaw`UPDATE ai_plans SET features=ARRAY['assistant'] WHERE id=${plan}::uuid`;
        return reply('不得写回');
      });
      await run();
      expect(network).toHaveBeenCalledTimes(1);
      expect(
        (
          await h.adminDatabase.backgroundJob.findUniqueOrThrow({
            where: { id: jobId },
          })
        ).status,
      ).toBe('CANCELLED');
      const where = { id: path.split('/').at(-1)! };
      const row = record
        ? await h.adminDatabase.recordAttachment.findUniqueOrThrow({ where })
        : await h.adminDatabase.workspaceFileVersion.findUniqueOrThrow({
            where,
          });
      expect(row.extractedText).toBeNull();
    },
  );
});
