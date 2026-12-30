import type { Block } from '../attachments/document-body';
import type { Prisma } from '@crm/database';
import type { TenantContext } from '../../common/tenancy/tenant-context';
import type { FileItemDto } from './files.dto';
import { documentChunks, type DocumentChunk } from './document-chunks';

const chinese = new Intl.Segmenter('zh-Hans', { granularity: 'word' });
const filler = new Set([
  '的',
  '了',
  '和',
  '或',
  '与',
  '在',
  '是',
  '我',
  '有',
  '吗',
  '呢',
  '怎么',
  '如何',
  '什么',
  '请问',
  '是否',
  '可以',
  '需要',
  '哪些',
  '多少',
  '应该',
]);
// Keep Latin model numbers, decimal amounts and contract IDs intact. Segment
// runs of Han characters separately so adjacent digits don't consume them.
const runs = /[\p{Script=Han}]+|[a-z0-9]+(?:[._/-][a-z0-9]+)*|[\p{L}\p{N}]+/gu;

function words(text: string) {
  const result: string[] = [];
  for (const [run] of text.toLowerCase().matchAll(runs)) {
    if (!/^\p{Script=Han}/u.test(run)) {
      if (run.length <= 180) result.push(run);
      continue;
    }
    let single = '';
    for (const { segment } of chinese.segment(run)) {
      if (filler.has(segment)) {
        single = '';
      } else if (Array.from(segment).length === 1) {
        // ICU can split domain terms such as 送审 into adjacent singletons.
        if (single) result.push(single + segment);
        single = segment;
      } else {
        single = '';
        result.push(segment);
      }
    }
  }
  return result;
}

export function searchWords(query: string) {
  return [...new Set(words(query))].slice(0, 32);
}

export type IndexedChunk = DocumentChunk & {
  terms: Record<string, number>;
  count: number;
};

export function indexDocument(
  filename: string,
  text: string,
  blocks?: Block[] | null,
): IndexedChunk[] {
  const chars = Array.from(text);
  return documentChunks(filename, text, blocks).map((chunk) => {
    const tokens = words(chars.slice(chunk.start, chunk.end).join(''));
    const terms = Object.create(null) as Record<string, number>;
    for (const word of tokens) terms[word] = (terms[word] ?? 0) + 1;
    return { ...chunk, terms, count: tokens.length };
  });
}

// Called after rechecking ownership and version under the original file or
// record lock. All batches commit together with the first collection.
export async function storeChunks(
  tx: Prisma.TransactionClient,
  context: TenantContext,
  item: FileItemDto,
  versionId: string,
  chunks: IndexedChunk[],
) {
  const attachment = item.scope === 'RECORD';
  for (let i = 0; i < chunks.length; i += 200) {
    const batch = JSON.stringify(chunks.slice(i, i + 200));
    await tx.$executeRaw`INSERT INTO file_search_chunks
      (tenant_id,file_id,version_id,attachment_id,owner_user_id,start_at,end_at,page,paragraph,heading,location,token_count,terms)
      SELECT ${context.tenantId}::uuid,${attachment ? null : item.id}::uuid,
        ${attachment ? null : versionId}::uuid,${attachment ? versionId : null}::uuid,
        ${item.scope === 'PERSONAL' ? context.userId : null}::uuid,
        c.start,c."end",c.page,c.paragraph,c.heading,c.location,c.count,c.terms
      FROM jsonb_to_recordset(${batch}::jsonb) c(start int,"end" int,page int,paragraph int,heading text,location jsonb,count int,terms jsonb)
      ON CONFLICT (tenant_id,source_id,start_at) DO NOTHING`;
  }
}
