import {
  Body,
  CanActivate,
  Controller,
  ExecutionContext,
  Get,
  Header,
  StreamableFile,
  HttpCode,
  Injectable,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  Req,
  SetMetadata,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBody,
  ApiAcceptedResponse,
  ApiCookieAuth,
  ApiHeader,
  ApiCreatedResponse,
  ApiOkResponse,
  ApiParam,
  ApiProduces,
  ApiQuery,
  ApiTags,
} from '@nestjs/swagger';
import type { Request } from 'express';
import { AcceptedResponseDto } from '../../auth/dto';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { ApiException } from '../../../common/errors/api.exception';
import { validationFieldErrors } from '../../../common/errors/validation-field-errors';
import { CurrentTenant } from '../../../common/tenancy/tenant-context.decorator';
import type { TenantContext } from '../../../common/tenancy/tenant-context';
import { WorkspaceGuard } from '../../../common/tenancy/workspace.guard';
import { SessionAuthGuard } from '../../auth/session-auth.guard';
import {
  SyncCallNoteDto,
  CallCountsQueryDto,
  CallCountDto,
  CreateTelephonyCallDto,
  SeatPhoneCodeDto,
  ChangeSeatPhoneDto,
  ManualTelephonyCallDto,
  TelephonyNumberDto,
  TelephonyMatchesDto,
  LinkTelephonyCallDto,
  TelephonyNoteDto,
  TelephonyBindingResponseDto,
  TelephonyBindingsResponseDto,
  TelephonyCallPageResponseDto,
  TelephonyCallQueryDto,
  CallRankingQueryDto,
  CallPeriodQueryDto,
  CallPeriodsDto,
  TeamCallQueryDto,
  TeamSeatDto,
  TelephonyGroupQueryDto,
  TeamCallReportDto,
  TelephonySummaryDto,
  TelephonyCallResponseDto,
  TelephonyHookDto,
  TelephonyHookResponseDto,
  TelephonyRuntimeQueryDto,
  TelephonyRuntimeResponseDto,
  TelephonySettingsResponseDto,
  UpdateTelephonyBindingDto,
  UpdateTelephonySettingsDto,
} from './telephony.dto';
import { TelephonyService } from './telephony.service';

@Controller('workspaces/:tenantCode/telephony')
@ApiTags('telephony')
@ApiCookieAuth('crm_session')
@ApiParam({ name: 'tenantCode', type: String })
@UseGuards(SessionAuthGuard, WorkspaceGuard)
export class TelephonyController {
  constructor(private readonly telephony: TelephonyService) {}
  @Get('settings')
  @ApiOkResponse({ type: TelephonySettingsResponseDto })
  settings(@CurrentTenant() context: TenantContext) {
    return this.telephony.settings(context);
  }
  @Patch('settings')
  @ApiOkResponse({ type: TelephonySettingsResponseDto })
  updateSettings(
    @CurrentTenant() context: TenantContext,
    @Body() input: UpdateTelephonySettingsDto,
  ) {
    return this.telephony.updateSettings(context, input);
  }
  @Get('members')
  @ApiOkResponse({ type: TelephonyBindingsResponseDto })
  members(
    @CurrentTenant() context: TenantContext,
    @Query() query: TelephonyGroupQueryDto,
  ) {
    return this.telephony.members(context, query.groupId);
  }
  @Patch('members/:memberId')
  @ApiParam({ name: 'memberId', format: 'uuid' })
  @ApiOkResponse({ type: TelephonyBindingResponseDto })
  updateMember(
    @CurrentTenant() context: TenantContext,
    @Param('memberId', ParseUUIDPipe) memberId: string,
    @Body() input: UpdateTelephonyBindingDto,
  ) {
    return this.telephony.updateMember(context, memberId, input);
  }
  @Post('my-seat/verification')
  @HttpCode(202)
  @ApiAcceptedResponse({ type: AcceptedResponseDto })
  requestSeatCode(
    @CurrentTenant() context: TenantContext,
    @Body() input: SeatPhoneCodeDto,
    @Req() request: Request,
  ) {
    return this.telephony.requestSeatCode(
      context,
      input,
      request.ip || request.socket.remoteAddress || '127.0.0.1',
    );
  }

