import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayUnique,
  IsArray,
  IsBoolean,
  IsDateString,
  IsDefined,
  IsIn,
  IsInt,
  IsObject,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Matches,
  Min,
  MinLength,
  ValidateIf,
  ValidateNested,
} from 'class-validator';
import {
  IntersectionType,
  ApiProperty,
  ApiPropertyOptional,
} from '@nestjs/swagger';

export const TELEPHONY_MODES = ['MOCK', 'YUNSHENG'] as const;
export const CALL_STATUSES = [
  'REQUESTED',
  'ACCEPTED',
  'UNKNOWN',
  'CONNECTED',
  'NOT_CONNECTED',
  'ENDED',
  'FAILED',
] as const;
export const TELEPHONY_REASONS = [
  'NOT_ENABLED',
  'PLATFORM_NOT_READY',
  'MINUTES_EXHAUSTED',
  'MEMBER_NOT_CONFIGURED',
] as const;
export type TelephonyReason = (typeof TELEPHONY_REASONS)[number];
export const SEAT_STATUSES = ['NONE', 'PENDING', 'READY', 'FAILED'] as const;
export class TelephonyPhoneFieldsDto {
  @ApiProperty() @IsString() @MinLength(1) @MaxLength(64) objectCode!: string;
  @ApiProperty({ type: [String] })
  @IsArray()
  @ArrayMaxSize(50)
  @ArrayUnique()
  @IsString({ each: true })
  @MaxLength(64, { each: true })
  fieldKeys!: string[];
}
export class UpdateTelephonySettingsDto {
  @ApiProperty() @IsInt() @Min(0) version!: number;
  @ApiProperty({ type: [TelephonyPhoneFieldsDto] })
  @IsArray()
  @ArrayMaxSize(100)
  @ValidateNested({ each: true })
  @Type(() => TelephonyPhoneFieldsDto)
  phoneFields!: TelephonyPhoneFieldsDto[];
}
export class TelephonyPlanSummaryDto {
  @ApiProperty() name!: string;
  @ApiProperty() seats!: number;
  @ApiProperty() monthlyMinutes!: number;
}
export class TelephonyUsageDto {
  /** First day of the company's month, YYYY-MM-DD. */
  @ApiProperty() month!: string;
  @ApiProperty() usedMinutes!: number;
  @ApiProperty() extraMinutes!: number;
  /** Plan minutes plus this month's added minutes. */
  @ApiProperty() allowance!: number;
  @ApiProperty() seatsEnabled!: number;
}
/** What a company administrator sees: never money or the platform account. */
export class TelephonySettingsResponseDto {
  @ApiProperty({ enum: TELEPHONY_MODES }) mode!: 'MOCK' | 'YUNSHENG';
  @ApiProperty() version!: number;
  @ApiProperty({ type: [TelephonyPhoneFieldsDto] })
  phoneFields!: TelephonyPhoneFieldsDto[];
  @ApiProperty({ type: TelephonyPlanSummaryDto, nullable: true })
  plan!: TelephonyPlanSummaryDto | null;
  @ApiProperty({ type: TelephonyUsageDto }) usage!: TelephonyUsageDto;
  @ApiProperty() lineReady!: boolean;
  @ApiProperty({ enum: ['SMS', 'SIMULATED'], nullable: true })
  phoneVerification!: 'SMS' | 'SIMULATED' | null;
}
export class UpdateTelephonyBindingDto {
  @ApiProperty() @IsInt() @Min(0) version!: number;
  @ApiPropertyOptional()
  @ValidateIf((_object, value: unknown) => value !== undefined)
  @IsBoolean()
  allowManual?: boolean;
  @ApiPropertyOptional()
  @ValidateIf((_object, value: unknown) => value !== undefined)
  @IsBoolean()
  allowPhoneChange?: boolean;
  @ApiProperty() @IsBoolean() enabled!: boolean;
  @ApiProperty() @IsString() @MaxLength(20) phone!: string;
}
export class TelephonyBindingResponseDto {
  @ApiProperty() memberId!: string;
  @ApiProperty() displayName!: string;
  @ApiProperty() status!: string;
  @ApiProperty() version!: number;
  @ApiProperty() enabled!: boolean;
  @ApiProperty() allowManual!: boolean;
  @ApiProperty() allowPhoneChange!: boolean;
  @ApiProperty() phone!: string;
  @ApiProperty({ enum: SEAT_STATUSES }) seatStatus!:
    'NONE' | 'PENDING' | 'READY' | 'FAILED';
  @ApiProperty({ type: String, nullable: true }) callbackNumber!: string | null;
  /** The supplier's reason when creating or updating the seat failed. */
  @ApiProperty({ type: String, nullable: true }) seatError!: string | null;
}
export class TelephonyBindingsResponseDto {
  @ApiProperty({ type: [TelephonyBindingResponseDto] })
  members!: TelephonyBindingResponseDto[];
}
export class TelephonyRuntimeQueryDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(64)
  objectCode?: string;
  @ApiPropertyOptional() @IsOptional() @IsUUID() recordId?: string;
}
export class TelephonyRuntimeFieldDto {
  @ApiProperty() fieldKey!: string;
  @ApiProperty() label!: string;
  /** This member's unfinished call to this record's current field value. */
  @ApiPropertyOptional({ type: String }) openCallId?: string;
}
export class SeatPhoneCodeDto {
  @ApiProperty() @IsInt() @Min(1) version!: number;
  @ApiProperty({ enum: TELEPHONY_MODES }) @IsIn(TELEPHONY_MODES) mode!:
    'MOCK' | 'YUNSHENG';
  @ApiProperty() @IsString() @MaxLength(20) phone!: string;
}
export class ChangeSeatPhoneDto extends SeatPhoneCodeDto {
  @ApiProperty() @IsString() @Matches(/^\d{6}$/) code!: string;
}

