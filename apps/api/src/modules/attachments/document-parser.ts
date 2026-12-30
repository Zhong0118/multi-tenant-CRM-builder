import type { Block } from './document-body';
import { extractFileText, type Extracted } from './file-text';
import { parserRevision } from './parse-queue';

export type DocumentResult = Extracted & {
  parserRevision: string;
  metadata: Block[] | null;
};

export interface DocumentParserAdapter {
  parse(
    filename: string,
    bytes: Buffer,
    signal: AbortSignal,
  ): Promise<DocumentResult>;
}

export const offlineParser: DocumentParserAdapter = {
  async parse(filename, bytes, signal) {
    const result = await extractFileText(filename, bytes, signal);
    return {
      ...result,
      parserRevision,
      metadata: result.status === 'READY' ? (result.metadata ?? null) : null,
    };
  },
};
