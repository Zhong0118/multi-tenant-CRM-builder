import {
  Body,
  Controller,
  Get,
  HttpCode,
  Header,
  Param,
  Post,
  Query,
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
  DeletedRecordsPageDto,
  DeletedRecordsQueryDto,
  RestoreRecordsDto,
  RestoreResultDto,
} from './dto/record-recovery.dto';
import { RecordRecoveryService } from './record-recovery.service';

@Controller('workspaces/:tenantCode/objects/:objectCode/deleted-records')
@ApiTags('records')
@ApiCookieAuth('crm_session')
@ApiParam({ name: 'tenantCode', type: String })
@ApiParam({ name: 'objectCode', type: String })
@UseGuards(SessionAuthGuard, WorkspaceGuard)
export class RecordRecoveryController {
  constructor(private readonly recovery: RecordRecoveryService) {}

  @Get()
  @Header('Cache-Control', 'private, no-store')
  @ApiOkResponse({ type: DeletedRecordsPageDto })
  preview(
    @CurrentTenant() context: TenantContext,
    @CurrentSession() session: SessionPrincipal,
    @Param('objectCode') code: string,
    @Query() query: DeletedRecordsQueryDto,
  ) {
    return this.recovery.preview(context, session.sessionId, code, query);
  }

  @Post('restore')
  @HttpCode(200)
  @ApiOkResponse({ type: RestoreResultDto })
  restore(
    @CurrentTenant() context: TenantContext,
    @CurrentSession() session: SessionPrincipal,
    @Param('objectCode') code: string,
    @Body() input: RestoreRecordsDto,
    @Req() req: Request & { requestId?: string },
  ) {
    return this.recovery.restore(context, session.sessionId, code, input, {
      requestId: req.requestId ?? 'req_unknown',
      ip: req.ip,
    });
  }
}
