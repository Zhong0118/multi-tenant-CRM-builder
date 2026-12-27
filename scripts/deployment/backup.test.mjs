import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), "crm-backup-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const env = {
    PATH: dir, // No real clients or network in these negative tests.
    BACKUP_STATE_DIR: dir,
    BACKUP_RELEASE_ID: "test",
    BACKUP_ESCROW_ID: "test-v1",
    RESTIC_REPOSITORY_FILE: join(dir, "repository"),
    RESTIC_PASSWORD_FILE: join(dir, "password"),
    BACKUP_RESTORE_DIR: join(dir, "restore"),
    BACKUP_RECEIPT_ID: "a".repeat(64),
    DATABASE_BACKUP_URL: "postgresql://crm:private@localhost:1/source",
    ATTACHMENTS_STORAGE_DIR: dir,
    AVATARS_STORAGE_DIR: dir,
  };
  await writeFile(
    env.RESTIC_REPOSITORY_FILE,
    "rest:https://user:private@example.invalid/vault",
    { mode: 0o600 },
  );
  await writeFile(env.RESTIC_PASSWORD_FILE, "private", { mode: 0o600 });
  const run = (action, stage) => {
    const result = spawnSync(
      process.execPath,
      [join(import.meta.dirname, "backup.mjs"), action],
      { env, encoding: "utf8", timeout: 5000 },
    );
    assert.equal(result.status, 1);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr.trim(), "CRM backup failed at " + stage);
  };
  return { dir, env, run, state: join(dir, "status.json") };
}

test("failed captures preserve the last verified receipt and remove plaintext staging", async (t) => {
  const { dir, run, state, env } = await fixture(t);
  const previous = {
    lastVerifiedAt: "2026-12-26T10:01:00Z",
    snapshotAt: "2026-12-26T10:00:00Z",
    receiptId: env.BACKUP_RECEIPT_ID,
  };
  await writeFile(state, JSON.stringify({ ...previous, state: "ok" }));
  run("run", "capture");
  const { lastAttemptAt, ...status } = JSON.parse(await readFile(state));
  assert.ok(Date.parse(lastAttemptAt));
  assert.deepEqual(status, { ...previous, state: "failed", stage: "capture" });
  assert.deepEqual((await readdir(dir)).sort(), [
    "password",
    "repository",
    "status.json",
  ]);
  await writeFile(env.RESTIC_REPOSITORY_FILE, "rest:http://example.invalid");
  run("run", "configuration");
  await writeFile(env.RESTIC_REPOSITORY_FILE, "rest:http://127.0.0.1:8000");
  run("run", "configuration");
});

test("overlap cannot replace status or remove another capture's files", async (t) => {
  const { dir, run, state } = await fixture(t);
  await mkdir(join(dir, ".running"));
  await writeFile(state, "active");
  run("run", "lock");
  assert.equal(await readFile(state, "utf8"), "active");
  assert.ok((await readdir(dir)).includes(".running"));
});

test("fetch pins the receipt, refuses existing targets and rejects damaged downloads", async (t) => {
  const { dir, run, env } = await fixture(t);
  const receipt = {
    snapshotId: "b".repeat(64),
    digest: "c".repeat(64),
    snapshotAt: new Date().toISOString(),
    release: "test",
    escrow: "v1",
  };
  await writeFile(
    join(dir, "restic"),
    `#!/bin/sh
if [ "$2" = dump ]; then echo '${JSON.stringify(receipt)}'; exit 0; fi
[ "$7" = "${env.BACKUP_RESTORE_DIR}" ] || exit 1
echo damaged > "$7/manifest.json"
`,
    { mode: 0o700 },
  );
  const id = env.BACKUP_RECEIPT_ID;
  env.BACKUP_RECEIPT_ID = "latest";
  run("fetch", "receipt");
  env.BACKUP_RECEIPT_ID = id;
  run("fetch", "download");
  await assert.rejects(readdir(env.BACKUP_RESTORE_DIR), /ENOENT/);
  await mkdir(env.BACKUP_RESTORE_DIR);
  await writeFile(join(env.BACKUP_RESTORE_DIR, "keep"), "original");
  run("fetch", "download");
  assert.deepEqual(await readdir(env.BACKUP_RESTORE_DIR), ["keep"]);
});