export class MyTelephonySeatDto {
  @ApiProperty() version!: number;
  @ApiProperty() enabled!: boolean;
  @ApiProperty() allowPhoneChange!: boolean;
  @ApiProperty({ enum: SEAT_STATUSES }) status!: (typeof SEAT_STATUSES)[number];
  @ApiProperty({ type: String, nullable: true }) callbackNumber!: string | null;
  @ApiProperty({ enum: ['SMS', 'SIMULATED'], nullable: true })
  phoneVerification!: 'SMS' | 'SIMULATED' | null;
}
export class TelephonyGroupDto {
  @ApiProperty() id!: string;
  @ApiProperty() name!: string;
}
export class TelephonyRuntimeResponseDto {
  @ApiPropertyOptional({ type: [TelephonyGroupDto] })
  teamGroups?: TelephonyGroupDto[];
  /** Available on the workspace runtime only, never a data-access grant. */
  @ApiPropertyOptional() hasDirectReports?: boolean;
  @ApiProperty({ type: MyTelephonySeatDto, nullable: true })
  seat!: MyTelephonySeatDto | null;
  /** The company has a plan. */
  @ApiProperty() enabled!: boolean;
  @ApiProperty() allowManual!: boolean;
  /** The company has calls on record, so the call log stays reachable. */
  @ApiProperty() hasHistory!: boolean;
  @ApiProperty({ enum: TELEPHONY_MODES })
  mode!: (typeof TELEPHONY_MODES)[number];
  @ApiProperty() available!: boolean;
  @ApiProperty({ enum: TELEPHONY_REASONS, nullable: true })
  reason!: TelephonyReason | null;
  @ApiProperty({ type: String, nullable: true }) callerPhone!: string | null;
  @ApiProperty() liveEnabled!: boolean;
  /** A single unambiguous open call among this record's visible phone fields. */
  @ApiProperty({ type: String, nullable: true }) openCallId!: string | null;
  @ApiProperty({ type: [TelephonyRuntimeFieldDto] })
  fields!: TelephonyRuntimeFieldDto[];
}
export class TelephonyCallConfirmationDto {
  @ApiProperty({ enum: TELEPHONY_MODES })
  @IsIn(TELEPHONY_MODES)
  mode!: (typeof TELEPHONY_MODES)[number];
  @ApiProperty() @IsString() @MinLength(1) @MaxLength(20) callerPhone!: string;
  @ApiProperty() @IsString() @MinLength(1) @MaxLength(20) calleePhone!: string;
}
export class ManualTelephonyCallDto {
  @ApiProperty({ format: 'uuid' }) @IsUUID() requestId!: string;
  @ApiProperty({ type: TelephonyCallConfirmationDto })
  @IsDefined()
  @IsObject()
  @ValidateNested()
  @Type(() => TelephonyCallConfirmationDto)
  confirmation!: TelephonyCallConfirmationDto;
}
export class CreateTelephonyCallDto extends ManualTelephonyCallDto {
  @ApiPropertyOptional({ format: 'uuid' })
  @ValidateIf(
    (input: CreateTelephonyCallDto) =>
      input.followUpId !== undefined || input.followUpVersion !== undefined,
  )
  @IsUUID()
  followUpId?: string;
  @ApiPropertyOptional({ minimum: 1 })
  @ValidateIf(
    (input: CreateTelephonyCallDto) =>
      input.followUpId !== undefined || input.followUpVersion !== undefined,
  )
  @IsInt()
  @Min(1)
  @Max(2147483647)
  followUpVersion?: number;
  @ApiProperty() @IsString() @MinLength(1) @MaxLength(64) objectCode!: string;
  @ApiProperty({ format: 'uuid' }) @IsUUID() recordId!: string;
  @ApiProperty() @IsString() @MinLength(1) @MaxLength(64) fieldKey!: string;
}
export class LinkTelephonyCallDto {
  @ApiProperty() @IsString() @MinLength(1) @MaxLength(64) objectCode!: string;
  @ApiProperty({ format: 'uuid' }) @IsUUID() recordId!: string;
  @ApiProperty() @IsString() @MinLength(1) @MaxLength(64) fieldKey!: string;
}
export class TelephonyNumberDto {
  @ApiProperty() @IsString() @MaxLength(20) phone!: string;
}
export class TelephonyMatchDto extends LinkTelephonyCallDto {
  @ApiProperty() objectName!: string;
  @ApiProperty() title!: string;
  @ApiProperty() recordNo!: string;
}
export class PhoneCreateTargetDto {
  @ApiProperty() objectCode!: string;
  @ApiProperty() objectName!: string;
  @ApiProperty() fieldKey!: string;
  @ApiProperty() fieldLabel!: string;
}
export class TelephonyMatchesDto {
  @ApiProperty({ type: [TelephonyMatchDto] }) items!: TelephonyMatchDto[];
  @ApiProperty({ type: [PhoneCreateTargetDto] })
  createTargets!: PhoneCreateTargetDto[];
}
export class TelephonyNoteDto {
  @ApiProperty() @IsString() @MaxLength(1000) note!: string;
  @ApiProperty() @IsString() @MaxLength(1000) previousNote!: string;
}
export class TelephonyGroupQueryDto {
  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  groupId?: string;
}
export class TelephonyReportQueryDto extends TelephonyGroupQueryDto {
  @ApiPropertyOptional() @IsOptional() @IsUUID() memberId?: string;
  @ApiPropertyOptional()
  @IsOptional()
  @IsDateString({ strict: true })
  dateFrom?: string;
  @ApiPropertyOptional()
  @IsOptional()
  @IsDateString({ strict: true })
  dateTo?: string;
  @ApiPropertyOptional({ enum: TELEPHONY_MODES })
  @IsOptional()
  @IsIn(TELEPHONY_MODES)
  mode?: (typeof TELEPHONY_MODES)[number];
}
const SORT_FIELDS = [
  'displayName',
  'total',
  'connected',
  'missed',
  'rate',
  'connectedSeconds',
  'avgConnectedSeconds',
  'billedMinutes',
] as const;
export class CallRankingQueryDto extends TelephonyReportQueryDto {
  @ApiPropertyOptional({ enum: SORT_FIELDS })
  @IsOptional()
  @IsIn(SORT_FIELDS)
  sortBy?: (typeof SORT_FIELDS)[number];
  @ApiPropertyOptional({ enum: ['asc', 'desc'] })
  @IsOptional()
  @IsIn(['asc', 'desc'])
  order?: 'asc' | 'desc';
  @ApiPropertyOptional({ enum: ['true', 'false'] })
  @IsOptional()
  @IsIn(['true', 'false'])
  includeZero?: 'true' | 'false';
}
export class CallPeriodQueryDto extends TelephonyReportQueryDto {
  @ApiProperty({ enum: ['day', 'month'] })
  @IsIn(['day', 'month'])
  granularity!: 'day' | 'month';
  @ApiPropertyOptional({ enum: ['team'] })
  @IsOptional()
  @IsIn(['team'])
  scope?: 'team';
}
export class CallTotalsDto {
  @ApiProperty({ type: Number, nullable: true }) avgConnectedSeconds!:
    number | null;
  @ApiProperty() billedMinutes!: number;
  @ApiProperty() total!: number;
  @ApiProperty() connected!: number;
  @ApiProperty() missed!: number;
  @ApiProperty() connectedSeconds!: number;
  @ApiProperty() requested!: number;
  @ApiProperty() accepted!: number;
  @ApiProperty() unknown!: number;
  @ApiProperty() failed!: number;
  @ApiProperty() ended!: number;
}
export class MemberCallTotalsDto extends CallTotalsDto {
  @ApiProperty() memberId!: string;
  @ApiProperty() displayName!: string;
}
export class CallPeriodDto extends MemberCallTotalsDto {
  @ApiProperty() period!: string;
}
export class CallPeriodsDto {
  @ApiProperty({ type: [CallPeriodDto] }) items!: CallPeriodDto[];
  @ApiProperty({ type: CallTotalsDto }) totals!: CallTotalsDto;
}
export class CallDayDto extends CallTotalsDto {
  @ApiProperty() date!: string;
}
class CallOverviewDto {
  @ApiProperty() timezone!: string;
  @ApiProperty({ type: CallTotalsDto }) today!: CallTotalsDto;
  @ApiProperty({ type: CallTotalsDto }) thisMonth!: CallTotalsDto;
  @ApiProperty({ type: [CallDayDto] }) trend!: CallDayDto[];
}
export class TelephonySummaryDto extends CallOverviewDto {
  @ApiProperty({ enum: TELEPHONY_MODES })
  mode!: (typeof TELEPHONY_MODES)[number];
  @ApiProperty({ type: CallTotalsDto }) totals!: CallTotalsDto;
  @ApiProperty({ type: [MemberCallTotalsDto] }) members!: MemberCallTotalsDto[];
}

