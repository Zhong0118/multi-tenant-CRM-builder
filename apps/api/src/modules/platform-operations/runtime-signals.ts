import { Injectable } from '@nestjs/common';
import type { RequestHandler } from 'express';
import { stat } from 'node:fs/promises';
import type { RuntimeStatus } from './platform-operations.types';

// Snapshot on demand. Store only timing data in a process-local ring, including
// neither routes nor request/response fields. No writes to PostgreSQL or Redis.
const CAPACITY = 500;
const WINDOW_MS = 5 * 60_000;

@Injectable()
export class ApiResponseTimes {
  private readonly recent: { at: number; ms: number }[] = [];
  private cursor = 0;

  readonly observe: RequestHandler = (req, res, next) => {
    if (
      req.method !== 'OPTIONS' &&
      req.path.startsWith('/api/v1/') &&
      !/^\/api\/v1\/(?:health(?:\/ready)?|platform\/runtime-status)\/?$/.test(
        req.path,
      )
    ) {
      const start = performance.now();
      res.once('finish', () => {
        const at = performance.now();
        this.record(at, at - start);
      });
    }
    next();
  };

  record(at: number, ms: number) {
    this.recent[this.cursor] = { at, ms };
    this.cursor = (this.cursor + 1) % CAPACITY;
  }

  snapshot(now = performance.now()): RuntimeStatus['apiResponse'] {
    const values = this.recent
      .filter(({ at }) => at > now - WINDOW_MS)
      .map(({ ms }) => ms)
      .sort((a, b) => a - b);
    const count = values.length;
    return {
      count,
      p95Ms: count ? Math.ceil(values[Math.ceil(count * 0.95) - 1]) : null,
    };
  }
}

export async function importWorkerStatus(
  file: string | undefined,
  recovery: boolean,
): Promise<RuntimeStatus['services'][number]> {
  const service = { key: 'importWorker', label: '后台导入' } as const;
  if (recovery)
    return { ...service, status: 'PAUSED', detail: '恢复模式下暂停导入。' };
  if (!file)
    return {
      ...service,
      status: 'UNAVAILABLE',
      detail: '未接入导入进程的心跳。',
    };
  // A successful empty queue poll also produces a heartbeat. Do not infer
  // successful imports, queue size or the state of any individual tenant.
  const beat = await stat(file).catch(() => null);
  if (!beat?.isFile()) {
    return {
      ...service,
      status: 'ACTION_REQUIRED',
      detail: '未读到心跳，请检查导入进程和共享卷。',
    };
  }
  const age = Date.now() - beat.mtimeMs;
  if (age < -1000 || age > 30_000) {
    return {
      ...service,
      status: 'ACTION_REQUIRED',
      detail: '心跳时间异常或已超过 30 秒，请检查导入进程。',
    };
  }
  return {
    ...service,
    status: 'READY',
    detail: `最近一次成功轮询在 ${Math.max(0, Math.floor(age / 1000))} 秒前`,
  };
}
