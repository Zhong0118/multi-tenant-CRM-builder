import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { startAiWorker } from './ai-worker';
import { DatabaseService } from './infrastructure/database/database.service';

afterEach(() => jest.restoreAllMocks());

it('disables model polling during recovery and rejects mixed or offline kinds', async () => {
  jest.replaceProperty(process, 'env', { CRM_RECOVERY_MODE: 'true' });
  const init = jest.spyOn(DatabaseService.prototype, 'onModuleInit');
  await startAiWorker();
  Object.assign(process.env, {
    CRM_RECOVERY_MODE: 'false',
    REDIS_URL: 'redis://localhost',
    AI_MODEL_KEYRING: 'fixture',
    FILE_VECTOR_ENABLED: 'true',
  });
  for (const kind of ['FILE_PARSE', 'KNOWLEDGE_EMBED,FILE_PARSE', 'FILE_OCR']) {
    process.env.BACKGROUND_WORKER_KINDS = kind;
    await expect(startAiWorker()).rejects.toThrow(
      'Invalid AI worker configuration',
    );
  }
  expect(init).not.toHaveBeenCalled();
});

it.each(['ai-worker-env', 'offline-env'])(
  'restricts %s to the intended network boundary',
  (name) => {
    const keys = execFileSync(
      process.execPath,
      [
        '--require',
        join(__dirname, '..', name + '.cjs'),
        '-e',
        'console.log(Object.keys(process.env).join(","))',
      ],
      {
        encoding: 'utf8',
        env: {
          DATABASE_URL: 'test',
          REDIS_URL: 'test',
          AI_MODEL_KEYRING: 'test',
          AI_API_KEY: 'test',
          DATABASE_ADMIN_URL: 'test',
          ATTACHMENTS_STORAGE_DIR: 'test',
          FILE_OCR_ENABLED: 'false',
          SMTP_PASSWORD: 'test',
        },
      },
    )
      .trim()
      .split(',');
    expect(keys).toContain('DATABASE_URL');
    for (const key of ['AI_API_KEY', 'DATABASE_ADMIN_URL', 'SMTP_PASSWORD'])
      expect(keys).not.toContain(key);
    expect(keys.includes('ATTACHMENTS_STORAGE_DIR')).toBe(
      name === 'offline-env',
    );
    for (const key of ['REDIS_URL', 'AI_MODEL_KEYRING'])
      expect(keys.includes(key)).toBe(name === 'ai-worker-env');
  },
);

it('allows the storage path only for OCR and rejects import/parse mixes even with both flags', async () => {
  const env = {
    FILE_OCR_ENABLED: 'true',
    FILE_VECTOR_ENABLED: 'true',
    ATTACHMENTS_STORAGE_DIR: '/files',
    AI_MODEL_KEYRING: 'fixture',
    REDIS_URL: 'redis://localhost',
  };
  const read = (name: string) =>
    execFileSync(
      process.execPath,
      [
        '--require',
        join(__dirname, '..', name + '.cjs'),
        '-e',
        'console.log(process.env.FILE_OCR_ENABLED,process.env.ATTACHMENTS_STORAGE_DIR)',
      ],
      { encoding: 'utf8', env },
    ).trim();
  expect(read('ai-worker-env')).toBe('true /files');
  expect(read('offline-env')).toBe('undefined /files');
  jest.replaceProperty(process, 'env', env);
  for (const kind of [
    'FILE_OCR,FILE_PARSE',
    'FILE_OCR,IMPORT',
    'RECORD_IMPORT',
  ]) {
    process.env.BACKGROUND_WORKER_KINDS = kind;
    await expect(startAiWorker()).rejects.toThrow(
      'Invalid AI worker configuration',
    );
  }
});
