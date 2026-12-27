import {
  Body,
  Controller,
  Get,
  Header,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  UseGuards,
} from '@nestjs/common';
import {
  ApiCookieAuth,
  ApiOkResponse,
  ApiParam,
  ApiTags,
} from '@nestjs/swagger';
import { CurrentSession } from '../../common/auth/current-user.decorator';
import { CurrentTenant } from '../../common/tenancy/tenant-context.decorator';
import type { TenantContext } from '../../common/tenancy/tenant-context';
import { WorkspaceGuard } from '../../common/tenancy/workspace.guard';
import { SessionAuthGuard } from '../auth/session-auth.guard';
import type { SessionPrincipal } from '../auth/session.service';
import {
  CreateImportJobDto,
  ImportJobControlDto,
  ImportJobDto,
  ImportJobPartDto,
  ImportJobResultDto,
} from './dto/import-job.dto';
import { RecordImportJobsService } from './record-import-jobs.service';

@Controller('workspaces/:tenantCode/objects/:objectCode/records/import-jobs')
@ApiTags('records')
@ApiCookieAuth('crm_session')
@ApiParam({ name: 'tenantCode', type: String })
@ApiParam({ name: 'objectCode', type: String })
@UseGuards(SessionAuthGuard, WorkspaceGuard)
export class RecordImportJobsController {
  constructor(private readonly jobs: RecordImportJobsService) {}
  @Get('')
  @Header('Cache-Control', 'private, no-store')
  @ApiOkResponse({ type: ImportJobDto, isArray: true })
  list(
    @CurrentTenant() context: TenantContext,
    @CurrentSession() session: SessionPrincipal,
    @Param('objectCode') code: string,
  ) {
    return this.jobs.list({ context, sessionId: session.sessionId, code });
  }
  @Post('')
  @HttpCode(200)
  @ApiOkResponse({ type: ImportJobDto })
  create(
    @CurrentTenant() context: TenantContext,
    @CurrentSession() session: SessionPrincipal,
    @Param('objectCode') code: string,
    @Body() input: CreateImportJobDto,
  ) {
    return this.jobs.create(
      { context, sessionId: session.sessionId, code },
      input,
    );
  }
  @Post(':jobId/parts')
  @HttpCode(200)
  @ApiOkResponse({ type: ImportJobDto })
  stage(
    @CurrentTenant() context: TenantContext,
    @CurrentSession() session: SessionPrincipal,
    @Param('objectCode') code: string,
    @Param('jobId', ParseUUIDPipe) jobId: string,
    @Body() input: ImportJobPartDto,
  ) {
    return this.jobs.stage(
      { context, sessionId: session.sessionId, code },
      jobId,
      input,
    );
  }
  @Post(':jobId/control')
  @HttpCode(200)
  @ApiOkResponse({ type: ImportJobDto })
  control(
    @CurrentTenant() context: TenantContext,
    @CurrentSession() session: SessionPrincipal,
    @Param('objectCode') code: string,
    @Param('jobId', ParseUUIDPipe) jobId: string,
    @Body() input: ImportJobControlDto,
  ) {
    return this.jobs.control(
      { context, sessionId: session.sessionId, code },
      jobId,
      input,
    );
  }
  @Get(':jobId/results')
  @Header('Cache-Control', 'private, no-store')
  @ApiOkResponse({ type: ImportJobResultDto, isArray: true })
  results(
    @CurrentTenant() context: TenantContext,
    @CurrentSession() session: SessionPrincipal,
    @Param('objectCode') code: string,
    @Param('jobId', ParseUUIDPipe) jobId: string,
  ) {
    return this.jobs.results(
      { context, sessionId: session.sessionId, code },
      jobId,
    );
  }
}
