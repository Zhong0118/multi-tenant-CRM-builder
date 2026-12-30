import { expandPassage } from './knowledge-retrieval.service';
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
