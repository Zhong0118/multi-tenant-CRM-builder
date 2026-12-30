import {
  Body,
  Controller,
  Get,
  Header,
  HttpCode,
  Post,
  Put,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import {
  ApiCookieAuth,
  ApiNoContentResponse,
  ApiOkResponse,
  ApiParam,
  ApiTags,
} from '@nestjs/swagger';
import type { Request, Response } from 'express';
import { CurrentTenant } from '../../common/tenancy/tenant-context.decorator';
import type { TenantContext } from '../../common/tenancy/tenant-context';
import { WorkspaceGuard } from '../../common/tenancy/workspace.guard';
import { SessionAuthGuard } from '../auth/session-auth.guard';
import { FileSemanticAccessDto } from '../files/files.dto';
import {
  KnowledgeConfigDto,
  AssistantKnowledgeAccessDto,
  KnowledgePreviewDto,
  KnowledgePreviewQueryDto,
  KnowledgeAnswerDto,
  KnowledgeTurnDto,
} from './dto/knowledge.dto';
import { KnowledgeAccessService } from './knowledge-access';
import { KnowledgeAnswerService } from './knowledge-answer.service';

@Controller('workspaces/:tenantCode/ai/knowledge')
@ApiTags('ai')
@ApiCookieAuth('crm_session')
@ApiParam({ name: 'tenantCode', type: String })
@UseGuards(SessionAuthGuard, WorkspaceGuard)
export class KnowledgeController {
  constructor(
    private readonly access: KnowledgeAccessService,
    private readonly answers: KnowledgeAnswerService,
  ) {}

  @Get()
  @Header('Cache-Control', 'no-store')
  @ApiOkResponse({ type: KnowledgeConfigDto })
  config(@CurrentTenant() ctx: TenantContext) {
    return this.access.config(ctx);
  }

  @Put()
  @HttpCode(204)
  @ApiNoContentResponse()
  set(
    @CurrentTenant() ctx: TenantContext,
    @Body() dto: FileSemanticAccessDto,
    @Req() req: Request & { requestId?: string },
  ) {
    return this.access.set(ctx, dto, {
      requestId: req.requestId ?? 'unknown',
      ip: req.ip,
    });
  }

  @Put('assistant')
  @HttpCode(204)
  @ApiNoContentResponse()
  setAssistant(
    @CurrentTenant() ctx: TenantContext,
    @Body() dto: AssistantKnowledgeAccessDto,
    @Req() req: Request & { requestId?: string },
  ) {
    return this.access.setAssistant(ctx, dto, {
      requestId: req.requestId ?? 'unknown',
      ip: req.ip,
    });
  }

  @Post('preview')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  @ApiOkResponse({ type: KnowledgePreviewDto })
  preview(
    @CurrentTenant() ctx: TenantContext,
    @Body() dto: KnowledgePreviewQueryDto,
  ) {
    return this.answers.preview(ctx, dto);
  }

  @Post('answers')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  @ApiOkResponse({ type: KnowledgeTurnDto })
  answer(
    @CurrentTenant() ctx: TenantContext,
    @Body() dto: KnowledgeAnswerDto,
    @Res({ passthrough: true }) res: Response,
  ) {
    const cancel = new AbortController();
    res.once('close', () => cancel.abort());
    return this.answers.answer(ctx, dto, cancel.signal);
  }
}
