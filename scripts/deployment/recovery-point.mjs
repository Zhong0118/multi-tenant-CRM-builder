// Node 24 + PostgreSQL clients. Only read UUID-based, immutable objects from
// the private volumes. Inline bytea and soft-deleted rows stay in the dump.
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import {
  copyFile,
  mkdir,
  mkdtemp,
  open,
  readFile,
  realpath,
  rename,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { createInterface } from "node:readline";

const inventory = `
SELECT json_build_array(
 CASE WHEN storage_key=tenant_id::text||'/'||id::text THEN 'attachments/'||storage_key END, byte_size)
FROM public.record_attachments WHERE deleted_at IS NULL AND storage_key IS NOT NULL
UNION ALL
SELECT json_build_array(
 CASE WHEN storage_key='files/'||tenant_id::text||'/'||id::text THEN 'attachments/'||storage_key END, byte_size)
FROM public.workspace_file_versions WHERE deleted_at IS NULL AND storage_key IS NOT NULL
UNION ALL
SELECT json_build_array('avatars/'||id::text||'/'||avatar_version::text||'.webp', NULL)
FROM public.users WHERE avatar_version IS NOT NULL;`;

function required(name) {
  if (!process.env[name]?.trim()) throw new Error("Set " + name);
  return process.env[name];
}

// PostgreSQL system identifiers exceed JavaScript's safe integer range.
function systemIdentifier(value) {
  if (
    typeof value !== "string" ||
    !/^[1-9][0-9]{0,19}$/.test(value) ||
    BigInt(value) > 0xffffffffffffffffn
  )
    throw new Error("Missing or invalid source PostgreSQL system identifier");
  return value;
}

const uuid = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
const keyPattern = new RegExp(
  `^(?:attachments/(?:files/)?${uuid}/${uuid}|avatars/${uuid}/${uuid}\\.webp)$`,
);

function assertOriginalPath(path) {
  if (typeof path !== "string" || !keyPattern.test(path))
    throw new Error("Invalid storage path or mismatched database key");
}

async function checkedFile(root, path) {
  const file = join(await realpath(root), path);
  if ((await realpath(file)) !== file || !(await stat(file)).isFile())
    throw new Error("Unexpected link or non-file in recovery data");
  return file;
}

async function sha(file) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest("hex");
}

export async function copyOriginal(source, point, path, size) {
  assertOriginalPath(path);
  const input = await checkedFile(source, path.slice(path.indexOf("/") + 1));
  const output = join(point, path);
  const bytes = (await stat(input)).size;
  if (!bytes || (size !== null && bytes !== size))
    throw new Error("Unexpected original size: " + path);
  await mkdir(dirname(output), { recursive: true, mode: 0o700 });
  await copyFile(input, output);
  if ((await stat(output)).size !== bytes)
    throw new Error("Unexpected copy size: " + path);
  return { path, sha256: await sha(output) };
}

function completed(child, command) {
  return new Promise((ok, fail) => {
    child.once("error", fail);
    child.once("close", (code) =>
      code === 0 ? ok() : fail(new Error(command + " failed")),
    );
  });
}

// The exporting session must outlive pg_dump importing its MVCC snapshot.
// Materialize metadata only. Close the transaction before copying disk bytes.
async function capture(point) {
  const url = new URL(required("DATABASE_BACKUP_URL"));
  if (
    !["postgres:", "postgresql:"].includes(url.protocol) ||
    url.searchParams.has("password")
  )
    throw new Error("Use a PostgreSQL URI without a password query parameter");
  const env = { ...process.env };
  if (url.password) {
    env.PGPASSWORD = decodeURIComponent(url.password);
    url.password = "";
  }
  const sql = spawn("psql", ["-XwqAt", "-v", "ON_ERROR_STOP=1", url.href], {
    env,
    stdio: ["pipe", "pipe", "inherit"],
  });
  // Treat a broken stdin (e.g. the session timed out during pg_dump) as
  // a failed snapshot, even if no inventory rows have arrived.
  const done = completed(sql, "psql").catch((error) => error);
  sql.stdin.on("error", () => sql.kill());
  const lines = createInterface({ input: sql.stdout })[Symbol.asyncIterator]();
  try {
    sql.stdin.write(
      "BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY; SET LOCAL row_security=off; SELECT pg_catalog.pg_export_snapshot(), system_identifier::text FROM pg_catalog.pg_control_system();\n",
    );
    const { value } = await lines.next();
    if (value === undefined) {
      const failure = await done;
      if (failure) throw failure;
    }
    const [snapshot, identifier] = (value ?? "").split("|");
    if (!/^[0-9A-F]+-[0-9A-F]+-[0-9]+$/i.test(snapshot))
      throw new Error("Cannot export PostgreSQL snapshot");
    const sourceSystemIdentifier = systemIdentifier(identifier);
    const output = await open(join(point, "database.dump"), "wx", 0o600);
    try {
      await completed(
        spawn(
          "pg_dump",
          [
            "--no-password",
            "--format=custom",
            "--snapshot=" + snapshot,
            url.href,
          ],
          { env, stdio: ["ignore", output.fd, "inherit"] },
        ),
        "pg_dump",
      );
    } finally {
      await output.close();
    }
    sql.stdin.end(inventory + "\nCOMMIT;\n");
    const files = [];
    for await (const line of lines) files.push(JSON.parse(line));
    const failure = await done;
    if (failure) throw failure;
    return { rows: files, sourceSystemIdentifier };
  } finally {
    sql.stdin.destroy();
    sql.kill();
  }
}

