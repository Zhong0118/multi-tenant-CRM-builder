import childProcess from 'node:child_process';
import JSZip from 'jszip';
import * as XLSX from 'xlsx';
import { extractFileText } from './file-text';
import { documentChunks } from '../files/document-chunks';

const zip = async (
  files: Record<string, string | Buffer>,
  compression: 'DEFLATE' | 'STORE' = 'STORE',
) => {
  const archive = new JSZip();
  archive.file(
    '[Content_Types].xml',
    '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>',
  );
  for (const [name, value] of Object.entries(files))
    archive.file(name, value, { createFolders: false });
  return archive.generateAsync({ type: 'nodebuffer', compression });
};
const parse = (extension: string, bytes: Buffer) =>
  extractFileText('资料.' + extension, bytes);
const failed = { status: 'FAILED', text: null };
jest.setTimeout(30000);

it('reads the Mammoth document tree including headings and tables, without deleted text or comments', async () => {
  const bytes = await zip({
    'word/document.xml': `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>
      <w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>退款📎𠮷</w:t></w:r></w:p>
      <w:p><w:r><w:rPr><w:vanish/></w:rPr><w:t>隐藏</w:t></w:r><w:del><w:r><w:delText>已删除</w:delText></w:r></w:del><w:r><w:t>办理</w:t></w:r></w:p>
      <w:tbl><w:tr><w:tc><w:p><w:r><w:t>金额</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>30</w:t></w:r></w:p></w:tc></w:tr></w:tbl>
    </w:body></w:document>`,
    'word/comments.xml':
      '<w:comments xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:comment w:id="1"><w:p><w:r><w:t>仅批注</w:t></w:r></w:p></w:comment></w:comments>',
  });
  const result = await parse('docx', bytes);
  expect(result).toMatchObject({
    status: 'READY',
    text: '退款📎𠮷\n办理\n金额\t30',
  });
  if (result.status !== 'READY') throw Error();
  const chunks = documentChunks('a.docx', result.text, result.metadata);
  expect(chunks[2]).toMatchObject({
    start: 8,
    end: 13,
    heading: '退款📎𠮷',
    location: { table: 1, row: 1 },
  });
  expect(JSON.stringify(result.metadata)).not.toContain('退款');
});

