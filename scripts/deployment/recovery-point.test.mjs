import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import {
  mkdtemp,
  mkdir,
  readFile,
  readdir,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { copyOriginal, verifyPoint } from "./recovery-point.mjs";

const sha = (data) => createHash("sha256").update(data).digest("hex");

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), "recovery-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const id = randomUUID(),
    tenant = randomUUID();
  const input = join(root, "source"),
    point = join(root, "point");
  const path = "attachments/" + tenant + "/" + id;
  await mkdir(join(input, tenant), { recursive: true });
  await mkdir(point);
  await writeFile(join(input, tenant, id), "hello");
  await writeFile(join(point, "database.dump"), "dump");
  const manifest = async (files, sourceSystemIdentifier) => {
    const value = JSON.stringify({
      version: 1,
      sourceSystemIdentifier,
      database: sha("dump"),
      files,
    });
    await writeFile(join(point, "manifest.json"), value);
    return sha(value);
  };
  return { root, point, input, id, tenant, path, manifest };
}

const sourceId = "7654321098765432101";
const drillUrl = "postgresql://owner:private@127.0.0.1:5432/drill_crm";

function offline({ root, point }, digest, url = drillUrl) {
  return spawnSync(
    process.execPath,
    [join(import.meta.dirname, "recovery-point.mjs"), "drill-offline"],
    {
      env: {
        PATH: root + ":" + process.env.PATH,
        RECOVERY_POINT: point,
        RECOVERY_SHA256: digest,
        DRILL_STORAGE_DIR: join(root, "restored"),
        DRILL_DATABASE_URL: url,
      },
      encoding: "utf8",
      timeout: 5000,
    },
  );
}

test("offline drills require authenticated cluster evidence and a dedicated loopback target", async (t) => {
  const f = await fixture(t);
  const legacy = await f.manifest([]);
  await verifyPoint(f.point, legacy);
  assert.match(
    offline(f, legacy).stderr,
    /source PostgreSQL system identifier/,
  );
  assert.match(
    offline(f, await f.manifest([], Number(sourceId))).stderr,
    /identifier/,
  );
  const digest = await f.manifest([], sourceId);
  for (const uri of [
    drillUrl.replace("127.0.0.1", "192.0.2.5"),
    drillUrl.replace("drill_crm", "crm"),
    drillUrl + "?hostaddr=192.0.2.5",
  ]) {
    const result = offline(f, digest, uri);
    assert.match(result.stderr, /loopback URI/);
    assert.doesNotMatch(result.stderr, /private/);
  }
  await f.manifest([], "7654321098765432102");
  assert.match(offline(f, digest).stderr, /Manifest checksum mismatch/);
});

test("offline restore refuses the source cluster and cleans the private copy", async (t) => {
  const f = await fixture(t);
  const digest = await f.manifest([], sourceId);
  await writeFile(
    join(f.root, "psql"),
    `#!/bin/sh
case "$*" in
  *private*) echo "password on command line" >&2; exit 1;;
  *pg_control_system*) echo ${sourceId};;
  *) echo "drill_crm|127.0.0.1|5432";;
esac
`,
    { mode: 0o700 },
  );
  await writeFile(join(f.root, "pg_restore"), "#!/bin/sh\nexit 1\n", {
    mode: 0o700,
  });
  const result = offline(f, digest);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /different PostgreSQL cluster/);
  await assert.rejects(readdir(join(f.root, "restored")), /ENOENT/);
  await writeFile(join(f.point, "database.dump"), "changed");
  assert.match(offline(f, digest).stderr, /Database checksum mismatch/);
});

test("checks every byte before restoring into a new private root", async (t) => {
  const { root, point, input, path, manifest } = await fixture(t);
  const file = await copyOriginal(input, point, path, 5);
  const digest = await manifest([file]);
  const target = join(root, "restored");
  await verifyPoint(point, digest, target);
  assert.equal(await readFile(join(target, path), "utf8"), "hello");
  await assert.rejects(verifyPoint(point, digest, target), /EEXIST/);
  await writeFile(join(point, path), "other");
  const failed = join(root, "partial");
  await assert.rejects(verifyPoint(point, digest, failed), /checksum/i);
  await assert.rejects(readdir(failed), /ENOENT/);
  assert.equal(await readFile(join(target, path), "utf8"), "hello");
  await assert.rejects(verifyPoint(point, sha("bad")), /manifest/i);
});

test("rejects missing, truncated, replaced or redirected files", async (t) => {
  const { point, input, id, tenant, path, manifest } = await fixture(t);
  await assert.rejects(copyOriginal(input, point, path, 6), /size/i);
  await assert.rejects(
    copyOriginal(input, point, "attachments/" + tenant + "/" + randomUUID(), 1),
    /ENOENT/,
  );
  const alias = randomUUID();
  await symlink(tenant, join(input, alias));
  await assert.rejects(
    copyOriginal(input, point, "attachments/" + alias + "/" + id, 5),
    /link/i,
  );
  await assert.rejects(
    copyOriginal(input, point, "avatars/../" + id, 1),
    /path/i,
  );
  const digest = await manifest([]);
  await writeFile(join(point, "database.dump"), "changed");
  await assert.rejects(verifyPoint(point, digest), /database/i);
});

test("retains old workspace versions and only the named avatar", async (t) => {
  const { point, root, input, id, tenant, manifest } = await fixture(t);
  await mkdir(join(input, "files", tenant), { recursive: true });
  await writeFile(join(input, "files", tenant, id), "version");
  await writeFile(join(input, tenant, id + ".webp"), "avatar");
  const files = await Promise.all([
    copyOriginal(input, point, "attachments/files/" + tenant + "/" + id, 7),
    copyOriginal(input, point, "avatars/" + tenant + "/" + id + ".webp", null),
  ]);
  const dest = join(root, "volumes");
  await verifyPoint(point, await manifest(files), dest);
  await assert.rejects(readFile(join(dest, "avatars", tenant, id)), /ENOENT/);
  assert.equal(
    await readFile(join(dest, "avatars", tenant, id + ".webp"), "utf8"),
    "avatar",
  );
});

test("missing client tools leave no partial dump or published point", async (t) => {
  const { root, input } = await fixture(t);
  const dir = join(root, "backups");
  const result = spawnSync(
    process.execPath,
    [join(import.meta.dirname, "recovery-point.mjs"), "create"],
    {
      env: {
        PATH: input,
        BACKUP_DIR: dir,
        ATTACHMENTS_STORAGE_DIR: input,
        AVATARS_STORAGE_DIR: input,
        DATABASE_BACKUP_URL: "postgresql://localhost:1/no_server",
      },
      encoding: "utf8",
      timeout: 5000,
    },
  );
  assert.equal(result.status, 1);
  assert.match(result.stderr, /psql/);
  assert.deepEqual(await readdir(dir), []);
});