export async function createPoint() {
  const volumes = {
    attachments: required("ATTACHMENTS_STORAGE_DIR"),
    avatars: required("AVATARS_STORAGE_DIR"),
  };
  const root = resolve(required("BACKUP_DIR"));
  await mkdir(root, { recursive: true, mode: 0o700 });
  const temp = await mkdtemp(join(root, ".pending-"));
  try {
    const { rows, sourceSystemIdentifier } = await capture(temp);
    const files = [];
    for (const [path, size] of rows) {
      assertOriginalPath(path);
      files.push(
        await copyOriginal(volumes[path.split("/")[0]], temp, path, size),
      );
    }
    const database = await sha(join(temp, "database.dump"));
    const manifest = join(temp, "manifest.json");
    await writeFile(
      manifest,
      JSON.stringify({ version: 1, sourceSystemIdentifier, database, files }),
      { mode: 0o600 },
    );
    const digest = await sha(manifest);
    const point = join(
      root,
      "crm-" +
        new Date().toISOString().replaceAll(":", "-") +
        "-" +
        temp.slice(-6),
    );
    await rename(temp, point);
    return { point, digest, originals: files.length };
  } catch (e) {
    await rm(temp, { recursive: true, force: true });
    throw e;
  }
}

async function verifiedManifest(point, digest) {
  const manifest = await checkedFile(point, "manifest.json");
  const data = await readFile(manifest);
  if (createHash("sha256").update(data).digest("hex") !== digest)
    throw new Error("Manifest checksum mismatch");
  const manifestData = JSON.parse(data);
  if (manifestData.version !== 1 || !Array.isArray(manifestData.files))
    throw new Error("Unsupported manifest");
  return manifestData;
}

async function verifiedDump(point, database) {
  const dump = await checkedFile(point, "database.dump");
  if ((await sha(dump)) !== database)
    throw new Error("Database checksum mismatch");
  return dump;
}

async function verifyOriginals(point, files, target) {
  if (target) await mkdir(target, { mode: 0o700 }); // No merge into existing volumes.
  try {
    if (target)
      for (const volume of ["attachments", "avatars"])
        await mkdir(join(target, volume), { mode: 0o700 });
    for (const { path, sha256 } of files) {
      assertOriginalPath(path);
      const src = await checkedFile(point, path);
      const output = target ? join(target, path) : src;
      if (target) {
        await mkdir(dirname(output), { recursive: true, mode: 0o700 });
        await copyFile(src, output);
      }
      if ((await sha(output)) !== sha256)
        throw new Error("Original checksum mismatch: " + path);
    }
  } catch (e) {
    if (target) await rm(target, { recursive: true, force: true });
    throw e;
  }
}

export async function verifyPoint(point, digest, target) {
  const { database, files } = await verifiedManifest(point, digest);
  const dump = await verifiedDump(point, database);
  await verifyOriginals(point, files, target);
  return dump;
}

function offlineTarget() {
  const url = new URL(required("DRILL_DATABASE_URL"));
  if (
    !["postgres:", "postgresql:"].includes(url.protocol) ||
    !["127.0.0.1", "[::1]"].includes(url.hostname) ||
    !url.port ||
    !/^\/(?:drill_[a-zA-Z0-9_]+|[a-zA-Z0-9_]+_drill)$/.test(url.pathname) ||
    url.search ||
    url.hash
  )
    throw new Error(
      "Use a loopback URI with explicit port, drill database and no query parameters",
    );
  return url;
}

async function main(command) {
  process.umask(0o077);
  if (command === "create")
    return console.log(JSON.stringify(await createPoint()));
  if (
    !["verify", "drill", "drill-offline", "--offline-source"].includes(command)
  )
    throw new Error("Expected create, verify, drill or drill-offline");
  const point = resolve(required("RECOVERY_POINT"));
  const digest = required("RECOVERY_SHA256");
  if (command === "verify") {
    await verifyPoint(point, digest);
  } else if (command === "--offline-source") {
    // The shell entry point also checks the proof when invoked directly.
    if (point !== required("RECOVERY_POINT"))
      throw new Error("Expected an absolute, normalized recovery point path");
    const url = offlineTarget();
    if (url.password || url.href !== required("DRILL_DATABASE_URL"))
      throw new Error(
        "Expected a canonical drill URI without credentials in argv",
      );
    const { sourceSystemIdentifier, database } = await verifiedManifest(
      point,
      digest,
    );
    const source = systemIdentifier(sourceSystemIdentifier);
    await verifiedDump(point, database);
    console.log(source);
    return;
  } else {
    const target = resolve(required("DRILL_STORAGE_DIR"));
    const env = { ...process.env };
    const offline = command === "drill-offline";
    if (offline) {
      const url = offlineTarget();
      if (url.password) {
        env.PGPASSWORD = decodeURIComponent(url.password);
        url.password = "";
      }
      env.RECOVERY_POINT = point;
      env.DRILL_DATABASE_URL = url.href;
      const manifest = await verifiedManifest(point, digest);
      systemIdentifier(manifest.sourceSystemIdentifier);
      // The shell guard verifies the dump against this same digest.
      await verifyOriginals(point, manifest.files, target);
    } else {
      env.BACKUP_FILE = await verifyPoint(point, digest, target);
    }
    try {
      const child = spawn(
        join(import.meta.dirname, "restore-empty-drill-db.sh"),
        offline ? ["--offline"] : [],
        { stdio: "inherit", env },
      );
      await completed(child, "restore");
    } catch (e) {
      await rm(target, { recursive: true, force: true });
      throw e;
    }
  }
  console.log("Recovery point checksums verified");
}

if (import.meta.main)
  main(process.argv[2]).catch((e) => {
    console.error(e.message);
    process.exitCode = 1;
  });
