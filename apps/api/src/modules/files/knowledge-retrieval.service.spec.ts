import {
  expandPassage,
  KnowledgeRetrievalService,
} from './knowledge-retrieval.service';
import * as passages from './knowledge-passages';
import type { TenantContext } from '../../common/tenancy/tenant-context';
import type { KnowledgePassage } from './knowledge-passages';

const passage: KnowledgePassage = {
  library: 'COMPANY',
  title: '报价',
  filename: '报价.xlsx',
  versionNumber: 1,
  fileId: 'file',
  entryId: 'entry',
  versionId: 'version',
  start: 10,
  hit: {
    start: 10,
    end: 15,
    heading: '华东报价',
    terms: [],
    page: 1,
    paragraph: 4,
  },
  text: '甲 123',
  context: {
    scope: 'COMPANY',
    header: '产品 价格',
    before: '乙 200',
    after: '丙 300',
  },
};

it('keeps the heading, table labels and both neighbors around the original hit', () => {
  expect(expandPassage(passage)).toEqual(
    '华东报价\n产品 价格\n乙 200\n甲 123\n丙 300',
  );
});

it('budgets by Unicode code point without clipping the hit or distant header', () => {
  const expanded = expandPassage({
    ...passage,
    context: {
      ...passage.context!,
      before: '𠮷'.repeat(2000),
      after: '后'.repeat(2000),
    },
  });
  expect(Array.from(expanded)).toHaveLength(3200);
  expect(expanded).toMatch(/^华东报价\n产品 价格\n𠮷+\n甲 123\n后+$/u);
});

it('reranks verified candidates before truncation, preserving metadata and local identifier precedence', async () => {
  const ctx = {} as TenantContext;
  const available = jest.fn().mockResolvedValue(true);
  const rank = jest.fn().mockResolvedValue([1, 0]);
  const searchPage = jest.fn().mockResolvedValue({
    items: [1, 2].map((id) => ({ id, knowledge: { library: 'COMPANY' } })),
  });
  const load = jest.spyOn(passages, 'loadKnowledgePassages').mockResolvedValue([
    passage,
    {
      ...passage,
      entryId: 'second',
      text: '乙',
      library: 'PERSONAL',
      context: { ...passage.context!, scope: 'RECORD' },
    },
  ]);
  try {
    const service = new KnowledgeRetrievalService(
      { run: (_: unknown, work: () => unknown) => work() } as never,
      { searchPage } as never,
      { available, rank } as never,
    );
    const verify = jest.spyOn(service, 'verify').mockResolvedValue(undefined);
    const search = (query: string) =>
      service.search(ctx, { query, limit: 1, rerankKey: 'r' }, jest.fn());
    const result = await search('报价');
    expect(result).toHaveLength(1);
    expect(result[0]).toMatchObject({
      entryId: 'second',
      library: 'PERSONAL',
      scope: 'RECORD',
      isRecordAttachment: true,
      versionNumber: 1,
      hit: passage.hit,
    });
    expect(result[0].digest).toHaveLength(64);
    expect(searchPage).toHaveBeenCalledWith(
      ctx,
      expect.objectContaining({ limit: 12 }),
      'hybrid',
      undefined,
      expect.any(Function),
    );
    rank.mockRejectedValueOnce(new Error('upstream'));
    expect((await search('报价'))[0].entryId).toBe('entry');
    expect((await search('HT-2026-11 报价'))[0].entryId).toBe('entry');
    expect(available).toHaveBeenCalledTimes(2);
    expect(rank).toHaveBeenCalledTimes(2);
    expect(verify).toHaveBeenCalledWith(ctx, result);
    verify.mockRejectedValueOnce(new Error('withdrawn'));
    await expect(search('报价')).rejects.toThrow('withdrawn');
  } finally {
    load.mockRestore();
  }
});
