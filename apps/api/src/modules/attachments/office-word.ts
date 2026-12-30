import * as sax from 'sax';
import { repack, type Parts } from './office-package';
import type { DocumentBody } from './document-body';
import * as unzip from 'mammoth/lib/unzip';
import * as reader from 'mammoth/lib/docx/docx-reader';

// Use the same document reader as extractRawText, before it flattens tables.
// Never invoke the HTML converter or resolve images and external targets.
function text(node: reader.WordNode): string {
  if (node.type === 'text') return node.value ?? '';
  if (node.type === 'tab') return '\t';
  if (node.type === 'break') return '\n';
  return (node.children ?? [])
    .map(text)
    .join(
      node.type === 'tableRow' ? '\t' : node.type === 'tableCell' ? ' ' : '',
    );
}

// Mammoth omits deleted/moved revisions but exposes explicitly hidden runs.
// Remove only those ranges before its reader builds the document tree.
function visibleRuns(data: Buffer) {
  const xml = new TextDecoder('utf8', { fatal: true }).decode(data);
  if (!xml.includes('vanish') && !xml.includes('webHidden')) return data;
  const parser = sax.parser(true, { xmlns: true });
  let start = -1,
    hidden = false,
    offset = 0;
  const visible: string[] = [];
  parser.onopentag = (tag) => {
    if (tag.local === 'r' && start < 0) {
      start = parser.startTagPosition - 1;
      hidden = false;
    }
    if (start >= 0 && (tag.local === 'vanish' || tag.local === 'webHidden')) {
      const val = Object.values(tag.attributes).find(
        (a) => a.local === 'val',
      )?.value;
      hidden ||= !val || !['false', '0', 'off'].includes(val);
    }
  };
  parser.onclosetag = (name) => {
    if (start < 0 || name.split(':').at(-1) !== 'r') return;
    if (hidden) {
      visible.push(xml.slice(offset, start));
      offset = parser.position;
    }
    start = -1;
  };
  parser.write(xml).close();
  return Buffer.from(visible.join('') + xml.slice(offset));
}

export async function word(parts: Parts, body: DocumentBody) {
  const main = 'word/document.xml';
  parts.set(main, visibleRuns(parts.get(main)!));
  const buffer = await repack(parts);
  const zip = await unzip.openZip({ buffer });
  const { value } = await reader.read(zip, {}, { externalFileAccess: false });
  let table = 0;
  for (const node of value.children ?? []) {
    if (node.type === 'table') {
      table++;
      for (const [i, row] of (node.children ?? []).entries())
        body.add(text(row), { table, row: i + 1 });
    } else if (node.type === 'paragraph') {
      const title = /^(heading|title|标题)/i.test(
        node.styleName || node.styleId || '',
      );
      body.add(text(node), title ? { title } : {});
    }
  }
}
