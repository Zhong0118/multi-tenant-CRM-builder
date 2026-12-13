import { Type } from 'class-transformer';
import {
  ArrayUnique,
  IsArray,
  IsDateString,
  IsIn,
  IsInt,
  IsObject,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateNested,
} from 'class-validator';
import {
  ApiExtraModels,
  ApiProperty,
  ApiPropertyOptional,
  getSchemaPath,
} from '@nestjs/swagger';

import type {
  DashboardMetricRecords,
  DashboardWidgetSource,
} from '../dashboard.types';
import { PUBLISHED_FIELD_TYPES } from '../../objects/object-schema';

export class DashboardConfigurationIssueDto {
  @ApiProperty() code!: string;
  @ApiProperty() path!: string;
  @ApiProperty() message!: string;
}

export class DashboardDraftDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() code!: string;
  @ApiProperty() name!: string;
  @ApiProperty({ enum: ['ACTIVE', 'ARCHIVED'] }) status!: 'ACTIVE' | 'ARCHIVED';
  @ApiProperty({ enum: ['ALL', 'TENANT_ADMIN', 'EMPLOYEE'] })
  audience!: 'ALL' | 'TENANT_ADMIN' | 'EMPLOYEE';
  @ApiProperty() sortOrder!: number;
  @ApiProperty({ minimum: 1 }) draftVersion!: number;
  @ApiProperty({ type: 'object', additionalProperties: true })
  draftConfiguration!: object;
  @ApiPropertyOptional({ type: String, format: 'uuid', nullable: true })
  activePublicationId!: string | null;
  @ApiPropertyOptional({ type: String, format: 'uuid', nullable: true })
  sourceTemplateVersionId!: string | null;
  @ApiProperty({ format: 'date-time' }) updatedAt!: string;
}

export class DashboardListItemDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() code!: string;
  @ApiProperty() name!: string;
  @ApiProperty({ enum: ['ACTIVE', 'ARCHIVED'] }) status!: 'ACTIVE' | 'ARCHIVED';
  @ApiProperty({ enum: ['ALL', 'TENANT_ADMIN', 'EMPLOYEE'] })
  audience!: 'ALL' | 'TENANT_ADMIN' | 'EMPLOYEE';
  @ApiProperty() sortOrder!: number;
  @ApiProperty() hasPublishedVersion!: boolean;
  @ApiProperty() isDefaultAdmin!: boolean;
  @ApiProperty() isDefaultEmployee!: boolean;
}

export class DashboardDefaultsDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @Matches(/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/)
  adminDashboardCode?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @Matches(/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/)
  employeeDashboardCode?: string;
}

export class CreateDashboardDto {
  @ApiProperty()
  @IsString()
  @MinLength(1)
  @MaxLength(100)
  name!: string;

  @ApiPropertyOptional({ enum: ['ALL', 'TENANT_ADMIN', 'EMPLOYEE'] })
  @IsOptional()
  @IsIn(['ALL', 'TENANT_ADMIN', 'EMPLOYEE'])
  audience?: 'ALL' | 'TENANT_ADMIN' | 'EMPLOYEE';

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @Matches(/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/)
  copyFrom?: string;
}

export class UpdateDashboardDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(100)
  name?: string;

  @ApiPropertyOptional({ enum: ['ALL', 'TENANT_ADMIN', 'EMPLOYEE'] })
  @IsOptional()
  @IsIn(['ALL', 'TENANT_ADMIN', 'EMPLOYEE'])
  audience?: 'ALL' | 'TENANT_ADMIN' | 'EMPLOYEE';

  @ApiPropertyOptional({ enum: ['ACTIVE', 'ARCHIVED'] })
  @IsOptional()
  @IsIn(['ACTIVE', 'ARCHIVED'])
  status?: 'ACTIVE' | 'ARCHIVED';
}

export class DashboardOrderDto {
  @ApiProperty({ type: String, isArray: true })
  @IsArray()
  @ArrayUnique()
  @IsString({ each: true })
  @Matches(/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/, { each: true })
  dashboardCodes!: string[];
}

export class DashboardPublicationSummaryDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ minimum: 1 }) number!: number;
  @ApiProperty({ minimum: 1 }) sourceDraftVersion!: number;
  @ApiProperty({ format: 'date-time' }) publishedAt!: string;
}

