import { useEffect, useRef, useState } from "react";
import { fileAccessLost } from "./files-api";

// Paid requests run only inside a confirmed click, never via a query cache.
// Unmounting aborts the HTTP request only. Accepted jobs run independently.
export function useSemanticAction(onAccessLost: () => void) {
  const active = useRef<AbortController | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string>();
  useEffect(() => () => active.current?.abort(), []);

  async function run(send: (signal: AbortSignal) => Promise<void>) {
    if (active.current) return;
    const controller = new AbortController();
    active.current = controller;
    setPending(true);
    setError(undefined);
    try {
      await send(controller.signal);
    } catch (cause) {
      if (controller.signal.aborted) return;
      if (fileAccessLost(cause)) onAccessLost();
      else
        setError(
          cause instanceof Error && "status" in cause
            ? cause.message
            : "请求未完成，请检查网络后重试。",
        );
    } finally {
      active.current = null;
      setPending(false);
    }
  }
  return {
    run,
    pending,
    error,
    clear: () => setError(undefined),
    stop: () => active.current?.abort(),
  };
}