  @Get('my-seat/verified-phones')
  @Header('Cache-Control', 'private, no-store')
  @ApiOkResponse({ type: [String] })
  verifiedPhones(@CurrentTenant() context: TenantContext) {
    return this.telephony.verifiedPhones(context);
  }

  @Patch('my-seat/phone')
  @ApiOkResponse({ type: TelephonyBindingResponseDto })
  changeSeatPhone(
    @CurrentTenant() context: TenantContext,
    @Body() input: ChangeSeatPhoneDto,
  ) {
    return this.telephony.changeSeatPhone(context, input);
  }

  @Get('runtime')
  @ApiOkResponse({ type: TelephonyRuntimeResponseDto })
  runtime(
    @CurrentTenant() context: TenantContext,
    @Query() query: TelephonyRuntimeQueryDto,
  ) {
    return this.telephony.runtime(context, query);
  }
  @Post('calls')
  @ApiCreatedResponse({ type: TelephonyCallResponseDto })
  createCall(
    @CurrentTenant() context: TenantContext,
    @Body() input: CreateTelephonyCallDto,
  ) {
    return this.telephony.createCall(context, input);
  }
  @Post('calls/manual')
  @ApiCreatedResponse({ type: TelephonyCallResponseDto })
  manualCall(
    @CurrentTenant() context: TenantContext,
    @Body() input: ManualTelephonyCallDto,
  ) {
    return this.telephony.createCall(context, input);
  }
  @Post('call-counts')
  @HttpCode(200)
  @ApiOkResponse({ type: [CallCountDto] })
  callCounts(
    @CurrentTenant() context: TenantContext,
    @Body() input: CallCountsQueryDto,
  ) {
    return this.telephony.callCounts(context, input);
  }
  @Post('matches')
  @HttpCode(200)
  @ApiOkResponse({ type: TelephonyMatchesDto })
  matches(
    @CurrentTenant() context: TenantContext,
    @Body() input: TelephonyNumberDto,
  ) {
    return this.telephony.matches(context, input.phone);
  }
  @Post('calls/:callId/link')
  @HttpCode(200)
  @ApiParam({ name: 'callId', format: 'uuid' })
  @ApiOkResponse({ type: TelephonyCallResponseDto })
  linkCall(
    @CurrentTenant() context: TenantContext,
    @Param('callId', ParseUUIDPipe) callId: string,
    @Body() input: LinkTelephonyCallDto,
  ) {
    return this.telephony.linkCall(context, callId, input);
  }
  @Post('calls/:callId/follow-up')
  @HttpCode(200)
  @ApiParam({ name: 'callId', format: 'uuid' })
  @ApiOkResponse({ type: AcceptedResponseDto })
  syncNote(
    @CurrentTenant() context: TenantContext,
    @Param('callId', ParseUUIDPipe) callId: string,
    @Body() input: SyncCallNoteDto,
  ) {
    return this.telephony.syncNote(context, callId, input);
  }
  @Patch('calls/:callId/note')
  @ApiParam({ name: 'callId', format: 'uuid' })
  @ApiOkResponse({ type: TelephonyCallResponseDto })
  updateNote(
    @CurrentTenant() context: TenantContext,
    @Param('callId', ParseUUIDPipe) callId: string,
    @Body() input: TelephonyNoteDto,
  ) {
    return this.telephony.updateNote(context, callId, input);
  }
  @Get('summary')
  @ApiOkResponse({ type: TelephonySummaryDto })
  summary(
    @CurrentTenant() context: TenantContext,
    @Query() query: CallRankingQueryDto,
  ) {
    return this.telephony.summary(context, query);
  }
  @Get('periods')
  @ApiOkResponse({ type: CallPeriodsDto })
  periods(
    @CurrentTenant() context: TenantContext,
    @Query() query: CallPeriodQueryDto,
  ) {
    return this.telephony.periods(context, query);
  }
  @Get('calls/export')
  @ApiProduces('text/csv')
  @ApiOkResponse({ schema: { type: 'string', format: 'binary' } })
  @Header('Cache-Control', 'private, no-store')
  async exportCalls(
    @CurrentTenant() context: TenantContext,
    @Query() query: TelephonyCallQueryDto,
  ) {
    const csv = await this.telephony.exportCalls(context, query);
    return new StreamableFile(Buffer.from(csv, 'utf8'), {
      type: 'text/csv; charset=utf-8',
      disposition: 'attachment; filename="calls.csv"',
    });
  }
  @Get('team/seats')
  @ApiOkResponse({ type: [TeamSeatDto] })
  teamSeats(
    @CurrentTenant() context: TenantContext,
    @Query() query: TelephonyGroupQueryDto,
  ) {
    return this.telephony.teamSeats(context, query.groupId);
  }
  @Get('team')
  @ApiOkResponse({ type: TeamCallReportDto })
  team(
    @CurrentTenant() context: TenantContext,
    @Query() query: TeamCallQueryDto,
  ) {
    return this.telephony.team(context, query);
  }
  @Get('calls')
  @ApiOkResponse({ type: TelephonyCallPageResponseDto })
  calls(
    @CurrentTenant() context: TenantContext,
    @Query() query: TelephonyCallQueryDto,
  ) {
    return this.telephony.listCalls(context, query);
  }
  @Post('calls/:callId/reconcile')
  @HttpCode(200)
  @ApiParam({ name: 'callId', format: 'uuid' })
  @ApiOkResponse({ type: TelephonyCallResponseDto })
  reconcileCall(
    @CurrentTenant() context: TenantContext,
    @Param('callId', ParseUUIDPipe) callId: string,
  ) {
    return this.telephony.reconcileCall(context, callId);
  }
  @Post('calls/:callId/close')
  @HttpCode(200)
  @ApiParam({ name: 'callId', format: 'uuid' })
  @ApiOkResponse({ type: TelephonyCallResponseDto })
  closeCall(
    @CurrentTenant() context: TenantContext,
    @Param('callId', ParseUUIDPipe) callId: string,
  ) {
    return this.telephony.closeCall(context, callId);
  }
  @Get('calls/:callId')
  @ApiParam({ name: 'callId', format: 'uuid' })
  @ApiOkResponse({ type: TelephonyCallResponseDto })
  call(
    @CurrentTenant() context: TenantContext,
    @Param('callId', ParseUUIDPipe) callId: string,
  ) {
    return this.telephony.callDetail(context, callId);
  }
}
@Injectable()
export class TelephonyHookGuard implements CanActivate {
  constructor(private readonly telephony: TelephonyService) {}
  async canActivate(context: ExecutionContext) {
    const request = context.switchToHttp().getRequest<{
      headers: { authorization?: string };
      query: Record<string, unknown>;
    }>();
    await this.telephony.authenticateHook(
      request.headers.authorization,
      request.query?.token,
    );
    return true;
  }
}
@Controller('telephony/hooks')
@ApiTags('telephony')
export class TelephonyHookController {
  constructor(private readonly telephony: TelephonyService) {}
  @Post()
  @HttpCode(200)
  @SetMetadata('telephony:authenticated-hook', true)
  @UseGuards(TelephonyHookGuard)
  @ApiHeader({
    name: 'Authorization',
    required: false,
    description: 'Bearer callback credential; or pass it as the token query',
  })
  @ApiQuery({ name: 'token', required: false })
  @ApiOkResponse({ type: TelephonyHookResponseDto })
  @ApiBody({ type: TelephonyHookDto })
  async hook(
    // Untyped so the global pipe does not reject fields the supplier may add;
    // the known fields are still validated strictly below.
    @Body() raw: unknown,
  ) {
    const input = plainToInstance(
      TelephonyHookDto,
      raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {},
    );
    const errors = await validate(input, { whitelist: true });
    if (errors.length)
      throw new ApiException('VALIDATION_FAILED', 400, {
        fieldErrors: validationFieldErrors(errors),
      });
    return this.telephony.hook(input);
  }
}
