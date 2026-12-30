import { buffer } from 'node:stream/consumers';
import { DocumentBody } from './document-body';
import { DocumentError, officeParts, repack } from './office-package';
import { slides } from './office-slides';
import { csv, workbook } from './office-tables';
import { word } from './office-word';

async function parse() {
  const bytes = await buffer(process.stdin);
  const body = new DocumentBody();
  switch (process.argv[2]) {
    case 'docx':
      await word(await officeParts(bytes, 'word/document.xml'), body);
      break;
    case 'xlsx':
      workbook(await repack(await officeParts(bytes, 'xl/workbook.xml')), body);
      break;
    case 'pptx':
      slides(await officeParts(bytes, 'ppt/presentation.xml'), body);
      break;
    case 'csv':
      await csv(bytes, body);
      break;
    default:
      throw new DocumentError('不支持该格式。');
  }
  return body.result();
}

void parse()
  .catch((error: unknown) => ({
    status: 'FAILED',
    text: null,
    error:
      error instanceof DocumentError
        ? error.message
        : '文件格式无效、损坏或压缩包不安全，请检查原件。',
  }))
  .then((result) => process.stdout.write(JSON.stringify(result)));