export class DashboardConfigurationEnvelopeDto {
  @ApiProperty() timezone!: string;

  @ApiProperty({ type: DashboardListItemDto, isArray: true })
  dashboards!: DashboardListItemDto[];

  @ApiPropertyOptional({ type: DashboardListItemDto, nullable: true })
  dashboard!: DashboardListItemDto | null;

  @ApiPropertyOptional({ type: DashboardDraftDto, nullable: true })
  draft!: DashboardDraftDto | null;

  @ApiPropertyOptional({ type: DashboardPublicationSummaryDto, nullable: true })
  activePublication!: DashboardPublicationSummaryDto | null;

  @ApiProperty({ type: 'object', additionalProperties: true, isArray: true })
  candidates!: object[];

  @ApiProperty({ type: DashboardConfigurationIssueDto, isArray: true })
  issues!: DashboardConfigurationIssueDto[];
}

export class SaveDashboardConfigurationDto {
  @ApiProperty({ minimum: 0 })
  @IsInt()
  @Min(0)
  expectedVersion!: number;

  @ApiProperty({ type: 'object', additionalProperties: true })
  @IsObject()
  configuration!: object;
}

export class PublishDashboardDto {
  @ApiProperty({ minimum: 1 })
  @IsInt()
  @Min(1)
  expectedVersion!: number;
}

export class DashboardPeriodInputDto {
  @ApiProperty({ format: 'date-time' })
  @IsDateString({ strict: true })
  from!: string;

  @ApiProperty({ format: 'date-time' })
  @IsDateString({ strict: true })
  to!: string;
}

export class DashboardPeriodDto {
  @ApiProperty({ format: 'date-time' })
  from!: string;

  @ApiProperty({ format: 'date-time' })
  to!: string;

  @ApiProperty()
  timezone!: string;
}

export class PreviewDashboardDto {
  @ApiProperty({ minimum: 1 })
  @IsInt()
  @Min(1)
  expectedVersion!: number;

  @ApiProperty({ type: DashboardPeriodInputDto })
  @ValidateNested()
  @Type(() => DashboardPeriodInputDto)
  period!: DashboardPeriodInputDto;
}

export class DashboardMetricRecordsQueryDto extends DashboardPeriodInputDto {
  @ApiPropertyOptional({
    maxLength: 160,
    description:
      'Use nextCursor from the same widget, option, viewer, publication and period.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(160)
  @Matches(/^[A-Za-z0-9_-]+$/)
  cursor?: string;

  @ApiPropertyOptional({
    description:
      'Required for a published status distribution. Omit for a metric card.',
    minLength: 1,
    maxLength: 64,
  })
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(64)
  optionKey?: string;

  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  publicationId!: string;

  @ApiProperty()
  @IsString()
  @MinLength(1)
  widgetId!: string;
}

export class DashboardMetricRecordDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() title!: string;
  @ApiProperty({ type: String, nullable: true }) value!: string | null;
}

export class DashboardMetricRecordsDto implements DashboardMetricRecords {
  @ApiProperty({ type: DashboardMetricRecordDto, isArray: true })
  items!: DashboardMetricRecordDto[];
  @ApiProperty() hasMore!: boolean;
  @ApiProperty({ type: String, nullable: true })
  nextCursor!: string | null;
}

export class DashboardOverviewQueryDto {
  @ApiPropertyOptional({ enum: ['previous'] })
  @IsOptional()
  @IsIn(['previous'])
  compare?: 'previous';

  @ApiPropertyOptional({ format: 'date-time' })
  @IsOptional()
  @IsDateString({ strict: true })
  from?: string;

  @ApiPropertyOptional({ format: 'date-time' })
  @IsOptional()
  @IsDateString({ strict: true })
  to?: string;

