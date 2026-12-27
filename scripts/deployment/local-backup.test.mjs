import assert from "node:assert/strict";
import { mkdtemp, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { expiredArchives, prune } from "./local-backup.mjs";

test("only verified, recent hourly, daily and weekly slots are rotated", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "crm-retention-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const hours = Array.from(
    { length: 24 * 35 },
    (_, i) =>
      "auto-" +
      new Date(Date.UTC(2026, 11, 27, 23 - i))
        .toISOString()
        .slice(0, 19)
        .replace(/[:-]/g, "") +
      "Z.tar.gpg",
  );
  const drop = new Set(expiredArchives(hours));
  assert.ok(hours.slice(0, 24).every((x) => !drop.has(x)));
  assert.ok(!drop.has(hours[6 * 24]));
  assert.ok(!drop.has(hours[21 * 24]));
  assert.ok(drop.has(hours[24 * 34]));
  assert.ok(hours.length - drop.size <= 35);
  const files = [
    ...hours.slice(0, 50),
    "pre-pr",
    ".pending.123",
    "manual.tar.gpg",
  ];
  for (const name of files) await writeFile(join(dir, name), "test");
  await symlink("pre-pr", join(dir, hours[66]));
  await assert.rejects(prune(dir, hours[1]));
  assert.equal((await readdir(dir)).length, files.length + 1);
  await prune(dir, hours[0]);
  const remaining = await readdir(dir);
  for (const name of [
    hours[0],
    hours[24],
    hours[66],
    "pre-pr",
    ".pending.123",
    "manual.tar.gpg",
  ])
    assert.ok(remaining.includes(name));
  assert.ok(!remaining.includes(hours[25]));
});
