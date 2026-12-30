import * as sax from 'sax';
import { posix } from 'node:path';
import type { DocumentBody } from './document-body';
import { DocumentError, type Parts } from './office-package';

function xml(
  parts: Parts,
  path: string,
  configure: (parser: sax.SAXParser) => void,
) {
  const data = parts.get(path);
  if (!data) throw new DocumentError('缺少演示文稿页面或关系。');
  const parser = sax.parser(true);
  configure(parser);
  parser.write(new TextDecoder('utf8', { fatal: true }).decode(data)).close();
}

export function slides(parts: Parts, body: DocumentBody) {
  const paths = new Map<string, string>();
  xml(parts, 'ppt/_rels/presentation.xml.rels', (parser) => {
    parser.onopentag = ({ name, attributes: a }) => {
      if (name !== 'Relationship' || a.TargetMode === 'External') return;
      const path = posix.resolve('/ppt', String(a.Target)).slice(1);
      if (/^ppt\/slides\/[^/]+\.xml$/.test(path)) paths.set(String(a.Id), path);
    };
  });
  const ids: string[] = [];
  xml(parts, 'ppt/presentation.xml', (parser) => {
    parser.onopentag = ({ name, attributes: a }) => {
      if (name === 'p:sldId') ids.push(String(a['r:id']));
      if (ids.length > 100) throw new DocumentError('演示文稿超过 100 页。');
    };
  });
  ids.forEach((id, i) => {
    const slide = i + 1;
    xml(parts, paths.get(id) ?? '', (parser) => {
      let hidden = false,
        title = false,
        reading = false,
        table = 0,
        row = 0;
      let paragraph = '',
        cells: string[] | undefined;
      parser.onopentag = ({ name, attributes: a }) => {
        if (name === 'p:sld') hidden = /^(0|false|off)$/i.test(String(a.show));
        if (name === 'p:sp') title = false;
        if (name === 'p:ph')
          title = ['title', 'ctrTitle'].includes(String(a.type));
        if (name === 'a:tbl') {
          table++;
          row = 0;
        }
        if (name === 'a:tr') {
          cells = [];
          row++;
        }
        if (name === 'a:tc') cells?.push('');
        if (name === 'a:t') reading = true;
        if (name === 'a:br') paragraph += '\n';
      };
      parser.ontext = parser.oncdata = (value) => {
        if (reading && !hidden) paragraph += value;
      };
      parser.onclosetag = (name) => {
        if (hidden) return;
        if (name === 'a:t') reading = false;
        if (name === 'p:sp') title = false;
        if (name === 'a:p') {
          if (cells) cells[cells.length - 1] += paragraph + ' ';
          else body.add(paragraph, title ? { slide, title } : { slide });
          paragraph = '';
        }
        if (name === 'a:tr' && cells) {
          body.add(cells.map((cell) => cell.trim()).join('\t'), {
            slide,
            table,
            row,
          });
          cells = undefined;
        }
      };
    });
  });
}
