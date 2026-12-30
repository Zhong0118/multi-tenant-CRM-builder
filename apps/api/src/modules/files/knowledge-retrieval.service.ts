import { ApiException } from '../../common/errors/api.exception';
import { createHash } from 'node:crypto';
import type { Prisma } from '@crm/database';
import { Injectable } from '@nestjs/common';
import type { TenantContext } from '../../common/tenancy/tenant-context';
import { KnowledgeRerankService } from '../ai/governance/knowledge-rerank.service';
import { rerankWindow } from '../ai/governance/rerank';
import { searchIdentifier } from './knowledge-search';
import { FilesService } from './files.service';
import { FileSemanticService } from './file-semantic.service';
import { AssistantFileQuery } from './file-visibility';
import type { Library } from './files.dto';
import {
  loadKnowledgePassages,
  type KnowledgePassage,
} from './knowledge-passages';

// Chunks are at most 1536 UTF-8 bytes. Preserve the entire hit and spend
// the remaining Unicode code points on the header and closest context.
export function expandPassage({ context, hit, text }: KnowledgePassage) {
  const header = context?.header;
  const heading =
    hit.heading && !text.startsWith(hit.heading) ? hit.heading : null;
  const prefix = [heading, header].filter(Boolean).join('\n');
  const budget = 3200 - Array.from(text).length - 3;
  const start = Array.from(prefix).slice(0, budget);
  const spare = budget - start.length;
  const before = Array.from(context?.before ?? '');
  const after = Array.from(context?.after ?? '');
  const left = Math.min(
    before.length,
    Math.max(spare - after.length, Math.floor(spare / 2)),
  );
  return [
    start.join(''),
    before.slice(before.length - left).join(''),
    text,
    after.slice(0, spare - left).join(''),
  ]
    .filter(Boolean)
    .join('\n');
}

function fingerprint(p: KnowledgePassage) {
  return createHash('sha256')
    .update(
      JSON.stringify([p.entryId, p.context?.owner, p.start, expandPassage(p)]),
    )
    .digest('hex');
}

export type SourceRef = {
  digest?: string;
  entryId: string;
  library: Library;
  fileId: string;
  versionId: string;
  hit: { start: number };
};

export async function readableSources(
  tx: Prisma.TransactionClient,
  ctx: TenantContext,
  refs: SourceRef[],
) {
  const loaded = await loadKnowledgePassages(
    tx,
    ctx,
    refs.map((r) => ({ ...r, start: r.hit.start })),
    true,
  );
  return loaded.map(
    (p, i) =>
      !!p &&
      p.entryId === refs[i].entryId &&
      (!refs[i].digest || fingerprint(p) === refs[i].digest),
  );
}

@Injectable()
export class KnowledgeRetrievalService {
  constructor(
    private readonly files: FilesService,
    private readonly semantic: FileSemanticService,
    private readonly rerank: KnowledgeRerankService,
  ) {}

  async verify(ctx: TenantContext, refs: SourceRef[]) {
    const allowed = await this.files.run(ctx, (tx) =>
      readableSources(tx, ctx, refs),
    );
    if (allowed.includes(false))
      throw new ApiException('OBJECT_ACTION_FORBIDDEN', 403);
  }

  async search(
    ctx: TenantContext,
    input: {
      query: string;
      library?: Library;
      category?: string;
      limit?: number;
      rerankKey?: string | null;
    },
    beforeSend: () => Promise<void>,
    signal?: AbortSignal,
  ) {
    const limit = input.limit ?? 4;
    const key = input.rerankKey;
    const useRerank =
      key &&
      !searchIdentifier(input.query) &&
      (await this.rerank.available(ctx, key).catch(() => false));
    const query = Object.assign(new AssistantFileQuery(), {
      library: input.library,
      category: input.category,
      q: input.query.trim(),
      limit: useRerank ? rerankWindow : limit,
    });
    const page = await this.semantic.searchPage(
      ctx,
      query,
      'hybrid',
      undefined,
      beforeSend,
    );
    const refs = page.items.map((item) => ({
      library: item.knowledge!.library,
      fileId: item.id,
      versionId: item.versionId,
      start: item.searchHit?.start ?? null,
    }));
    const passages = await this.files.run(ctx, (tx) =>
      loadKnowledgePassages(tx, ctx, refs, true),
    );
    const candidates = passages.flatMap((p, i) => {
      if (!p?.context) return [];
      const {
        entryId,
        library,
        fileId,
        versionId,
        versionNumber,
        title,
        filename,
      } = p;
      const scope = p.context.scope;
      const item = page.items[i];
      return [
        {
          entryId,
          library,
          scope,
          isRecordAttachment: scope === 'RECORD',
          fileId,
          versionId,
          versionNumber,
          title,
          filename,
          hit: item.searchHit ?? p.hit,
          digest: fingerprint(p),
          expandedText: expandPassage(p),
          matchSource: item.matchSource ?? 'keyword',
        },
      ];
    });
    if (useRerank && candidates.length > 1) {
      const order = await this.rerank
        .rank(
          ctx,
          key,
          query.q,
          candidates.map((p) => p.expandedText),
          async () => {
            await beforeSend();
            await this.verify(ctx, candidates);
          },
          signal,
        )
        .catch(() => undefined);
      const selected = order
        ? order.slice(0, limit).map((i) => candidates[i])
        : candidates.slice(0, limit);
      // A transfer or withdrawal can race even a failed upstream request.
      // Check again before exposing titles in a sources.updated event.
      await this.verify(ctx, selected);
      return selected;
    }
    return candidates.slice(0, limit);
  }
}
