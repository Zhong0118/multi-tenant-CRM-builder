import { setTimeout as sleep } from 'node:timers/promises';

export function workerDatabaseUrl(value: string | undefined): string {
  const parsed = value && URL.parse(value);
  if (
    !parsed ||
    !['postgresql:', 'postgres:'].includes(parsed.protocol) ||
    parsed.username !== 'crm_app'
  ) {
    throw new Error('Set DATABASE_URL to the restricted crm_app connection');
  }
  return value;
}

// Poll in series. Shutdown interrupts only the idle wait, never an open batch.
// The job's own retry count and lease are managed inside runOnce.
export function pollImports(
  runOnce: () => Promise<boolean>,
  signal: AbortSignal,
) {
  return pollWorker(runOnce, signal, (wait) =>
    console.error('Import worker poll failed, retrying in %d ms', wait),
  );
}

export async function pollWorker(
  runOnce: () => Promise<boolean>,
  signal: AbortSignal,
  onFailure: (wait: number) => void,
): Promise<void> {
  let backoff = 1000;
  while (!signal.aborted) {
    let wait = 1000;
    try {
      const worked = await runOnce();
      backoff = 1000;
      if (worked) continue;
    } catch {
      wait = backoff;
      backoff = Math.min(backoff * 2, 30000);
      // Database errors may include SQL, connection strings or staged row data.
      onFailure(wait);
    }
    if (!signal.aborted) {
      await sleep(wait, undefined, { signal }).catch((error: unknown) => {
        if (!signal.aborted) throw error;
      });
    }
  }
}
