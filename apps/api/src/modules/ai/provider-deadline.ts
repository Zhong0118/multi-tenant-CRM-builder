import { ApiException } from '../../common/errors/api.exception';

export async function generateWithDeadline<T>(
  timeoutMs: number,
  caller: AbortSignal | undefined,
  generate: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  const timeout = AbortSignal.timeout(timeoutMs);
  const signal = caller ? AbortSignal.any([caller, timeout]) : timeout;
  signal.throwIfAborted();
  let onAbort!: () => void;
  const aborted = new Promise<never>((_, reject) => {
    onAbort = () =>
      reject(new DOMException('Generation aborted', 'AbortError'));
    signal.addEventListener('abort', onAbort, { once: true });
  });
  try {
    const result = await Promise.race([
      aborted,
      Promise.resolve().then(() => {
        signal.throwIfAborted();
        return generate(signal);
      }),
    ]);
    signal.throwIfAborted();
    return result;
  } catch (error) {
    caller?.throwIfAborted();
    if (timeout.aborted) throw new ApiException('AI_PROVIDER_TIMEOUT', 504);
    throw error;
  } finally {
    signal.removeEventListener('abort', onAbort);
  }
}