function excel(count = 3, rows = 3, columns = 4) {
  const book = XLSX.utils.book_new();
  for (let index = 0; index < count; index++) {
    const sheet = XLSX.utils.aoa_to_sheet([
      ['条目', '内部', '金额', '日期'],
      ['隐藏行'],
      ['合同', '隐藏列', 42, new Date(2026, 0, 2)],
    ]);
    sheet['!ref'] =
      'A1:' + XLSX.utils.encode_cell({ r: rows - 1, c: columns - 1 });
    if (rows > 500 || columns > 30)
      sheet[XLSX.utils.encode_cell({ r: rows - 1, c: columns - 1 })] = {
        v: '越界',
        t: 's',
      };
    sheet['!rows'] = [{}, { hidden: true }];
    sheet['!cols'] = [{}, { hidden: true }];
    XLSX.utils.book_append_sheet(book, sheet, '合同' + index);
    if (index === 1) XLSX.utils.book_set_sheet_visibility(book, index, 2);
  }
  return XLSX.write(book, {
    type: 'buffer',
    bookType: 'xlsx',
    cellStyles: true,
  }) as Buffer;
}
it('keeps visible workbook rows, displayed dates, numbers and sheet coordinates', async () => {
  const parsed = await parse('xlsx', excel());
  expect(parsed).toMatchObject({
    status: 'READY',
    metadata: [
      { sheet: '合同0', row: 1 },
      { sheet: '合同0', row: 3, headerRow: 1 },
      { sheet: '合同2', row: 1 },
      { sheet: '合同2', row: 3 },
    ],
  });
  expect(parsed.text).toContain('合同\t42\t1/2/26');
  expect(parsed.text).not.toMatch(/内部|隐藏/);
});
it.each([
  [11, 3, 4],
  [1, 501, 4],
  [1, 3, 31],
])('rejects oversized workbooks %i %i %i', async (n, r, c) => {
  expect(await parse('xlsx', excel(n, r, c))).toMatchObject(failed);
});
function deck(count: number) {
  const ids = Array.from(
    { length: count },
    (_, i) => `<p:sldId r:id="s${i}"/>`,
  ).join('');
  return zip({
    'ppt/presentation.xml': `<p:presentation><p:sldIdLst>${ids}</p:sldIdLst></p:presentation>`,
    'ppt/_rels/presentation.xml.rels':
      '<Relationships><Relationship Id="s0" Target="slides/slide2.xml"/><Relationship Id="s1" Target="slides/slide1.xml"/><Relationship Id="s2" Target="slides/slide3.xml"/></Relationships>',
    'ppt/slides/slide2.xml':
      '<p:sld><p:sp><p:ph type="title"/><a:p><a:r><a:t>政策</a:t></a:r></a:p></p:sp><a:tbl><a:tr><a:tc><a:p><a:t>金额</a:t></a:p></a:tc></a:tr></a:tbl></p:sld>',
    'ppt/slides/slide1.xml':
      '<p:sld show="0"><a:p><a:t>隐藏</a:t></a:p></p:sld>',
    'ppt/slides/slide3.xml': '<p:sld><a:p><a:t>结束</a:t></a:p></p:sld>',
    'ppt/notesSlides/notesSlide1.xml': '<a:p><a:t>备注</a:t></a:p>',
  });
}
it('follows slide relationships and preserves numbering across hidden slides', async () => {
  expect(await parse('pptx', await deck(3))).toMatchObject({
    text: '政策\n金额\n结束',
    metadata: [
      { slide: 1, title: true },
      { slide: 1, table: 1, row: 1 },
      { slide: 3 },
    ],
  });
  const oversized = await parse('pptx', await deck(101));
  expect(oversized).toMatchObject(failed);
  expect(oversized.error).toContain('100');
});
it('streams UTF-8 BOM, escaped quotes, multiline records and literal formula text', async () => {
  expect(
    await parse(
      'csv',
      Buffer.from('\uFEFF名称,备注\r\n"合同,1","换行\n""原文"""\r\n=1+1,𠮷'),
    ),
  ).toMatchObject({
    text: '名称\t备注\n合同,1\t换行\n"原文"\n=1+1\t𠮷',
    metadata: [{ row: 1 }, { row: 2 }, { row: 3 }],
  });
});
it.each([
  Buffer.from([255]),
  Buffer.from('行\n'.repeat(501)),
  Buffer.from(','.repeat(30)),
  Buffer.from('汉'.repeat(23000)),
  Buffer.from(('a'.repeat(4000) + '\n').repeat(300)),
])('rejects invalid or oversized CSV %#', async (bytes) => {
  expect(await parse('csv', bytes)).toMatchObject(failed);
});
it('rejects bad signatures, swapped formats, encryption, macro, traversal, duplicate names and bombs', async () => {
  const encrypted = await zip({ 'word/document.xml': 'x' });
  encrypted[6] |= 1;
  const duplicate = await zip({ foo: '1', bar: '2' });
  for (
    let index = duplicate.indexOf('bar');
    index !== -1;
    index = duplicate.indexOf('bar')
  )
    duplicate.write('foo', index);
  const invalid: [Buffer, RegExp][] = [
    [Buffer.from('fake'), /签名/],
    [await deck(3), /扩展名/],
    [encrypted, /加密/],
    [duplicate, /重复/],
    [await zip({ 'word/vbaProject.bin': 'x' }), /宏/],
    [await zip({ '../x': 'x' }), /不安全/],
    [await zip({ bomb: Buffer.alloc(1024 * 1024) }, 'DEFLATE'), /压缩比/],
    [await zip({ bomb: Buffer.alloc(12 * 1024 * 1024 + 1) }), /12 MiB/],
    [
      await zip(
        Object.fromEntries(
          Array.from({ length: 1500 }, (_, i) => [String(i), 'x']),
        ),
      ),
      /1500/,
    ],
  ];
  for (const [bytes, reason] of invalid) {
    const result = await parse('docx', bytes);
    expect(result).toMatchObject(failed);
    expect(result.error).toMatch(reason);
  }
});

it('rejects excess total expanded bytes and oversized structural metadata', async () => {
  const large = Buffer.alloc(11 * 1024 * 1024);
  const result = await parse(
    'docx',
    await zip({ a: large, b: large, c: large }),
  );
  expect(result.error).toContain('32 MiB');
  const xml = '<p:sld>' + '<a:p><a:t>A</a:t></a:p>'.repeat(15000) + '</p:sld>';
  const parts = await JSZip.loadAsync(await deck(1));
  parts.file('ppt/slides/slide2.xml', xml);
  const oversized = await parse(
    'pptx',
    await parts.generateAsync({ type: 'nodebuffer' }),
  );
  expect(oversized.error).toContain('512 KiB');
});

it.each(['timeout', 'abort'])(
  'kills the actual child on %s without forwarding credentials',
  async (mode) => {
    const original = childProcess.execFile;
    const controller = new AbortController();
    let killed: Promise<NodeJS.Signals | null> | undefined;
    const spy = jest
      .spyOn(childProcess, 'execFile')
      .mockImplementation(
        (
          file: string,
          args: string[],
          options: childProcess.ExecFileOptions,
          callback: () => void,
        ) => {
          expect(file).toBe(process.execPath);
          expect(options).toMatchObject({
            env: {},
            timeout: 10000,
            killSignal: 'SIGKILL',
          });
          expect(Object.keys(options.env!)).toEqual([]);
          expect(args.join(' ')).not.toContain('资料');
          const child = original(
            file,
            ['-e', 'setInterval(()=>{},1000)'],
            { ...options, timeout: mode === 'timeout' ? 100 : 5000 },
            callback,
          );
          killed = new Promise((resolve) =>
            child.on('exit', (_, signal) => resolve(signal)),
          );
          return child;
        },
      );
    try {
      const parsing = extractFileText(
        '资料.csv',
        Buffer.from('x'),
        controller.signal,
      );
      if (mode === 'abort') controller.abort();
      expect(await parsing).toMatchObject(failed);
      expect(await killed).toBe('SIGKILL');
    } finally {
      spy.mockRestore();
    }
  },
);
