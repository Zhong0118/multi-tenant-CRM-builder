import {
  Body,
  Controller,
  Header,
  HttpCode,
  Param,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import {
  ApiCookieAuth,
  ApiOkResponse,
  ApiParam,
  ApiTags,
} from '@nestjs/swagger';
import type { Request } from 'express';
import { CurrentSession } from '../../common/auth/current-user.decorator';
import { CurrentTenant } from '../../common/tenancy/tenant-context.decorator';
import type { TenantContext } from '../../common/tenancy/tenant-context';
import { WorkspaceGuard } from '../../common/tenancy/workspace.guard';
import { SessionAuthGuard } from '../auth/session-auth.guard';
import type { SessionPrincipal } from '../auth/session.service';
import {
  DuplicatePageDto,
  DuplicateScanDto,
  MergeRecordsDto,
} from './dto/record-duplicates.dto';
import { RecordResponseDto } from './dto/record.dto';
import { RecordDuplicatesService } from './record-duplicates.service';

@Controller('workspaces/:tenantCode/objects/:objectCode/record-duplicates')
@ApiTags('records')
@ApiCookieAuth('crm_session')
@ApiParam({ name: 'tenantCode', type: String })
@ApiParam({ name: 'objectCode', type: String })
@UseGuards(SessionAuthGuard, WorkspaceGuard)
export class RecordDuplicatesController {
  constructor(private readonly duplicates: RecordDuplicatesService) {}

  @Post('scan')
  @HttpCode(200)
  @Header('Cache-Control', 'private, no-store')
  @ApiOkResponse({ type: DuplicatePageDto })
  scan(
    @CurrentTenant() context: TenantContext,
    @CurrentSession() session: SessionPrincipal,
    @Param('objectCode') code: string,
    @Body() input: DuplicateScanDto,
  ) {
    return this.duplicates.scan(context, session.sessionId, code, input);
  }

  @Post('merge')
  @HttpCode(200)
  @Header('Cache-Control', 'private, no-store')
  @ApiOkResponse({ type: RecordResponseDto })
  merge(
    @CurrentTenant() context: TenantContext,
    @CurrentSession() session: SessionPrincipal,
    @Param('objectCode') code: string,
    @Body() input: MergeRecordsDto,
    @Req() req: Request & { requestId?: string },
  ) {
    return this.duplicates.merge(context, session.sessionId, code, input, {
      requestId: req.requestId ?? 'req_unknown',
      ip: req.ip,
    });
  }
}
