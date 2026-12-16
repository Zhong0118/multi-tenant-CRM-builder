import {
  attachmentFilename,
  validateAttachment,
  MAX_WORKSPACE_FILE_BYTES,
  MAX_ATTACHMENT_BYTES,
  initialParseStatus,
} from './attachment-policy';
describe('attachment boundary', () => {
  it('preserves Chinese multipart filenames', () =>
    expect(attachmentFilename(Buffer.from('报价.pdf').toString('latin1'))).toBe(
      '报价.pdf',
    ));
  it('normalizes path and header control characters', () => {
    expect(attachmentFilename('../报价\r\n.pdf')).toBe('报价__.pdf');
  });
  it('rejects empty, oversized and executable uploads', () => {
    for (const [name, size] of [
      ['a.txt', 0],
      ['a.pdf', 5242881],
      ['a.exe', 20],
      ['macro.pptm', 20],
    ] as const)
      expect(() => validateAttachment(name, Buffer.alloc(size))).toThrow();
  });
  it('accepts .pptx as a download without enabling document text extraction', () => {
    expect(() =>
      validateAttachment('slides.PPTX', Buffer.from('deck')),
    ).not.toThrow();
    expect(initialParseStatus('slides.PPTX')).toBe('UNSUPPORTED');
  });
  it('accepts Markdown record attachments', () =>
    expect(() =>
      validateAttachment('memo.md', Buffer.from('memo')),
    ).not.toThrow());
  it('keeps separate limits for workspace files and record attachments', () => {
    const large = Buffer.alloc(MAX_ATTACHMENT_BYTES + 1);
    expect(() => validateAttachment('a.pdf', large)).toThrow();
    expect(() =>
      validateAttachment('a.pdf', large, MAX_WORKSPACE_FILE_BYTES),
    ).not.toThrow();
    expect(() =>
      validateAttachment(
        'a.pdf',
        Buffer.alloc(MAX_WORKSPACE_FILE_BYTES + 1),
        MAX_WORKSPACE_FILE_BYTES,
      ),
    ).toThrow();
  });
  it('initializes parsing only for supported extensions', () => {
    for (const ext of ['MD', 'txt', 'pdf'])
      expect(initialParseStatus('a.' + ext)).toBe('PENDING');
    for (const ext of ['csv', 'png', 'jpg', 'jpeg', 'docx', 'xlsx'])
      expect(initialParseStatus('a.' + ext)).toBe('UNSUPPORTED');
  });
  it('accepts a bounded document', () =>
    expect(() =>
      validateAttachment('notes.txt', Buffer.from('notes')),
    ).not.toThrow());
});
