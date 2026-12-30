import { z } from 'zod';
import type { RuntimeModelSnapshot } from './model-runtime';
import {
  modelFetch,
  ModelConnectionError,
  normalizeModelBaseURL,
} from './model-transport';

export const rerankWindow = 12;
export const rerankTimeout = 6000;
const nativePath = '/services/rerank/text-rerank/text-rerank';
const results = z.array(
  z.object({
    index: z.int().nonnegative(),
    relevance_score: z.number(),
  }),
);
const responseSchema = z.object({
  output: z.object({ results }).optional(),
  results: results.optional(),
  usage: z
    .object({
      total_tokens: z.int().nonnegative().optional(),
      input_tokens: z.int().nonnegative().optional(),
      prompt_tokens: z.int().nonnegative().optional(),
    })
    .optional(),
});

export async function rerank(
  config: RuntimeModelSnapshot,
  query: string,
  documents: string[],
  signal: AbortSignal,
  send: typeof fetch = modelFetch,
) {
  const { model, provider, apiKey } = config;
  const base = normalizeModelBaseURL(config.baseURL);
  const url = new URL(base);
  const bailian =
    provider === 'bailian' ||
    /^dashscope(?:-[\w-]+)?\.aliyuncs\.com$/.test(url.hostname);
  const native =
    base.endsWith(nativePath) ||
    (bailian && /\/(compatible-mode|api)\/v1$/.test(base));
  const endpoint = native
    ? base.endsWith(nativePath)
      ? base
      : base.replace(/\/compatible-mode\/v1$/, '/api/v1') + nativePath
    : base + '/rerank';
  const parameters = { top_n: documents.length, return_documents: false };
  const input = { query, documents };
  const response = await send(endpoint, {
    method: 'POST',
    headers: {
      Authorization: 'Bearer ' + apiKey,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(
      native
        ? { model, input, parameters }
        : { model, ...input, ...parameters },
    ),
    signal,
  });
  if (!response.ok)
    throw new ModelConnectionError('UPSTREAM_HTTP_ERROR', response.status);
  const body = responseSchema.parse(await response.json());
  const rows = body.output?.results ?? body.results;
  if (
    !rows ||
    rows.length !== documents.length ||
    rows.some((r) => r.index >= documents.length) ||
    new Set(rows.map((r) => r.index)).size !== documents.length
  )
    throw new ModelConnectionError('INVALID_FIXTURE_RESULT');
  return {
    order: rows
      .sort(
        (a, b) => b.relevance_score - a.relevance_score || a.index - b.index,
      )
      .map((r) => r.index),
    inputTokens:
      body.usage?.total_tokens ??
      body.usage?.input_tokens ??
      body.usage?.prompt_tokens,
  };
}
