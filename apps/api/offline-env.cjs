// Development and manual starts use the same restricted settings as Compose.
// Never load the full API .env into the long-lived offline worker.
const { existsSync, readFileSync } = require('node:fs');
const { resolve } = require('node:path');
const { parseEnv } = require('node:util');
const path = resolve(__dirname, '../../.env');
const local = existsSync(path) ? parseEnv(readFileSync(path, 'utf8')) : {};
const allowed = new Set([
  'NODE_ENV',
  'DATABASE_URL',
  'CRM_RECOVERY_MODE',
  'FILE_TEXT_ENABLED',
  'FILE_VECTOR_ENABLED',
  'ATTACHMENTS_STORAGE_DIR',
  'BACKGROUND_WORKER_KINDS',
  'BACKGROUND_WORKER_HEARTBEAT',
  'IMPORT_WORKER_HEARTBEAT',
]);
for (const name of allowed) {
  if (local[name] !== undefined) process.env[name] ??= local[name];
}
for (const name of Object.keys(process.env)) {
  if (!allowed.has(name) && !['PATH', 'LANG', 'TZ', 'TMPDIR'].includes(name))
    delete process.env[name];
}
