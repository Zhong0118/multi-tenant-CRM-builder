import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { promisify } from "node:util";

const cli = join(import.meta.dirname, "backup-monitor.mjs");
const execute = promisify(execFile);

async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), "backup-monitor-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const calls = [];
  const response = { ready: 200, hook: 204, beats: 0 };
  const server = createServer(async (req, res) => {
    res.setHeader("location", "/unexpected");
    if (req.url === "/ready" && req.method === "GET") {
      res.writeHead(response.ready);
      res.end(JSON.stringify({ status: "ok", service: "api" }));
    } else if (req.url === "/heartbeat" && req.method === "POST") {
      response.beats++;
      res.writeHead(204).end();
    } else if (req.url === "/hook?secret=private" && req.method === "POST") {
      let body = "";
      for await (const chunk of req) body += chunk;
      assert.equal(req.headers["content-type"], "application/json");
      calls.push(JSON.parse(body));
      res.writeHead(response.hook).end();
    } else {
      assert.fail("unexpected request or followed redirect");
    }
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => server.close());
  const base = "http://127.0.0.1:" + server.address().port;
  const status = async (state = "ok", age = 0, pid) => {
    const now = new Date().toISOString();
    await writeFile(
      join(dir, "status.json"),
      JSON.stringify({
        lastAttemptAt: now,
        lastVerifiedAt: now,
        snapshotAt: new Date(Date.parse(now) - age * 1000).toISOString(),
        state,
        pid,
        stage: "private",
      }),
    );
  };
  const run = async (expected, overrides) => {
    const env = {
      BACKUP_STATE_DIR: dir,
      BACKUP_ALERT_WEBHOOK_URL: base + "/hook?secret=private",
      BACKUP_READY_URL: base + "/ready",
      BACKUP_MIN_FREE_BYTES: "1",
      BACKUP_HEARTBEAT_URL: base + "/heartbeat",
      ...overrides,
    };
    const result = await execute(process.execPath, [cli], { env }).catch(
      (e) => e,
    );
    assert.equal(result.code ?? 0, expected, result.stdout + result.stderr);
    assert.doesNotMatch(
      result.stdout + result.stderr + JSON.stringify(calls),
      /private/,
    );
  };
  return { dir, status, run, response, calls };
}

test("backup failure stays open through retries and recovers exactly once", async (t) => {
  const { status, run, calls } = await fixture(t);
  await status();
  await run(0);
  assert.equal(calls.length, 0);
  await status("failed");
  await run(1);
  await status("running");
  await run(1);
  await status();
  await run(0);
  await run(0);
  assert.deepEqual(
    calls.map(({ at, ...body }) => body),
    [
      {
        source: "crm-backup",
        event: "alert",
        issues: ["backup_failed"],
        resolved: [],
      },
      {
        source: "crm-backup",
        event: "recovery",
        issues: [],
        resolved: ["backup_failed"],
      },
    ],
  );
});

async function lockFailure(dir) {
  await assert.rejects(
    execute(
      process.execPath,
      [join(import.meta.dirname, "backup.mjs"), "run"],
      {
        env: { BACKUP_STATE_DIR: dir, PATH: dir },
      },
    ),
    /failed at lock/,
  );
}

test("a leftover lock cannot mask a failed start behind a fresh receipt", async (t) => {
  const { dir, status, run, calls, response } = await fixture(t);
  await status("ok", 3600);
  await mkdir(join(dir, ".running"));
  await lockFailure(dir);
  await run(1);
  assert.equal(response.beats, 0);
  assert.deepEqual(calls[0].issues, ["backup_failed"]);
});

test("a killed capture and leftover lock never send healthy heartbeats", async (t) => {
  const { dir, status, run, calls, response } = await fixture(t);
  const owner = spawn(process.execPath, ["-e", "setInterval(() => {}, 60000)"]);
  t.after(() => {
    if (owner.signalCode === null) owner.kill();
  });
  await mkdir(join(dir, ".running"));
  await status("running", 3600, owner.pid);
  await lockFailure(dir);
  await run(0);
  assert.equal(response.beats, 1);
  const exited = once(owner, "exit");
  owner.kill("SIGKILL");
  await exited;
  await run(1);
  await lockFailure(dir);
  await run(1);
  await status("running", 3600, process.pid);
  await run(1);
  assert.equal(response.beats, 1);
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].issues, ["backup_failed"]);
});

test("a service failure before status update stays open until verified success", async (t) => {
  const { dir, status, run, calls, response } = await fixture(t);
  await status("ok", 3600);
  const failure = join(dir, "backup.failed");
  await writeFile(failure, "");
  await run(1);
  await status("running", 3600, process.pid);
  await run(1);
  assert.equal(response.beats, 0);
  await status();
  await run(1);
  await rm(failure);
  await run(0);
  await run(0);
  assert.deepEqual(
    calls.map((call) => call.event),
    ["alert", "recovery"],
  );
  assert.deepEqual(calls[0].issues, ["backup_failed"]);
});

test("age uses snapshot time; disk and readiness failures resolve independently", async (t) => {
  const { status, run, calls, response } = await fixture(t);
  await status("ok", 120);
  response.ready = 503;
  const limits = {
    BACKUP_MAX_AGE_SECONDS: "60",
    BACKUP_MIN_FREE_BYTES: String(Number.MAX_SAFE_INTEGER),
  };
  await run(1, limits);
  await run(1, limits);
  assert.equal(calls.length, 1);
  assert.equal(response.beats, 0);
  assert.deepEqual(calls[0].issues, [
    "backup_stale",
    "disk_low",
    "api_unready",
  ]);
  response.ready = 302;
  await run(1);
  assert.deepEqual(calls[1].issues, ["api_unready"]);
  assert.deepEqual(calls[1].resolved, ["backup_stale", "disk_low"]);
  response.ready = 200;
  await run(0);
  assert.equal(calls[2].event, "recovery");
  assert.equal(response.beats, 1);
});

test("undelivered alert survives a restart and is retried before recovery", async (t) => {
  const { status, run, calls, response, dir } = await fixture(t);
  response.hook = 503;
  await run(2);
  assert.deepEqual(calls[0].issues, ["backup_unverified"]);
  assert.doesNotMatch(
    await readFile(join(dir, "monitor.json"), "utf8"),
    /private/,
  );
  await status();
  response.hook = 307;
  await run(2);
  response.hook = 204;
  await run(0);
  assert.deepEqual(calls[0], calls[1]);
  assert.deepEqual(calls[1], calls[2]);
  assert.equal(calls[3].event, "recovery");
});

test("rejects insecure destinations and invalid configuration before sending", async (t) => {
  const { run, calls } = await fixture(t);
  await run(2, { BACKUP_READY_URL: "http://example.invalid/" });
  await run(2, { BACKUP_ALERT_WEBHOOK_URL: "http://example.invalid/" });
  await run(2, { BACKUP_STATE_DIR: "." });
  await run(2, { BACKUP_MAX_AGE_SECONDS: "0" });
  assert.equal(calls.length, 0);
});
