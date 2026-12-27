// Scheduled capture and independent retrieval. Only expose fixed stages and
// non-secret identifiers to journald, never child stderr, URLs or filenames.
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  lstat,
  mkdir,
  readFile,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { verifyPoint } from "./recovery-point.mjs";

const { env } = process;
process.umask(0o077);
let stage = "configuration";
const now = () => new Date().toISOString();

function check(condition) {
  if (!condition) throw new Error();
}

async function privatePath(path, directory = false) {
  check(isAbsolute(path));
  const s = await lstat(path);
  check(s.uid === process.getuid() && !(s.mode & 0o077));
  check(directory ? s.isDirectory() : s.isFile() && s.size > 0);
  return path;
}

async function repository() {
  const file = await privatePath(env.RESTIC_REPOSITORY_FILE);
  await privatePath(env.RESTIC_PASSWORD_FILE);
  const uri = (await readFile(file, "utf8")).trim();
  check(/^rest:https?:\/\//.test(uri) && !/[\r\n]/.test(uri));
  const url = new URL(uri.slice(5));
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  check(local ? env.BACKUP_LOCAL_DRILL === "1" : url.protocol === "https:");
}

// No inherited repository override, password command, proxy or app credentials.
function restic(args, options = {}) {
  return execFileSync("restic", ["--no-cache", ...args], {
    env: {
      PATH: env.PATH,
      RESTIC_REPOSITORY_FILE: env.RESTIC_REPOSITORY_FILE,
      RESTIC_PASSWORD_FILE: env.RESTIC_PASSWORD_FILE,
    },
    encoding: "utf8",
    stdio: "pipe",
    ...options,
  });
}

function id(value) {
  check(typeof value === "string" && /^[a-f0-9]{64}$/.test(value));
  return value;
}

function reference(value) {
  check(typeof value === "string" && /^[a-zA-Z0-9._-]{1,100}$/.test(value));
  return value;
}

function upload(tag, args, options) {
  const output = restic(
    ["backup", "--quiet", "--json", "--tag", tag, ...args],
    options,
  );
  const summary = JSON.parse(output.trim().split("\n").at(-1));
  check(summary.message_type === "summary");
  return id(summary.snapshot_id);
}

async function download({ snapshotId, digest }, target) {
  check(isAbsolute(target));
  await mkdir(target, { mode: 0o700 }); // Never merge or clean an existing directory.
  try {
    restic([
      "restore",
      id(snapshotId),
      "--verify",
      "--quiet",
      "--target",
      target,
    ]);
    await verifyPoint(target, id(digest));
  } catch (error) {
    await rm(target, { recursive: true, force: true });
    throw error;
  }
}

function receiptFor(receiptId) {
  return JSON.parse(restic(["dump", id(receiptId), "/receipt.json"]));
}

async function fetchPoint() {
  await repository();
  stage = "receipt";
  const receiptId = id(env.BACKUP_RECEIPT_ID);
  const receipt = receiptFor(receiptId);
  const { snapshotId, digest, release, escrow, snapshotAt } = receipt;
  reference(release);
  reference(escrow);
  check(new Date(snapshotAt).toISOString() === snapshotAt);
  stage = "download";
  await download(receipt, env.BACKUP_RESTORE_DIR);
  return { receiptId, snapshotId, digest, release, escrow, snapshotAt };
}

async function save(path, status) {
  const temp = path + "." + randomUUID();
  try {
    await writeFile(temp, JSON.stringify(status), { flag: "wx", mode: 0o600 });
    await rename(temp, path);
  } finally {
    await rm(temp, { force: true });
  }
}

async function run() {
  const dir = await privatePath(env.BACKUP_STATE_DIR, true);
  const path = join(dir, "status.json");
  const lock = join(dir, ".running");
  const failed = join(dir, "backup.failed");
  stage = "lock";
  try {
    await mkdir(lock, { mode: 0o700 });
  } catch (error) {
    // A manual run has no systemd failure hook. Never replace another
    // capture's status or staging; the monitor checks a running owner's PID.
    const current = await readFile(path, "utf8")
      .then(JSON.parse)
      .catch(() => null);
    if (current?.state !== "running") await writeFile(failed, "");
    throw error;
  }
  try {
    stage = "state";
    const previous = JSON.parse(
      await readFile(path, "utf8").catch((e) => {
        if (e.code !== "ENOENT") throw e;
        return "{}";
      }),
    );
    const attempt = {
      lastAttemptAt: now(),
      lastVerifiedAt: previous.lastVerifiedAt ?? null,
      snapshotAt: previous.snapshotAt ?? null,
      receiptId: previous.receiptId ?? null,
    };
    const running = async (step) => {
      stage = step;
      await save(path, {
        ...attempt,
        state: "running",
        stage,
        pid: process.pid,
      });
    };
    try {
      await running("configuration");
      await repository();
      const release = reference(env.BACKUP_RELEASE_ID);
      const escrow = reference(env.BACKUP_ESCROW_ID);
      await running("capture");
      const snapshotAt = now(); // Conservative lower bound, before pg_export_snapshot.
      const { point, digest, originals } = JSON.parse(
        execFileSync(
          process.execPath,
          [join(import.meta.dirname, "recovery-point.mjs"), "create"],
          {
            env: { ...env, BACKUP_DIR: join(lock, "capture") },
            encoding: "utf8",
            stdio: "pipe",
          },
        ),
      );
      await running("upload");
      const snapshotId = upload("crm-point", ["."], { cwd: point });
      // Free the working copy before retrieving the encrypted remote snapshot.
      await rm(join(lock, "capture"), { recursive: true });
      await running("readback");
      const receipt = {
        snapshotId,
        digest,
        originals,
        release,
        escrow,
        snapshotAt,
      };
      await download(receipt, join(lock, "readback"));
      // A second, tiny snapshot indexes only points that passed remote readback.
      // This is recoverable even when the sender and its logs disappear.
      await running("receipt");
      const receiptId = upload(
        "crm-verified",
        ["--stdin", "--stdin-filename", "receipt.json"],
        {
          input: JSON.stringify(receipt),
        },
      );
      check(JSON.stringify(receiptFor(receiptId)) === JSON.stringify(receipt));
      await running("cleanup");
      await rm(join(lock, "readback"), { recursive: true });
      const success = {
        ...receipt,
        receiptId,
        lastVerifiedAt: now(),
        lastAttemptAt: attempt.lastAttemptAt,
      };
      stage = "state";
      await save(path, { ...success, state: "ok", stage: "verified" });
      await rm(failed, { force: true });
      return success;
    } catch (error) {
      await save(path, { ...attempt, state: "failed", stage });
      throw error;
    }
  } finally {
    await rm(lock, { recursive: true, force: true });
  }
}

try {
  check(["run", "fetch"].includes(process.argv[2]));
  console.log(
    JSON.stringify(await (process.argv[2] === "run" ? run() : fetchPoint())),
  );
} catch {
  console.error("CRM backup failed at " + stage);
  process.exitCode = 1;
}
