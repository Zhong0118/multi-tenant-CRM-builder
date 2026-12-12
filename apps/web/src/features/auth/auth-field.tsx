// Form.Item cannot associate its feedback with an input nested inside a
// React Hook Form Controller or Space.Compact. Keep both IDs together.
export function authField(id: string, error?: string, hint?: string) {
  const feedbackId = error ? `${id}-error` : hint ? `${id}-hint` : undefined;
  return {
    item: {
      htmlFor: id,
      validateStatus: error ? ("error" as const) : undefined,
      help: error ? <span id={feedbackId}>{error}</span> : undefined,
      extra: !error && hint ? <span id={feedbackId}>{hint}</span> : undefined,
    },
    input: {
      id,
      "aria-invalid": error ? true : undefined,
      "aria-describedby": feedbackId,
    },
  };
}