class PagedCallReportQueryDto extends TelephonyReportQueryDto {
  @ApiPropertyOptional()
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(2147483647)
  minDurationSeconds?: number;
  @ApiPropertyOptional()
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(2147483647)
  maxDurationSeconds?: number;
  @ApiPropertyOptional({ default: 1 })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page: number = 1;
  @ApiPropertyOptional({ default: 20, maximum: 100 })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit: number = 20;
}
export class TeamCallQueryDto extends IntersectionType(
  PagedCallReportQueryDto,
  CallRankingQueryDto,
) {
  @ApiPropertyOptional({ enum: CALL_STATUSES })
  @IsOptional()
  @IsIn(CALL_STATUSES)
  status?: string;
}
export class TeamCallMemberDto extends MemberCallTotalsDto {
  @ApiProperty({ format: 'date-time' }) since!: string;
}
export class TeamSeatDto {
  @ApiProperty() memberId!: string;
  @ApiProperty() displayName!: string;
  @ApiProperty() groupName!: string;
  @ApiProperty() enabled!: boolean;
  @ApiProperty({ enum: SEAT_STATUSES })
  seatStatus!: TelephonyBindingResponseDto['seatStatus'];
  @ApiProperty() maskedPhone!: string;
}
export class TeamCallItemDto {
  @ApiProperty() groupName!: string;
  @ApiProperty() billedMinutes!: number;
  @ApiPropertyOptional() recordId?: string;
  @ApiPropertyOptional() objectCode?: string;
  @ApiPropertyOptional() recordTitle?: string;
  @ApiPropertyOptional() calleePhone?: string;
  @ApiPropertyOptional() note?: string;
  @ApiPropertyOptional() recordingUrl?: string;
  @ApiProperty() memberId!: string;
  @ApiProperty({ format: 'date-time' }) createdAt!: string;
  @ApiProperty({ enum: CALL_STATUSES }) status!: string;
  @ApiProperty({ type: Number, nullable: true }) durationSeconds!:
    number | null;
}
export class TeamCallReportDto extends CallOverviewDto {
  @ApiProperty({ enum: TELEPHONY_MODES })
  mode!: (typeof TELEPHONY_MODES)[number];
  @ApiProperty({ type: CallTotalsDto }) totals!: CallTotalsDto;
  @ApiProperty({ type: [TeamCallMemberDto] }) members!: TeamCallMemberDto[];
  @ApiProperty({ type: [TeamCallItemDto] }) items!: TeamCallItemDto[];
  @ApiProperty() total!: number;
}
export class CallCountsQueryDto {
  @ApiProperty() @IsString() @MinLength(1) @MaxLength(64) objectCode!: string;
  @ApiProperty({ type: [String], maxItems: 1000 })
  @IsArray()
  @ArrayMaxSize(1000)
  @ArrayUnique()
  @IsUUID('all', { each: true })
  recordIds!: string[];
}
export class CallCountDto {
  @ApiProperty() recordId!: string;
  @ApiProperty() fieldKey!: string;
  @ApiProperty() count!: number;
}
export class TelephonyCallQueryDto extends PagedCallReportQueryDto {
  @ApiPropertyOptional({ enum: ['true'] })
  @IsOptional()
  @IsIn(['true'])
  mine?: 'true';
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(64)
  objectCode?: string;
  @ApiPropertyOptional() @IsOptional() @IsUUID() recordId?: string;
  @ApiPropertyOptional({ enum: [...CALL_STATUSES, 'LAST_MISSED'] })
  @IsOptional()
  @IsIn([...CALL_STATUSES, 'LAST_MISSED'])
  status?: string;
}
export class SyncCallNoteDto {
  @ApiProperty() @IsInt() @Min(1) version!: number;
  @ApiProperty() @IsString() @MinLength(1) @MaxLength(1000) note!: string;
}
export class CallProtectionDto {
  @ApiProperty({ enum: ['PENDING_CONTACT', 'FOLLOWING'] }) stage!:
    'PENDING_CONTACT' | 'FOLLOWING';
  @ApiProperty() expiresAt!: string;
  @ApiProperty() version!: number;
}
export class TelephonyCallResponseDto {
  @ApiPropertyOptional({ type: CallProtectionDto })
  protection?: CallProtectionDto;
  @ApiProperty() manual!: boolean;
  @ApiProperty() unlinked!: boolean;
  @ApiProperty() canAnnotate!: boolean;
  @ApiPropertyOptional() canManageCall?: boolean;
  @ApiProperty({ type: String, nullable: true }) note!: string | null;
  @ApiProperty() id!: string;
  @ApiProperty() requestId!: string;
  @ApiProperty() actorMemberId!: string;
  @ApiProperty() actorName!: string;
  @ApiProperty({ enum: TELEPHONY_MODES })
  mode!: (typeof TELEPHONY_MODES)[number];
  @ApiProperty({ enum: CALL_STATUSES }) status!: string;
  @ApiProperty() callerPhone!: string;
  @ApiProperty({ type: String, nullable: true }) calleePhone!: string | null;
  @ApiProperty({ type: String, nullable: true }) objectCode!: string | null;
  @ApiProperty({ type: String, nullable: true }) recordId!: string | null;
  @ApiProperty({ type: String, nullable: true }) recordTitle!: string | null;
  @ApiProperty({ type: String, nullable: true }) fieldKey!: string | null;
  @ApiProperty({ type: String, nullable: true }) recordingUrl!: string | null;
  /** The supplier's short refusal text when it rejected the dial. */
  @ApiProperty({ type: String, nullable: true }) failureReason!: string | null;
  @ApiProperty({ type: Number, nullable: true }) durationSeconds!:
    number | null;
  @ApiProperty({ type: String, nullable: true }) beganAt!: string | null;
  @ApiProperty({ type: String, nullable: true }) endedAt!: string | null;
  @ApiProperty() createdAt!: string;
}
export class TelephonyCallPageResponseDto {
  @ApiProperty({ type: [TelephonyCallResponseDto] })
  items!: TelephonyCallResponseDto[];
  @ApiProperty() page!: number;
  @ApiProperty() limit!: number;
  @ApiProperty() total!: number;
}
// 云升 话单推送, to the URL set in the 云升 back office. The credential is a
// Bearer header or the URL's `token` query. Fields not listed are ignored.
export class TelephonyHookDto {
  @ApiPropertyOptional({
    description: '拨号时传给云升的通话 UUID，可为空字符串。',
  })
  @IsOptional()
  @ValidateIf((_object, value: unknown) => value !== '')
  @IsUUID()
  notifyData?: string;
  @ApiPropertyOptional({
    description:
      '绑定编号，建议按字符串发送。缺失时须回传 notifyData 且原通话已绑定。',
    oneOf: [{ type: 'string' }, { type: 'integer', minimum: 0 }],
    nullable: true,
  })
  @IsOptional()
  @IsString()
  @Matches(/^\S+$/)
  @MaxLength(200)
  bindId?: string | null;
  @ApiProperty() @IsString() @MaxLength(20) telA!: string;
  @ApiProperty() @IsString() @MaxLength(20) telB!: string;
  @ApiPropertyOptional({ example: '2021-08-01 20:22:00' })
  @IsOptional()
  @IsString()
  @MaxLength(40)
  startTime?: string;
  @ApiPropertyOptional({ example: '2021-08-01 20:22:20' })
  @IsOptional()
  @IsString()
  @MaxLength(40)
  endTime?: string;
  /** Talk time in seconds; 0 means nobody answered. */
  @ApiProperty()
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : value,
  )
  @IsInt()
  @Min(0)
  @Max(604800)
  duration!: number;
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(2048)
  preRecordUrl?: string;
}
export class TelephonyHookResponseDto {
  @ApiProperty({ enum: [200] }) code!: number;
  @ApiProperty({ example: 'success' }) message!: string;
}