  // Sizes the implicit window when no `from` is given. It must equal the
  // workbench "近 30 天" preset, otherwise the landing page renders a range that
  // no preset chip represents and none of them can show as active.
  @ApiPropertyOptional({ minimum: 1, maximum: 366, default: 30 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(366)
  days?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @Matches(/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/)
  dashboardCode?: string;
}

export class DashboardMetricMemberDto {
  @ApiProperty({ format: 'uuid' }) memberId!: string;
  @ApiProperty() value!: number;
}

export class DashboardMetricDataDto {
  @ApiPropertyOptional({ type: DashboardMetricMemberDto, isArray: true })
  members?: DashboardMetricMemberDto[];
  @ApiProperty({ type: Number, nullable: true }) value!: number | null;
  @ApiPropertyOptional({ type: Number, nullable: true })
  previous?: number | null;
  @ApiPropertyOptional({ enum: ['NUMBER', 'MONEY', 'PERCENT'] })
  format?: 'NUMBER' | 'MONEY' | 'PERCENT';
}

export class DashboardDistributionPointDto {
  @ApiProperty() optionKey!: string;
  @ApiProperty() label!: string;
  @ApiProperty() color!: string;
  @ApiProperty() value!: number;
}

export class DashboardDistributionDataDto {
  @ApiProperty({ enum: ['FUNNEL', 'BAR', 'DONUT'] })
  display!: 'FUNNEL' | 'BAR' | 'DONUT';
  @ApiProperty({ type: DashboardDistributionPointDto, isArray: true })
  items!: DashboardDistributionPointDto[];
}

export class DashboardTrendPointDto {
  @ApiProperty() date!: string;
  @ApiProperty() value!: number;
}

export class DashboardTrendDataDto {
  @ApiProperty({ type: DashboardTrendPointDto, isArray: true })
  items!: DashboardTrendPointDto[];
}

export class DashboardLeaderboardRowDto {
  @ApiProperty({ format: 'uuid' }) memberId!: string;
  @ApiProperty() displayName!: string;
  @ApiProperty() value!: number;
}

export class DashboardLeaderboardDataDto {
  @ApiProperty({ type: DashboardLeaderboardRowDto, isArray: true })
  items!: DashboardLeaderboardRowDto[];
}

export class DashboardPublishedFieldDto {
  @ApiPropertyOptional({ type: Object, additionalProperties: true })
  config?: Record<string, unknown>;
  @ApiPropertyOptional({ type: Object, additionalProperties: true })
  validation?: Record<string, unknown>;
  @ApiProperty() fieldKey!: string;
  @ApiProperty() label!: string;
  @ApiProperty({ enum: PUBLISHED_FIELD_TYPES })
  type!: string;
}

export class DashboardRecordListRowDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() recordNo!: string;
  @ApiProperty() title!: string;
  @ApiProperty({ type: String, format: 'uuid', nullable: true })
  ownerMemberId!: string | null;
  @ApiProperty({ type: String, nullable: true }) ownerName!: string | null;
  @ApiProperty({ format: 'date-time' }) updatedAt!: string;
  @ApiProperty({ type: 'object', additionalProperties: true })
  values!: Record<string, unknown>;
}

export class DashboardRecordListDataDto {
  @ApiProperty({ type: DashboardPublishedFieldDto, isArray: true })
  fields!: DashboardPublishedFieldDto[];
  @ApiProperty({ type: DashboardRecordListRowDto, isArray: true })
  items!: DashboardRecordListRowDto[];
}

export class DashboardWidgetSourceDto implements DashboardWidgetSource {
  @ApiProperty() objectName!: string;
  @ApiPropertyOptional({ enum: ['COUNT', 'SUM', 'AVG'] })
  aggregation?: 'COUNT' | 'SUM' | 'AVG';
  @ApiPropertyOptional() valueLabel?: string;
  @ApiPropertyOptional() money?: boolean;
  @ApiProperty({ type: String, isArray: true }) periodFields!: string[];
  @ApiProperty() filterCount!: number;
}

class DashboardReadyWidgetDto {
  @ApiPropertyOptional({ type: DashboardWidgetSourceDto })
  source?: DashboardWidgetSourceDto;
  @ApiProperty() id!: string;
  @ApiProperty() title!: string;
  @ApiPropertyOptional() description?: string;
  @ApiProperty() objectCode!: string;
  @ApiProperty({ enum: ['QUARTER', 'HALF', 'FULL'] }) width!: string;
  @ApiProperty() sortOrder!: number;
  @ApiProperty({ enum: ['READY'] }) state!: 'READY';
}

export class DashboardMetricWidgetDto extends DashboardReadyWidgetDto {
  @ApiProperty({ enum: ['METRIC'] }) type!: 'METRIC';
  @ApiProperty({ type: DashboardMetricDataDto }) data!: DashboardMetricDataDto;
}

export class DashboardDistributionWidgetDto extends DashboardReadyWidgetDto {
  @ApiProperty({ enum: ['STATUS_DISTRIBUTION'] })
  type!: 'STATUS_DISTRIBUTION';
  @ApiProperty({ type: DashboardDistributionDataDto })
  data!: DashboardDistributionDataDto;
}

export class DashboardTrendWidgetDto extends DashboardReadyWidgetDto {
  @ApiProperty({ enum: ['TREND'] }) type!: 'TREND';
  @ApiProperty({ type: DashboardTrendDataDto }) data!: DashboardTrendDataDto;
}

export class DashboardLeaderboardWidgetDto extends DashboardReadyWidgetDto {
  @ApiProperty({ enum: ['LEADERBOARD'] }) type!: 'LEADERBOARD';
  @ApiProperty({ type: DashboardLeaderboardDataDto })
  data!: DashboardLeaderboardDataDto;
}

export class DashboardRecordListWidgetDto extends DashboardReadyWidgetDto {
  @ApiProperty({ enum: ['RECORD_LIST'] }) type!: 'RECORD_LIST';
  @ApiProperty({ type: DashboardRecordListDataDto })
  data!: DashboardRecordListDataDto;
}

export class DashboardUnavailableWidgetDto {
  @ApiProperty() id!: string;
  @ApiProperty({
    enum: [
      'METRIC',
      'STATUS_DISTRIBUTION',
      'TREND',
      'LEADERBOARD',
      'RECORD_LIST',
    ],
  })
  type!: string;
  @ApiProperty() title!: string;
  @ApiPropertyOptional() description?: string;
  @ApiProperty() objectCode!: string;
  @ApiProperty({ enum: ['QUARTER', 'HALF', 'FULL'] }) width!: string;
  @ApiProperty() sortOrder!: number;
  @ApiProperty({ enum: ['UNAVAILABLE'] }) state!: 'UNAVAILABLE';
  @ApiPropertyOptional({
    enum: [
      'AUDIENCE_EXCLUDED',
      'OBJECT_UNAVAILABLE',
      'OBJECT_ARCHIVED',
      'OBJECT_ACCESS_DENIED',
      'FIELD_HIDDEN',
      'QUERY_FAILED',
    ],
  })
  reason?: string;
}

const dashboardWidgetSchemas = [
  DashboardMetricWidgetDto,
  DashboardDistributionWidgetDto,
  DashboardTrendWidgetDto,
  DashboardLeaderboardWidgetDto,
  DashboardRecordListWidgetDto,
  DashboardUnavailableWidgetDto,
];

const dashboardWidgetDataSchemas = [
  DashboardMetricDataDto,
  DashboardDistributionPointDto,
  DashboardDistributionDataDto,
  DashboardTrendPointDto,
  DashboardTrendDataDto,
  DashboardLeaderboardRowDto,
  DashboardLeaderboardDataDto,
  DashboardPublishedFieldDto,
  DashboardRecordListRowDto,
  DashboardRecordListDataDto,
];

@ApiExtraModels(...dashboardWidgetSchemas, ...dashboardWidgetDataSchemas)
export class DashboardRuntimeDto {
  @ApiProperty() title!: string;
  @ApiProperty({ type: DashboardPeriodDto }) period!: DashboardPeriodDto;
  @ApiProperty({
    isArray: true,
    oneOf: dashboardWidgetSchemas.map((schema) => ({
      $ref: getSchemaPath(schema),
    })),
  })
  widgets!: object[];
}

export class DashboardOverviewDto extends DashboardRuntimeDto {
  @ApiProperty({ enum: ['READY', 'UNCONFIGURED'] })
  state!: 'READY' | 'UNCONFIGURED';

  @ApiProperty({ enum: ['TENANT_ADMIN', 'EMPLOYEE'] })
  role!: 'TENANT_ADMIN' | 'EMPLOYEE';

  @ApiPropertyOptional()
  dashboardCode?: string;

  @ApiProperty({ type: DashboardListItemDto, isArray: true })
  dashboards!: DashboardListItemDto[];

  @ApiPropertyOptional({ type: DashboardPublicationSummaryDto })
  publication?: DashboardPublicationSummaryDto;
}
