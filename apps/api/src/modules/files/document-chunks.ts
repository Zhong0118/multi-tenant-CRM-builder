import type { Block, Location } from '../attachments/document-body';
export type DocumentChunk = {
  /** Half-open Unicode code-point range in the original normalized text. */
  start: number;
  end: number;
  page: number;
  /** First paragraph within the page. Blank lines and headings start a new one. */
  paragraph: number;
  heading: string | null;
  location?: Location;
};

// Roughly 512 Chinese characters or 1,536 ASCII characters. These are
// indexing bounds, not a token count for provider billing.
const LIMIT = 1536;
const OVERLAP = 96;
const sentenceEnd = /[。！？；!?;]/u;

function section(line: string, markdown: boolean) {
  const md = markdown && /^(#{1,6})[ \t]+(.+)/u.exec(line);
  if (md) return { level: md[1].length, label: md[2].trim(), title: true };
  const part =
    /^第[零〇一二三四五六七八九十百千万两0-9０-９]{1,12}([章节条])/u.exec(line);
  if (!part) return;
  const article = part[1] === '条';
  return {
    level: 7 + '章节条'.indexOf(part[1]),
    label: article ? part[0] : line,
    title: !article || line === part[0],
  };
}

export function documentChunks(
  filename: string,
  text: string,
  blocks?: Block[] | null,
): DocumentChunk[] {
  const pdf = /\.pdf$/i.test(filename);
  const markdown = /\.md$/i.test(filename);
  // One conversion for both PostgreSQL substring coordinates and constant-time
  // span lengths. UTF-16 offsets would drift after an emoji or rare CJK glyph.
  const chars = Array.from(text);
  const size = new Uint32Array(chars.length + 1);
  for (let i = 0; i < chars.length; i++) {
    const code = chars[i].charCodeAt(0);
    size[i + 1] =
      size[i] +
      (code < 128 ? 1 : code < 2048 ? 2 : chars[i].length === 2 ? 4 : 3);
  }
  // Dense outlines shouldn't produce tens of thousands of tiny postings.
  const minSection = Math.ceil(size[chars.length] / 2048);
  const chunks: DocumentChunk[] = [];
  const path: string[] = [];
  let page = 1;
  let paragraph = 0;
  let start = -1;
  let end = 0;
  let startsSection = false;
  let titleOnly = false;
  let previousTitle = false;
  let heading: string | null = null;

  // Prefer a sentence boundary, then a word boundary, then a hard cut.
  // Look back only through the final third of a full window.
  function breakAt(from: number, until: number) {
    let cut = from;
    while (cut < until && size[cut + 1] - size[from] <= LIMIT) cut++;
    if (cut === until) return cut;
    let space = 0;
    for (let i = cut; size[i] - size[from] >= (LIMIT * 2) / 3; i--) {
      const boundary = /\s/u.test(chars[i]);
      if (sentenceEnd.test(chars[i - 1]) || (chars[i - 1] === '.' && boundary))
        return i;
      if (!space && boundary) space = i;
    }
    return space || cut;
  }

  if (blocks?.length) {
    let slide: number | undefined;
    for (const block of blocks) {
      const { start: from, end: until, title, ...location } = block;
      if (slide !== block.slide) {
        slide = block.slide;
        heading = null;
      }
      if (title)
        heading = chars.slice(from, Math.min(until, from + 180)).join('');
      paragraph++;
      let offset = from;
      while (offset < until) {
        const cut = breakAt(offset, until);
        chunks.push({
          start: offset,
          end: cut,
          page: 1,
          paragraph,
          heading,
          location,
        });
        if (cut === until) break;
        offset = cut;
        while (offset > from && size[cut] - size[offset - 1] <= OVERLAP)
          offset--;
      }
    }
    return chunks;
  }

  function flush() {
    if (start < 0) return;
    paragraph++;
    const last = chunks.at(-1);
    if (
      last &&
      last.page === page &&
      size[end] - size[last.start] <= LIMIT &&
      (!startsSection ||
        previousTitle ||
        size[last.end] - size[last.start] < minSection)
    ) {
      last.end = end;
      if (previousTitle) last.heading = heading;
      else if (last.heading !== heading) last.heading = null;
    } else {
      while (start < end) {
        const cut = breakAt(start, end);
        let stop = cut;
        while (stop > start && /\s/u.test(chars[stop - 1])) stop--;
        if (stop > start && stop > (chunks.at(-1)?.end ?? 0))
          chunks.push({ start, end: stop, page, paragraph, heading });
        if (cut === end) break;
        start = cut;
        while (start > 0 && size[cut] - size[start - 1] <= OVERLAP) start--;
        while (start < end && /\s/u.test(chars[start])) start++;
      }
    }
    previousTitle = titleOnly;
    start = -1;
  }

  for (let pos = 0; pos < chars.length;) {
    let next = pos;
    while (
      next < chars.length &&
      chars[next] !== '\n' &&
      !(pdf && chars[next] === '\f')
    )
      next++;
    let stop = next;
    while (pos < stop && /\s/u.test(chars[pos])) pos++;
    while (stop > pos && /\s/u.test(chars[stop - 1])) stop--;
    if (pos === stop) flush();
    else {
      const header =
        chars[pos] === '第' || (markdown && chars[pos] === '#')
          ? section(
              chars.slice(pos, Math.min(stop, pos + 100)).join(''),
              markdown,
            )
          : undefined;
      if (header) {
        flush();
        path.length = header.level - 1;
        path.push(header.label);
        heading =
          Array.from(path.filter(Boolean).join(' / ')).slice(-180).join('') ||
          null;
      }
      if (start < 0) {
        start = pos;
        startsSection = Boolean(header);
      }
      titleOnly = header?.title ?? false;
      end = stop;
    }
    if (chars[next] === '\f') {
      flush();
      page++;
      paragraph = 0;
    }
    pos = next + 1;
  }
  flush();
  return chunks;
}
