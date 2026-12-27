import { readdir, unlink } from "node:fs/promises";
import { join } from "node:path";
import { createPoint, verifyPoint } from "./recovery-point.mjs";

// Keep the newest 24 points, plus up to seven daily and four weekly points.
// Never consider manual backups, release snapshots, partial files or symlinks.
export function expiredArchives(names) {
  const daily = new Set();
  const weekly = new Set();
  return names
    .filter((name) => /^auto-\d{8}T\d{6}Z\.tar\.gpg$/.test(name))
    .sort()
    .reverse()
    .filter((name, index) => {
      const date = name.slice(5, 13);
      const day = Date.UTC(
        +date.slice(0, 4),
        +date.slice(4, 6) - 1,
        +date.slice(6),
      );
      const week = Math.floor((day / 86400000 + 3) / 7);
      const keepDay = daily.size < 7 && !daily.has(date);
      const keepWeek = weekly.size < 4 && !weekly.has(week);
      daily.add(date);
      weekly.add(week);
      return index >= 24 && !keepDay && !keepWeek;
    });
}

export async function prune(dir, latest) {
  const files = (await readdir(dir, { withFileTypes: true }))
    .filter((entry) => entry.isFile())
    .map((entry) => entry.name);
  if (
    !files.includes(latest) ||
    files.some((file) => file.startsWith("auto-") && file > latest)
  )
    throw new Error("Missing latest backup or unexpected clock rollback");
  for (const name of expiredArchives(files)) await unlink(join(dir, name));
}

export async function capture() {
  const { point, digest, originals } = await createPoint();
  await verifyPoint(point, digest);
  console.error(
    `Verified database and ${originals} originals, manifest SHA256 ${digest}`,
  );
  console.log(point);
}
