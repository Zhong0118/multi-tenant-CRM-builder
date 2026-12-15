import { documentChunks } from './document-chunks';

describe('documentChunks', () => {
  it('keeps clause boundaries and heading ancestry without copying the body', () => {
    const text =
      '# 🚚 交付\n## 公司规则\n\n第四章 退款\n第一条 订单取消。\n需登记。\n\n第二条 已送审的订单需审批。\n## 其他\n说明';
    const chunks = documentChunks('policy.MD', text);
    const indexed = Array.from(text);
    expect(chunks.map((part) => part.heading)).toEqual([
      '🚚 交付 / 公司规则 / 第四章 退款 / 第一条',
      '🚚 交付 / 公司规则 / 第四章 退款 / 第二条',
      '🚚 交付 / 其他',
    ]);
    expect(
      chunks.map(({ start, end }) => indexed.slice(start, end).join('')),
    ).toEqual([
      '# 🚚 交付\n## 公司规则\n\n第四章 退款\n第一条 订单取消。\n需登记。',
      '第二条 已送审的订单需审批。',
      '## 其他\n说明',
    ]);
    expect(chunks.map((part) => part.paragraph)).toEqual([1, 5, 6]);
  });
  it('counts blank PDF pages and Unicode code points, including separators', () => {
    const text = '  🔎𠮷\n\n第一段\f\n \f\n 第三页正文 \n';
    expect(documentChunks('v.PDF', text)).toEqual([
      { start: 2, end: 9, page: 1, paragraph: 1, heading: null },
      { start: 15, end: 20, page: 3, paragraph: 1, heading: null },
    ]);
    expect(documentChunks('empty.txt', '\n \t\n')).toEqual([]);
  });
  it('splits long paragraphs near punctuation with bounded overlap and no missing text', () => {
    const text = '甲'.repeat(420) + '。' + '乙'.repeat(560) + 'A'.repeat(3020);
    const chunks = documentChunks('long.txt', text);
    expect(chunks[0]).toMatchObject({ start: 0, end: 421 });
    expect(chunks.at(-1)?.end).toBe(text.length);
    for (const [i, part] of chunks.entries()) {
      expect(part.paragraph).toBe(1);
      expect(
        Buffer.byteLength(text.slice(part.start, part.end)),
      ).toBeLessThanOrEqual(1536);
      if (i) {
        expect(part.start).toBeLessThan(chunks[i - 1].end);
        expect(chunks[i - 1].end - part.start).toBeLessThanOrEqual(96);
      }
    }
  });
  it('packs short lines and dense numbered articles into a bounded set of spans', () => {
    const text = '第一条 定价。\n'.repeat(6000) + '\n* 1\n\n'.repeat(10000);
    const chunks = documentChunks('list.txt', text);
    expect(chunks.length).toBeLessThan(2500);
    expect(chunks.at(-1)?.end).toBe(text.trimEnd().length);
  });
});
