import { randomUUID } from "node:crypto";
import {
  lstat,
  readFile,
  rename,
  statfs,
  unlink,
  writeFile,
} from "node:fs/promises";
import { isAbsolute, join } from "node:path";

const codes = [
  "backup_failed",
  "backup_unverified",
  "backup_stale",
  "disk_low",
  "disk_unavailable",
  "api_unready",
];

function endpoint(value) {
  const url = new URL(value);
  if (url.username || url.password) throw new Error();
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if (url.protocol !== "https:" && !(local && url.protocol === "http:"))
    throw new Error();
  return url;
}

function positive(value) {
  if (!/^[1-9]\d*$/.test(value) || !Number.isSafeInteger(Number(value)))
    throw new Error();
  return Number(value);
}

async function load(path) {
  try {
    return JSON.parse(await readFile(path, "utf8"));
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
}

function validTime(value) {
  return (
    typeof value === "string" &&
    /^\d{4}-\d\d-\d\dT/.test(value) &&
    Date.parse(value) <= Date.now()
  );
}

function captureAlive(pid) {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0); // Probe only, never signal the capture process.
    return true;
  } catch {
    return false;
  }
}

async function backupIssues(dir, maxAge, previous) {
  const status = await load(join(dir, "status.json")).catch(() => null);
  const issues = [];
  // A timeout or failed launch can leave a perfectly fresh, older receipt.
  const failed = await lstat(join(dir, "backup.failed")).catch((err) => {
    if (err.code !== "ENOENT") throw err;
  });
  const { state, pid, lastVerifiedAt, snapshotAt } = status ?? {};
  if (
    failed ||
    state === "failed" ||
    (state === "running" &&
      (!captureAlive(pid) || previous.includes("backup_failed")))
  )
    issues.push("backup_failed");
  if (
    !["ok", "failed", "running"].includes(state) ||
    !validTime(lastVerifiedAt) ||
    !validTime(snapshotAt) ||
    Date.parse(snapshotAt) > Date.parse(lastVerifiedAt)
  )
    issues.push("backup_unverified");
  else if (Date.now() - Date.parse(snapshotAt) > maxAge * 1000)
    issues.push("backup_stale");
  return issues;
}

async function ready(url) {
  try {
    const res = await fetch(url, {
      redirect: "error",
      signal: AbortSignal.timeout(5000),
    });
    if (res.status !== 200) {
      await res.body?.cancel();
      return false;
    }
    const body = await res.json();
    return body.status === "ok" && body.service === "api";
  } catch {
    return false;
  }
}

async function save(path, state) {
  const temp = path + "." + randomUUID();
  try {
    await writeFile(temp, JSON.stringify(state), { flag: "wx", mode: 0o600 });
    await rename(temp, path);
  } catch (error) {
    await unlink(temp).catch(() => {});
    throw error;
  }
}

async function deliver(url, path, state) {
  // Rebuild from known fields. Never send raw errors, paths, URLs or backup metadata.
  const { issues, resolved, at } = state;
  const payload = {
    source: "crm-backup",
    event: issues.length ? "alert" : "recovery",
    issues,
    resolved,
    at,
  };
  const res = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    redirect: "error",
    signal: AbortSignal.timeout(5000),
    body: JSON.stringify(payload),
  });
  await res.body?.cancel();
  if (!res.ok) throw new Error();
  await save(path, { ...state, pending: false });
}

async function monitor(env) {
  const dir = env.BACKUP_STATE_DIR;
  const disk = env.BACKUP_DISK_DIR ?? dir;
  if (!isAbsolute(dir) || !isAbsolute(disk)) throw new Error();
  const webhook = endpoint(env.BACKUP_ALERT_WEBHOOK_URL);
  const probe = env.BACKUP_READY_URL && endpoint(env.BACKUP_READY_URL);
  const heartbeat =
    env.BACKUP_HEARTBEAT_URL && endpoint(env.BACKUP_HEARTBEAT_URL);
  const maxAge = positive(env.BACKUP_MAX_AGE_SECONDS ?? 4500);
  const minFree = positive(env.BACKUP_MIN_FREE_BYTES ?? 1073741824);

  const path = join(dir, "monitor.json");
  const last = await load(path);
  if (last !== null) {
    if (
      ![last.issues, last.resolved].every(
        (list) =>
          Array.isArray(list) && list.every((code) => codes.includes(code)),
      ) ||
      typeof last.pending !== "boolean" ||
      new Date(last.at).toISOString() !== last.at
    )
      throw new Error();
    if (last.pending) await deliver(webhook, path, last);
  }
  const previous = last?.issues ?? [];
  const issues = await backupIssues(dir, maxAge, previous);
  try {
    const { bavail, bsize } = await statfs(disk, { bigint: true });
    if (bavail * bsize < BigInt(minFree)) issues.push("disk_low");
  } catch {
    issues.push("disk_unavailable");
  }
  if (probe && !(await ready(probe))) issues.push("api_unready");

  console.log("backup monitor", issues.join(",") || "ok");
  if (issues.join() !== previous.join()) {
    const resolved = previous.filter((code) => !issues.includes(code));
    const state = {
      issues,
      resolved,
      at: new Date().toISOString(),
      pending: true,
    };
    // Retain undelivered alerts even if the next probe sees a healthy service.
    try {
      await save(path, state);
    } catch (error) {
      // Still attempt notification if the monitored volume has filled up.
      if (!["ENOSPC", "EDQUOT"].includes(error.code)) throw error;
    }
    await deliver(webhook, path, state);
  }
  // An independent receiver can also detect loss of this host or timer.
  if (!issues.length && heartbeat) {
    const res = await fetch(heartbeat, {
      method: "POST",
      redirect: "error",
      signal: AbortSignal.timeout(5000),
    });
    await res.body?.cancel();
    if (!res.ok) throw new Error();
  }
  return issues.length ? 1 : 0;
}

process.exitCode = await monitor(process.env).catch(() => {
  console.error(
    "backup monitor failed; check configuration, state, webhook and heartbeat delivery",
  );
  return 2;
});
