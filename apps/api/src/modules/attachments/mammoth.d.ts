declare module 'mammoth/lib/unzip' {
  export function openZip(input: { buffer: Buffer }): Promise<unknown>;
}
declare module 'mammoth/lib/docx/docx-reader' {
  export interface WordNode {
    type: string;
    value?: string;
    children?: WordNode[];
    styleName?: string;
    styleId?: string;
  }
  export function read(
    zip: unknown,
    input: object,
    options: { externalFileAccess: false },
  ): Promise<{ value: WordNode }>;
}
