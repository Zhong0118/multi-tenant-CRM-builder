jest.mock('../objects/published-object-transaction', () => ({
  resolveReadableObjectByIdInTransaction: jest.fn().mockResolvedValue({
    schema: { fields: [] },
    access: { readScope: 'ALL', updateScope: 'ALL', fields: {} },
  }),
}));
jest.mock('../objects/object-configuration-lock', () => ({
  lockRuntimeObjectConfiguration: jest.fn().mockResolvedValue(undefined),
}));
import {
  mkdtemp,
  mkdir,
  readFile,
  readdir,
  rm,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { resolveReadableObjectByIdInTransaction } from '../objects/published-object-transaction';
import { AttachmentsRepository } from './attachments.repository';
import {
  attachmentStorageKey,
  attachmentStoragePath,
} from './attachment-storage';
import type { TenantContext } from '../../common/tenancy/tenant-context';

const tenantId = '0198ad18-a74d-7b69-b81a-49a74f9a3e0d';
const memberId = '0198ad18-a74d-7b69-b81a-49a74f9a3e0e';
const userId = '0198ad18-a74d-7b69-b81a-49a74f9a3e0f';
const objectId = '0198ad18-a74d-7b69-b81a-49a74f9a3e10';
const recordId = '0198ad18-a74d-7b69-b81a-49a74f9a3e11';
const attachmentId = '0198ad18-a74d-7b69-b81a-49a74f9a3e12';

const fieldId = '0198ad18-a74d-7b69-b81a-49a74f9a3e13';
const peerId = '0198ad18-a74d-7b69-b81a-49a74f9a3e14';
const field = {
  id: fieldId,
  type: 'ATTACHMENT',
  fieldKey: 'proof',
  config: { maxFiles: 1 },
};
const context: TenantContext = {
  sessionCreatedAt: new Date(),
  userId,
  tenantId,
  tenantCode: 'tenant-a',
  memberId,
  role: 'TENANT_ADMIN',
};
const scope = { objectId, recordId };
const meta = { requestId: 'request-1' };

function sqlText(strings: TemplateStringsArray | readonly string[]) {
  return Array.from(strings).join(' ');
}

function transactionFor(options: {
  attachment?: { storageKey?: string; content?: Buffer; fieldId?: string };
  peer?: boolean;
  commitError?: Error;
  auditError?: Error;
  executeCount?: number;
  pool?: boolean;
}) {
  const tx = {
    $queryRaw: jest.fn((strings: TemplateStringsArray | readonly string[]) => {
      const sql = sqlText(strings);
      if (sql.includes('FROM tenant_members'))
        return Promise.resolve([
          { role: options.pool || options.peer ? 'EMPLOYEE' : 'TENANT_ADMIN' },
        ]);
      if (sql.includes('FROM records'))
        return Promise.resolve([
          {
            id: recordId,
            ownerMemberId: options.peer ? peerId : memberId,
            inPublicPool: options.pool ?? false,
          },
        ]);
      if (sql.includes('SELECT id FROM record_attachments'))
        return Promise.resolve(
          options.attachment ? [{ id: attachmentId }] : [],
        );
      if (sql.includes('INSERT INTO record_attachments'))
        return Promise.resolve([
          {
            id: attachmentId,
            filename: 'note.txt',
            byteSize: 6,
            createdAt: new Date(),
          },
        ]);
      if (sql.includes('storage_key AS'))
        return Promise.resolve(
          options.attachment
            ? [
                {
                  id: attachmentId,
                  filename: 'note.txt',
                  byteSize: 6,
                  createdAt: new Date(),
                  fieldId: options.attachment.fieldId ?? null,
                  position: 1,
                  content: options.attachment.content,
                  storageKey: options.attachment.storageKey,
                },
              ]
            : [],
        );
      return Promise.resolve([]);
    }),
    $executeRaw: jest.fn(() => Promise.resolve(options.executeCount ?? 1)),
  };
  const audit = {
    append: jest.fn(() =>
      options.auditError
        ? Promise.reject(options.auditError)
        : Promise.resolve(),
    ),
  };
  const runner = {
    withTenant: jest.fn(
      async (
        _context: TenantContext,
        work: (transaction: typeof tx) => Promise<unknown>,
      ) => {
        const result = await work(tx);
        if (options.commitError) throw options.commitError;
        return result;
      },
    ),
  };
  return { tx, audit, runner };
}

async function withStorage<T>(callback: (root: string) => Promise<T>) {
  const root = await mkdtemp(join(tmpdir(), 'crm-attachment-repository-'));
  const previous = process.env.ATTACHMENTS_STORAGE_DIR;
  process.env.ATTACHMENTS_STORAGE_DIR = root;
  try {
    return await callback(root);
  } finally {
    if (previous === undefined) delete process.env.ATTACHMENTS_STORAGE_DIR;
    else process.env.ATTACHMENTS_STORAGE_DIR = previous;
    await rm(root, { recursive: true, force: true });
  }
}

describe('AttachmentsRepository', () => {
  it('requires the current cell id for replacement and leaves the old file intact on rollback', async () => {
    await withStorage(async (root) => {
      const storageKey = attachmentStorageKey(tenantId, attachmentId);
      await mkdir(join(root, tenantId));
      await writeFile(attachmentStoragePath(root, storageKey), 'original');
      const fake = transactionFor({
        attachment: { fieldId, storageKey },
        commitError: new Error('rollback'),
      });
      const repository = new AttachmentsRepository(
        fake.runner as never,
        fake.audit as never,
      );
      const upload = (replaceId?: string) => {
        jest
          .mocked(resolveReadableObjectByIdInTransaction)
          .mockResolvedValueOnce({
            schema: { fields: [field] },
            access: {
              readScope: 'ALL',
              updateScope: 'ALL',
              fields: { proof: 'EDIT' },
            },
          } as never);
        return repository.create(
          context,
          scope,
          'proof.txt',
          Buffer.from('next'),
          meta,
          { fieldId, replaceId },
        );
      };
      await expect(upload()).rejects.toMatchObject({ status: 400 });
      await expect(upload(peerId)).rejects.toMatchObject({ status: 409 });
      expect(fake.tx.$executeRaw).not.toHaveBeenCalled();
      await expect(upload(attachmentId)).rejects.toThrow('rollback');
      expect(fake.audit.append).toHaveBeenCalledWith(
        fake.tx,
        expect.objectContaining({ action: 'attachment.replaced' }),
      );
      await expect(readdir(join(root, tenantId))).resolves.toEqual([
        attachmentId,
      ]);
    });
  });

  it('rechecks the selected source in the write transaction before storing a copy', async () => {
    await withStorage(async (root) => {
      const fake = transactionFor({});
      const repository = new AttachmentsRepository(
        fake.runner as never,
        fake.audit as never,
      );
      jest
        .mocked(resolveReadableObjectByIdInTransaction)
        .mockResolvedValueOnce({
          schema: { fields: [field] },
          access: {
            readScope: 'ALL',
            updateScope: 'ALL',
            fields: { proof: 'EDIT' },
          },
        } as never);
      const recheck = jest.fn().mockRejectedValue(new Error('version revoked'));
      await expect(
        repository.create(
          context,
          scope,
          'proof.txt',
          Buffer.from('copy'),
          meta,
          { fieldId },
          { fileId: attachmentId, versionId: peerId, recheck },
        ),
      ).rejects.toThrow('version revoked');
      expect(recheck).toHaveBeenCalledWith(fake.tx);
      expect(fake.audit.append).not.toHaveBeenCalled();
      await expect(readdir(root)).resolves.toEqual([]);
    });
  });

  it('applies live peer field overrides without granting access to other attachments', async () => {
    const fake = transactionFor({ peer: true, attachment: { fieldId } });
    const repository = new AttachmentsRepository(
      fake.runner as never,
      fake.audit as never,
    );
    const employee = { ...context, role: 'EMPLOYEE' } as const;
    const grant = (right: string) =>
      jest
        .mocked(resolveReadableObjectByIdInTransaction)
        .mockResolvedValueOnce({
          schema: { fields: [field] },
          access: {
            readScope: 'GROUP',
            updateScope: 'OWN',
            memberId,
            groupOwnerMemberIds: [memberId, peerId],
            fields: { proof: 'EDIT' },
            groupFieldAccess: { proof: right },
          },
        } as never);
    for (const right of ['HIDDEN', 'READ_ONLY', 'CREATE_ONLY']) {
      grant(right);
      await expect(
        repository.remove(employee, scope, attachmentId, meta),
      ).rejects.toMatchObject({ status: right === 'HIDDEN' ? 404 : 403 });
    }
    grant('EDIT');
    await expect(
      repository.create(
        employee,
        scope,
        'other.txt',
        Buffer.from('file'),
        meta,
      ),
    ).rejects.toMatchObject({ status: 404 });
    grant('EDIT');
    await expect(
      repository.order(
        employee,
        scope,
        { fieldId, ids: [attachmentId, peerId] },
        meta,
      ),
    ).rejects.toMatchObject({ status: 409 });
    expect(fake.tx.$executeRaw).not.toHaveBeenCalled();
    grant('EDIT');
    await repository.order(
      employee,
      scope,
      { fieldId, ids: [attachmentId] },
      meta,
    );
    expect(fake.audit.append).toHaveBeenCalledWith(
      fake.tx,
      expect.objectContaining({ action: 'attachment.reordered' }),
    );
  });

  it('prevents uploads by employees until the pool record is claimed', async () => {
    const fake = transactionFor({ pool: true });
    const repository = new AttachmentsRepository(
      fake.runner as never,
      fake.audit as never,
    );
    await expect(
      repository.create(
        { ...context, role: 'EMPLOYEE' },
        scope,
        'note.txt',
        Buffer.from('note'),
        meta,
      ),
    ).rejects.toMatchObject({ code: 'OBJECT_ACTION_FORBIDDEN' });
  });

  it('removes a staged disk file when the transaction callback rolls back', async () => {
    await withStorage(async (root) => {
      const fake = transactionFor({ auditError: new Error('audit failed') });
      const repository = new AttachmentsRepository(
        fake.runner as never,
        fake.audit as never,
      );
      await expect(
        repository.create(
          context,
          scope,
          'note.txt',
          Buffer.from('secret'),
          meta,
        ),
      ).rejects.toThrow('audit failed');
      await expect(readdir(join(root, tenantId))).resolves.toEqual([]);
    });
  });

  it('removes a staged disk file when transaction commit rejects', async () => {
    await withStorage(async (root) => {
      const fake = transactionFor({ commitError: new Error('commit failed') });
      const repository = new AttachmentsRepository(
        fake.runner as never,
        fake.audit as never,
      );
      await expect(
        repository.create(
          context,
          scope,
          'note.txt',
          Buffer.from('secret'),
          meta,
        ),
      ).rejects.toThrow('commit failed');
      await expect(readdir(join(root, tenantId))).resolves.toEqual([]);
    });
  });

  it('reads disk-backed attachments and legacy inline attachments', async () => {
    await withStorage(async (root) => {
      const diskKey = attachmentStorageKey(tenantId, attachmentId);
      const diskPath = attachmentStoragePath(root, diskKey);
      await mkdir(join(root, tenantId), { recursive: true });
      await writeFile(diskPath, Buffer.from('disk'));
      const disk = transactionFor({ attachment: { storageKey: diskKey } });
      const diskRepository = new AttachmentsRepository(
        disk.runner as never,
        disk.audit as never,
      );
      await expect(
        diskRepository.download(context, scope, attachmentId),
      ).resolves.toMatchObject({ content: Buffer.from('disk') });

      const legacy = transactionFor({
        attachment: { content: Buffer.from('legacy') },
      });
      const legacyRepository = new AttachmentsRepository(
        legacy.runner as never,
        legacy.audit as never,
      );
      await expect(
        legacyRepository.download(context, scope, attachmentId),
      ).resolves.toMatchObject({ content: Buffer.from('legacy') });
    });
  });

  it('returns not found when a disk-backed file is missing', async () => {
    await withStorage(async () => {
      const fake = transactionFor({
        attachment: {
          storageKey: attachmentStorageKey(tenantId, attachmentId),
        },
      });
      const repository = new AttachmentsRepository(
        fake.runner as never,
        fake.audit as never,
      );
      await expect(
        repository.download(context, scope, attachmentId),
      ).rejects.toMatchObject({ status: 404 });
    });
  });

  it('retains the file when delete transaction rolls back', async () => {
    await withStorage(async (root) => {
      const key = attachmentStorageKey(tenantId, attachmentId);
      const path = attachmentStoragePath(root, key);
      await mkdir(join(root, tenantId), { recursive: true });
      await writeFile(path, Buffer.from('delete me'));
      const fake = transactionFor({
        attachment: { storageKey: key },
        auditError: new Error('rollback'),
      });
      const repository = new AttachmentsRepository(
        fake.runner as never,
        fake.audit as never,
      );
      await expect(
        repository.remove(context, scope, attachmentId, meta),
      ).rejects.toThrow('rollback');
      await expect(readFile(path)).resolves.toEqual(Buffer.from('delete me'));
    });
  });

  it('removes the file after a successful delete transaction', async () => {
    await withStorage(async (root) => {
      const key = attachmentStorageKey(tenantId, attachmentId);
      const path = attachmentStoragePath(root, key);
      await mkdir(join(root, tenantId), { recursive: true });
      await writeFile(path, Buffer.from('delete me'));
      const fake = transactionFor({ attachment: { storageKey: key } });
      const repository = new AttachmentsRepository(
        fake.runner as never,
        fake.audit as never,
      );
      await repository.remove(context, scope, attachmentId, meta);
      await expect(readFile(path)).rejects.toThrow();
    });
  });
});
