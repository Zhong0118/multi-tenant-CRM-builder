import { fileOcr } from './file-ocr';
import {
  ArgumentsHost,
  Catch,
  UseFilters,
  Body,
  Controller,
  Delete,
  Get,
  Header,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  Query,
  Req,
  Res,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import {
  ApiBody,
  ApiConsumes,
  ApiCookieAuth,
  ApiCreatedResponse,
  ApiNoContentResponse,
  ApiOkResponse,
  ApiParam,
  ApiProduces,
  ApiTags,
} from '@nestjs/swagger';
import type { Request, Response } from 'express';
import { SessionAuthGuard } from '../auth/session-auth.guard';
import { WorkspaceGuard } from '../../common/tenancy/workspace.guard';
import { CurrentTenant } from '../../common/tenancy/tenant-context.decorator';
import type { TenantContext } from '../../common/tenancy/tenant-context';
import { MAX_WORKSPACE_FILE_BYTES } from '../attachments/attachment-policy';
import { AttachmentDto } from '../attachments/attachments.dto';
import { sendAttachment } from '../attachments/attachment-download';
import { FilesService, type Upload } from './files.service';
import { SemanticAccessService } from './semantic-access';
import { FileSemanticService } from './file-semantic.service';
import {
  CopyToRecordDto,
  DownloadQueryDto,
  FileDetailDto,
  FileItemDto,
  FileQueryDto,
  FileTextDto,
  FileTextQueryDto,
  FileVersionDto,
  FilesPageDto,
  FileSemanticAccessDto,
  FileAutomationDto,
  FileIndexControlDto,
  FileSemanticModelDto,
  FileSemanticQueryDto,
  FileSemanticStatusDto,
  FileOcrStatusDto,
  PublishDto,
  SetKnowledgeDto,
  UploadFileDto,
} from './files.dto';

import { ApiException } from '../../common/errors/api.exception';
import { ApiExceptionFilter } from '../../common/errors/api-exception.filter';

@Catch(ApiException)
class FilesAccessFilter extends ApiExceptionFilter {
  override catch(error: ApiException, host: ArgumentsHost) {
    super.catch(
      error.code === 'WORKSPACE_FORBIDDEN'
        ? new ApiException('RECORD_NOT_FOUND', 404)
        : error,
      host,
    );
  }
}
type FileRequest = Request & { requestId?: string };
const meta = (r: FileRequest) => ({
  requestId: r.requestId ?? 'unknown',
  ip: r.ip,
});
const binary = { type: 'string', format: 'binary' };
const upload = FileInterceptor('file', {
  limits: { fileSize: MAX_WORKSPACE_FILE_BYTES, files: 1, fields: 4 },
});
@Controller('workspaces/:tenantCode/files')
@ApiTags('files')
@ApiCookieAuth('crm_session')
@ApiParam({ name: 'tenantCode', type: String })
@UseGuards(SessionAuthGuard, WorkspaceGuard)
@UseFilters(FilesAccessFilter)
export class FilesController {
  constructor(
    private readonly files: FilesService,
    private readonly semantic: FileSemanticService,
    private readonly semanticAccess: SemanticAccessService,
  ) {}
  @Get()
  @Header('Cache-Control', 'private, no-store')
  @ApiOkResponse({ type: FilesPageDto })
  list(@CurrentTenant() context: TenantContext, @Query() query: FileQueryDto) {
    return this.semantic.list(context, query);
  }
  @Put('semantic-automation')
  @HttpCode(204)
  @ApiNoContentResponse()
  setAutomation(
    @CurrentTenant() ctx: TenantContext,
    @Body() body: FileAutomationDto,
    @Req() r: FileRequest,
  ) {
    return this.semanticAccess.automate(ctx, body, meta(r));
  }
  @Put(':id/versions/:versionId/knowledge/semantic')
  @ApiOkResponse({ type: FileSemanticStatusDto })
  controlIndex(
    @CurrentTenant() ctx: TenantContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('versionId', ParseUUIDPipe) versionId: string,
    @Body() body: FileIndexControlDto,
  ) {
    return this.semantic.control(ctx, id, versionId, body);
  }
  @Put('semantic-access')
  @HttpCode(204)
  @ApiNoContentResponse()
  setSemanticAccess(
    @CurrentTenant() ctx: TenantContext,
    @Body() body: FileSemanticAccessDto,
    @Req() r: FileRequest,
  ) {
    return this.semanticAccess.set(ctx, body, meta(r));
  }
  @Post('semantic-search')
  @HttpCode(200)
  @Header('Cache-Control', 'private, no-store')
  @ApiOkResponse({ type: FilesPageDto })
  searchSemantic(
    @CurrentTenant() ctx: TenantContext,
    @Body() body: FileSemanticQueryDto,
  ) {
    return this.semantic.search(ctx, body);
  }
  @Get(':id/versions/:versionId/knowledge/semantic')
  @Header('Cache-Control', 'private, no-store')
  @ApiOkResponse({ type: FileSemanticStatusDto })
  semanticStatus(
    @CurrentTenant() ctx: TenantContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('versionId', ParseUUIDPipe) versionId: string,
  ) {
    return this.semantic.status(ctx, id, versionId);
  }
  @Post(':id/versions/:versionId/knowledge/semantic')
  @HttpCode(200)
  @Header('Cache-Control', 'private, no-store')
  @ApiOkResponse({ type: FileSemanticStatusDto })
  buildSemantic(
    @CurrentTenant() ctx: TenantContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('versionId', ParseUUIDPipe) versionId: string,
    @Body() body: FileSemanticModelDto,
  ) {
    return this.semantic.build(ctx, id, versionId, body.modelKey);
  }
  @Delete(':id/versions/:versionId/knowledge/semantic')
  @HttpCode(204)
  @ApiNoContentResponse()
  removeSemantic(
    @CurrentTenant() ctx: TenantContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('versionId', ParseUUIDPipe) versionId: string,
    @Req() r: FileRequest,
  ) {
    return this.semantic.remove(ctx, id, versionId, meta(r));
  }
  @Post()
  @UseInterceptors(upload)
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: {
      type: 'object',
      required: ['file', 'scope'],
      properties: {
        file: binary,
        scope: { type: 'string', enum: ['COMPANY', 'OBJECT', 'PERSONAL'] },
        title: { type: 'string', maxLength: 180 },
        objectCode: { type: 'string' },
        status: { type: 'string', enum: ['DRAFT', 'PUBLISHED'] },
      },
    },
  })
  @ApiCreatedResponse({ type: FileItemDto })
  create(
    @CurrentTenant() context: TenantContext,
    @Body() create: UploadFileDto,
    @UploadedFile() file: Upload | undefined,
    @Req() r: FileRequest,
  ) {
    return this.files.upload(context, file, meta(r), { create });
  }
  @Get(':id')
  @Header('Cache-Control', 'private, no-store')
  @ApiOkResponse({ type: FileDetailDto })
  detail(
    @CurrentTenant() context: TenantContext,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.files.detail(context, id);
  }
  @Post(':id/copy-to-record')
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiCreatedResponse({ type: AttachmentDto })
  copyToRecord(
    @CurrentTenant() context: TenantContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: CopyToRecordDto,
    @Req() r: FileRequest,
  ) {
    return this.files.copyToRecord(context, id, body, meta(r));
  }
  @Post(':id/versions')
  @UseInterceptors(
    FileInterceptor('file', {
      limits: { fileSize: MAX_WORKSPACE_FILE_BYTES, files: 1, fields: 0 },
    }),
  )
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: {
      type: 'object',
      required: ['file'],
      properties: { file: binary },
    },
  })
  @ApiCreatedResponse({ type: FileItemDto })
  version(
    @CurrentTenant() context: TenantContext,
    @Param('id', ParseUUIDPipe) id: string,
    @UploadedFile() file: Upload | undefined,
    @Req() r: FileRequest,
  ) {
    return this.files.upload(context, file, meta(r), { id });
  }
  @Get(':id/versions/:versionId/text')
  @Header('Cache-Control', 'private, no-store')
  @ApiOkResponse({ type: FileTextDto })
  text(
    @CurrentTenant() context: TenantContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('versionId', ParseUUIDPipe) versionId: string,
    @Query() query: FileTextQueryDto,
  ) {
    return this.files.text(context, id, versionId, query.library);
  }
  @Put(':id/versions/:versionId/knowledge')
  @HttpCode(204)
  @ApiNoContentResponse()
  addToLibrary(
    @CurrentTenant() context: TenantContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('versionId', ParseUUIDPipe) versionId: string,
    @Body() body: SetKnowledgeDto,
    @Req() r: FileRequest,
  ) {
    return this.files.manageKnowledge(
      context,
      id,
      versionId,
      { category: body.category },
      meta(r),
    );
  }
  @Put(':id/versions/:versionId/knowledge/index')
  @HttpCode(204)
  @ApiNoContentResponse()
  indexLibraryVersion(
    @CurrentTenant() context: TenantContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('versionId', ParseUUIDPipe) versionId: string,
    @Req() r: FileRequest,
  ) {
    return this.files.manageKnowledge(context, id, versionId, 'index', meta(r));
  }
  @Delete(':id/versions/:versionId/knowledge')
  @HttpCode(204)
  @ApiNoContentResponse()
  removeFromLibrary(
    @CurrentTenant() context: TenantContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('versionId', ParseUUIDPipe) versionId: string,
    @Req() r: FileRequest,
  ) {
    return this.files.manageKnowledge(
      context,
      id,
      versionId,
      { category: null },
      meta(r),
    );
  }
  @Post(':id/versions/:versionId/ocr')
  @HttpCode(200)
  @Header('Cache-Control', 'private, no-store')
  @ApiOkResponse({ type: FileOcrStatusDto })
  startOcr(
    @CurrentTenant() ctx: TenantContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('versionId', ParseUUIDPipe) versionId: string,
    @Body() body: FileSemanticModelDto,
  ) {
    return this.files.run(ctx, (tx) =>
      fileOcr(tx, ctx, id, versionId, body.modelKey),
    );
  }
  @Put(':id/versions/:versionId/ocr')
  @HttpCode(200)
  @Header('Cache-Control', 'private, no-store')
  @ApiOkResponse({ type: FileOcrStatusDto })
  controlOcr(
    @CurrentTenant() ctx: TenantContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('versionId', ParseUUIDPipe) versionId: string,
    @Body() body: FileIndexControlDto,
  ) {
    return this.files.run(ctx, (tx) => fileOcr(tx, ctx, id, versionId, body));
  }
  @Get(':id/versions/:versionId/ocr')
  @HttpCode(200)
  @Header('Cache-Control', 'private, no-store')
  @ApiOkResponse({ type: FileOcrStatusDto })
  ocrStatus(
    @CurrentTenant() ctx: TenantContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('versionId', ParseUUIDPipe) versionId: string,
  ) {
    return this.files.run(ctx, (tx) => fileOcr(tx, ctx, id, versionId));
  }
  @Post(':id/versions/:versionId/parse')
  @HttpCode(200)
  @ApiOkResponse({ type: FileVersionDto })
  parse(
    @CurrentTenant() context: TenantContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('versionId', ParseUUIDPipe) versionId: string,
    @Req() r: FileRequest,
  ) {
    return this.files.parse(context, id, versionId, meta(r));
  }
  @Post(':id/versions/:versionId/publish')
  @HttpCode(200)
  @ApiOkResponse({ type: FileItemDto })
  publish(
    @CurrentTenant() context: TenantContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('versionId', ParseUUIDPipe) versionId: string,
    @Body() dates: PublishDto,
    @Req() r: FileRequest,
  ) {
    return this.files.publication(context, id, versionId, dates ?? {}, meta(r));
  }
  @Post(':id/versions/:versionId/withdraw')
  @HttpCode(200)
  @ApiOkResponse({ type: FileItemDto })
  withdraw(
    @CurrentTenant() context: TenantContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('versionId', ParseUUIDPipe) versionId: string,
    @Req() r: FileRequest,
  ) {
    return this.files.publication(context, id, versionId, null, meta(r));
  }
  @Get(':id/download')
  @ApiProduces('application/octet-stream')
  @ApiOkResponse({ schema: binary })
  async download(
    @CurrentTenant() context: TenantContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Query() query: DownloadQueryDto,
    @Res() res: Response,
  ) {
    const item = await this.files.download(
      context,
      id,
      query.versionId,
      query.library,
    );
    sendAttachment(res, item.filename, Buffer.from(item.content!));
  }
  @Delete(':id')
  @HttpCode(204)
  @ApiNoContentResponse()
  remove(
    @CurrentTenant() context: TenantContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Req() r: FileRequest,
  ) {
    return this.files.remove(context, id, meta(r));
  }
}
