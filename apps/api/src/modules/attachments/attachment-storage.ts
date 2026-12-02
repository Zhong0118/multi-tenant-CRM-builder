import { mkdir, rename, rm, writeFile } from 'node:fs/promises';
import { join, resolve, sep } from 'node:path';

import { ApiException } from '../../common/errors/api.exception';

export function attachmentStorageRoot() {
  const root = process.env.ATTACHMENTS_STORAGE_DIR?.trim();
  if (!root && process.env.NODE_ENV === 'production')
    throw new ApiException('VALIDATION_FAILED', 500, {
      message: '附件存储未配置。',
    });
  return root;
}

const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function attachmentStorageKey(tenantId: string, attachmentId: string) {
  if (!UUID.test(tenantId) || !UUID.test(attachmentId))
    throw new Error('Invalid attachment storage key');
  return `${tenantId}/${attachmentId}`;
}

export function attachmentStoragePath(root: string, key: string) {
  const [tenantId, attachmentId, ...rest] = key.split('/');
  if (rest.length || !tenantId || !attachmentId)
    throw new Error('Invalid attachment storage key');
  const canonicalKey = attachmentStorageKey(tenantId, attachmentId);
  const base = resolve(root);
  const path = resolve(base, canonicalKey);
  if (path !== base && !path.startsWith(`${base}${sep}`))
    throw new Error('Invalid attachment storage key');
  return path;
}

export function workspaceStorageKey(tenantId: string, versionId: string) {
  return 'files/' + attachmentStorageKey(tenantId, versionId);
}
export function workspaceStoragePath(
  root: string,
  key: string,
  tenantId: string,
  versionId: string,
) {
  if (key !== workspaceStorageKey(tenantId, versionId))
    throw new Error('Invalid workspace file storage key');
  return attachmentStoragePath(
    join(root, 'files'),
    attachmentStorageKey(tenantId, versionId),
  );
}

export async function writeAttachmentFile(
  root: string,
  key: string,
  content: Buffer,
) {
  return writePrivateFile(attachmentStoragePath(root, key), content);
}
export async function writePrivateFile(path: string, content: Buffer) {
  await mkdir(join(path, '..'), { recursive: true, mode: 0o700 });
  const temp = `${path}.${process.pid}.${Date.now()}.tmp`;
  try {
    await writeFile(temp, content, { mode: 0o600, flag: 'wx' });
    await rename(temp, path);
  } finally {
    await rm(temp, { force: true });
  }
}
