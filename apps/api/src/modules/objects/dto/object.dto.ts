import { FIELD_KEY_PATTERN, FIELD_KEY_REFERENCE_PATTERN } from '../object-code';
import { Type } from 'class-transformer';
import {
  ApiProperty,
  ApiPropertyOptional,
  OmitType,
  type ApiPropertyOptions,
} from '@nestjs/swagger';
import {
  Allow,
  ArrayMaxSize,
  ArrayMinSize,
  ArrayUnique,
  Equals,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsNumber,
  IsObject,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateIf,
  ValidateNested,
} from 'class-validator';

import { PUBLISHED_FIELD_TYPES, type JsonValue } from '../object-schema';

export class ExpectedVersionDto {
  @ApiProperty({ minimum: 1 })
  @IsInt()
  @Min(1)
  expectedVersion!: number;
}

export class RestoreObjectDto extends ExpectedVersionDto {
  @ApiPropertyOptional({ type: Boolean })
  @IsOptional()
  @IsBoolean()
  acknowledgeLegacyTimers?: boolean;
}

export class ObjectLifecycleBlockerDto {
  @ApiProperty({ enum: ['WORKFLOW', 'POOL_PROTECTION', 'AUTOMATION'] }) kind!:
    'WORKFLOW' | 'POOL_PROTECTION' | 'AUTOMATION';
  @ApiProperty() objectCode!: string;
  @ApiProperty() objectName!: string;
  @ApiProperty() description!: string;
}

export class ObjectLifecycleResponseDto {
  @ApiProperty({ enum: ['DRAFT', 'ACTIVE', 'ARCHIVED'] }) status!:
    'DRAFT' | 'ACTIVE' | 'ARCHIVED';
  @ApiProperty() version!: number;
  @ApiProperty() recordCount!: number;
  @ApiProperty({ type: Number, nullable: true }) activePublicationVersion!:
    number | null;
  @ApiProperty({ type: String, nullable: true, format: 'date-time' })
  archivedAt!: string | null;
  @ApiProperty() hasUnpublishedChanges!: boolean;
  @ApiProperty({ type: ObjectLifecycleBlockerDto, isArray: true })
  blockers!: ObjectLifecycleBlockerDto[];
  @ApiProperty() requiresLegacyTimerAcknowledgement!: boolean;
  @ApiProperty() expiredRecordCount!: number;
}

export class DeleteObjectDraftResponseDto {
  @ApiProperty({ enum: [true] }) deleted!: true;
}

/**
 * A published field default is any JSON value, so it cannot be described by a
 * single scalar type. Declaring the union keeps generated clients usable
 * instead of collapsing the property to an empty object type.
 */
const JSON_VALUE_SCHEMA: ApiPropertyOptions = {
  oneOf: [
    { type: 'string' },
    { type: 'number' },
    { type: 'boolean' },
    { type: 'array', items: {} },
    { type: 'object', additionalProperties: true },
  ],
  nullable: true,
};

export class CreateObjectDefinitionDto {
  @ApiProperty({ example: '销售线索' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  name!: string;

  @ApiProperty({ example: 'leads' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(64)
  code!: string;

  @ApiPropertyOptional({ type: String, nullable: true, maxLength: 64 })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  icon?: string | null;

  @ApiPropertyOptional({
    type: () => InitialFieldDefinitionDto,
    isArray: true,
    minItems: 1,
    maxItems: 40,
  })
  @ValidateIf((_object, value) => value !== undefined)
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(40)
  @ValidateNested({ each: true })
  @Type(() => InitialFieldDefinitionDto)
  initialFields?: InitialFieldDefinitionDto[];

  @ApiPropertyOptional({
    description: 'Required when initialFields is provided.',
  })
  @ValidateIf(
    (object: CreateObjectDefinitionDto) =>
      object.initialFields !== undefined || object.titleFieldKey !== undefined,
  )
  @Matches(FIELD_KEY_PATTERN)
  @MaxLength(64)
  titleFieldKey?: string;
}

export class UpdateObjectDefinitionDto extends ExpectedVersionDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  name?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(64)
  code?: string;

  @ApiPropertyOptional({ type: String, nullable: true })
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  description?: string | null;

  @ApiPropertyOptional({ type: String, nullable: true })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  icon?: string | null;

  @ApiPropertyOptional()
  @IsOptional()
  @Matches(FIELD_KEY_REFERENCE_PATTERN)
  @MaxLength(64)
  titleFieldKey?: string;
}

export class SelectOptionDto {
  @ApiProperty()
  @Matches(/^[a-z0-9][a-z0-9_-]*$/)
  @MaxLength(64)
  key!: string;

  @ApiProperty()
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  label!: string;

  @ApiPropertyOptional({ enum: ['ACTIVE', 'INACTIVE'], default: 'ACTIVE' })
  @IsOptional()
  @IsIn(['ACTIVE', 'INACTIVE'])
  status?: 'ACTIVE' | 'INACTIVE';

  @ApiPropertyOptional({
    enum: [
      'GRAY',
      'BLUE',
      'CYAN',
      'GREEN',
      'YELLOW',
      'ORANGE',
      'RED',
      'PURPLE',
      'PINK',
      'INDIGO',
      'TEAL',
      'BROWN',
    ],
    default: 'GRAY',
  })
  @IsOptional()
  @IsIn([
    'GRAY',
    'BLUE',
    'CYAN',
    'GREEN',
    'YELLOW',
    'ORANGE',
    'RED',
    'PURPLE',
    'PINK',
    'INDIGO',
    'TEAL',
    'BROWN',
  ])
  color?:
    | 'GRAY'
    | 'BLUE'
    | 'CYAN'
    | 'GREEN'
    | 'YELLOW'
    | 'ORANGE'
    | 'RED'
    | 'PURPLE'
    | 'PINK'
    | 'INDIGO'
    | 'TEAL'
    | 'BROWN';
}

export class FieldConfigDto {
  @ApiPropertyOptional({
    enum: ['image', 'file'],
    description:
      '附件展示方式，默认 file。图片仅允许 PNG、JPEG、WebP，文件沿用记录附件格式。',
  })
  @ValidateIf((_, value) => value !== undefined)
  @IsIn(['image', 'file'])
  display?: 'image' | 'file';

  @ApiPropertyOptional({
    minimum: 1,
    maximum: 10,
    description: '每条记录在该附件列最多可上传的文件数，默认 10。',
  })
  @ValidateIf((_, value) => value !== undefined)
  @IsInt()
  @Min(1)
  @Max(10)
  maxFiles?: number;

  @ApiPropertyOptional({
    type: Boolean,
    description:
      '仅 TEXT 支持：保留原文，按日期排序和筛选；两位年份表示 2000–2099。',
  })
  @IsOptional()
  @IsBoolean()
  dateInterpretation?: boolean;

  @ApiPropertyOptional({ type: SelectOptionDto, isArray: true })
  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => SelectOptionDto)
  options?: SelectOptionDto[];

  @ApiPropertyOptional({ type: String, maxLength: 1000 })
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  help?: string;

  @ApiPropertyOptional({ type: String, maxLength: 1000 })
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  placeholder?: string;
}

export class FieldValidationDto {
  @ApiPropertyOptional({ minimum: 0 })
  @IsOptional()
  @IsInt()
  @Min(0)
  minLength?: number;

  @ApiPropertyOptional({ minimum: 1, maximum: 10000 })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(10_000)
  maxLength?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @IsNumber()
  min?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @IsNumber()
  max?: number;

  @ApiPropertyOptional({ minimum: 0, maximum: 12 })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(12)
  scale?: number;

  @ApiPropertyOptional({ type: String, maxLength: 16 })
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(16)
  country?: string;
}

export class CreateFieldDefinitionDto extends ExpectedVersionDto {
  @ApiProperty({ example: 'customer_name' })
  @Matches(FIELD_KEY_PATTERN)
  @MaxLength(64)
  fieldKey!: string;

  @ApiProperty()
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  label!: string;

  @ApiProperty({ enum: PUBLISHED_FIELD_TYPES })
  @IsIn(PUBLISHED_FIELD_TYPES)
  type!: (typeof PUBLISHED_FIELD_TYPES)[number];

  @ApiProperty()
  @IsBoolean()
  required!: boolean;

  @ApiPropertyOptional(JSON_VALUE_SCHEMA)
  @Allow()
  defaultValue: JsonValue = null;

  @ApiPropertyOptional({ type: FieldValidationDto })
  @ValidateNested()
  @Type(() => FieldValidationDto)
  validation: FieldValidationDto = new FieldValidationDto();

  @ApiPropertyOptional({ type: FieldConfigDto })
  @ValidateNested()
  @Type(() => FieldConfigDto)
  config: FieldConfigDto = new FieldConfigDto();

  @ApiPropertyOptional({ type: Boolean, default: false })
  @IsBoolean()
  isSystem = false;
}

const INITIAL_FIELD_TYPES = PUBLISHED_FIELD_TYPES.filter(
  (type) => type !== 'MEMBER' && type !== 'ATTACHMENT',
);

export class InitialFieldDefinitionDto extends OmitType(
  CreateFieldDefinitionDto,
  ['expectedVersion', 'isSystem', 'type'] as const,
) {
  @ApiProperty({ enum: INITIAL_FIELD_TYPES })
  @IsIn(INITIAL_FIELD_TYPES)
  type!: (typeof INITIAL_FIELD_TYPES)[number];
}

export class UpdateFieldDefinitionDto extends ExpectedVersionDto {
  @ApiPropertyOptional()
  @IsOptional()
  @Matches(FIELD_KEY_REFERENCE_PATTERN)
  @MaxLength(64)
  fieldKey?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  label?: string;

  @ApiPropertyOptional({ enum: PUBLISHED_FIELD_TYPES })
  @IsOptional()
  @IsIn(PUBLISHED_FIELD_TYPES)
  type?: (typeof PUBLISHED_FIELD_TYPES)[number];

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  required?: boolean;

  @ApiPropertyOptional(JSON_VALUE_SCHEMA)
  @IsOptional()
  @Allow()
  defaultValue?: JsonValue;

  @ApiPropertyOptional({ type: FieldValidationDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => FieldValidationDto)
  validation?: FieldValidationDto;

  @ApiPropertyOptional({ type: FieldConfigDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => FieldConfigDto)
  config?: FieldConfigDto;

  @ApiPropertyOptional({ enum: ['ACTIVE', 'INACTIVE'] })
  @IsOptional()
  @IsIn(['ACTIVE', 'INACTIVE'])
  status?: 'ACTIVE' | 'INACTIVE';
}

export class ObjectOrderItemDto extends ExpectedVersionDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  objectId!: string;
}

export class ObjectOrderDto {
  @ApiProperty({ type: ObjectOrderItemDto, isArray: true })
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => ObjectOrderItemDto)
  items!: ObjectOrderItemDto[];
}

export class FieldOrderDto extends ExpectedVersionDto {
  @ApiProperty({ type: String, isArray: true, format: 'uuid' })
  @IsArray()
  @ArrayUnique()
  @IsUUID(undefined, { each: true })
  fieldIds!: string[];
}

export class DefaultViewSortDto {
  @ApiProperty({
    type: String,
    description: '系统排序字段或已启用的可排序业务字段键。',
  })
  @IsString()
  @IsNotEmpty()
  @MaxLength(64)
  field!: string;

  @ApiProperty({ enum: ['asc', 'desc'] })
  @IsIn(['asc', 'desc'])
  direction!: 'asc' | 'desc';
}

export class DefaultViewDto extends ExpectedVersionDto {
  @ApiProperty()
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  name!: string;

  @ApiProperty({ type: String, isArray: true })
  @IsArray()
  @ArrayUnique()
  @Matches(FIELD_KEY_REFERENCE_PATTERN, { each: true })
  @MaxLength(64, { each: true })
  columnFieldKeys!: string[];

  @ApiPropertyOptional({
    type: String,
    isArray: true,
    description:
      'Extra searchable field keys. Omit to leave the current draft value unchanged; send an empty array for title-only search.',
  })
  @IsOptional()
  @IsArray()
  @ArrayUnique()
  @Matches(FIELD_KEY_REFERENCE_PATTERN, { each: true })
  @MaxLength(64, { each: true })
  searchFieldKeys?: string[];

  @ApiProperty()
  @ValidateNested()
  @Type(() => DefaultViewSortDto)
  sort!: DefaultViewSortDto;
}

export class EmployeePermissionsDto extends ExpectedVersionDto {
  @ApiPropertyOptional({ type: Boolean })
  @ValidateIf((_, value) => value !== undefined)
  @IsBoolean()
  canImport?: boolean;
  @ApiPropertyOptional({ type: Boolean })
  @ValidateIf((_, value) => value !== undefined)
  @IsBoolean()
  canExport?: boolean;
  @ApiProperty() @IsBoolean() canCreate!: boolean;
  @ApiProperty() @IsBoolean() canRead!: boolean;
  @ApiProperty() @IsBoolean() canUpdate!: boolean;
  @ApiProperty({ enum: [false] }) @Equals(false) canDelete!: false;

  @ApiProperty({ enum: ['ALL', 'OWN', 'NONE'] })
  @IsIn(['ALL', 'OWN', 'NONE'])
  readScope!: 'ALL' | 'OWN' | 'NONE';

  @ApiProperty({ enum: ['ALL', 'OWN', 'NONE'] })
  @IsIn(['ALL', 'OWN', 'NONE'])
  updateScope!: 'ALL' | 'OWN' | 'NONE';

  @ApiProperty({
    type: 'object',
    additionalProperties: {
      enum: ['EDIT', 'CREATE_ONLY', 'READ_ONLY', 'HIDDEN'],
    },
  })
  @IsObject()
  fields!: Record<string, 'EDIT' | 'CREATE_ONLY' | 'READ_ONLY' | 'HIDDEN'>;
}

export class RuntimeObjectNavigationResponseDto {
  @ApiProperty() code!: string;
  @ApiProperty() name!: string;
  @ApiPropertyOptional({ type: String, nullable: true }) icon!: string | null;
  @ApiProperty() sortOrder!: number;
  @ApiProperty() canCreate!: boolean;
  @ApiProperty() canRead!: boolean;
  @ApiProperty() canUpdate!: boolean;
}

export class PublishedFieldResponseDto {
  @ApiPropertyOptional({ type: Boolean }) importManualOnly?: boolean;
  @ApiProperty() id!: string;
  @ApiProperty() fieldKey!: string;
  @ApiProperty() label!: string;
  @ApiProperty({ enum: PUBLISHED_FIELD_TYPES }) type!: string;
  @ApiProperty() required!: boolean;
  @ApiProperty(JSON_VALUE_SCHEMA) defaultValue!: unknown;
  @ApiProperty({ type: 'object', additionalProperties: true })
  validation!: object;
  @ApiProperty({ type: 'object', additionalProperties: true }) config!: object;
  @ApiProperty() sortOrder!: number;
  @ApiProperty() isSystem!: boolean;
  @ApiProperty({ enum: ['EDIT', 'CREATE_ONLY', 'READ_ONLY'] }) access!:
    'EDIT' | 'CREATE_ONLY' | 'READ_ONLY';
}

export class RecordOwnerMemberResponseDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() displayName!: string;
  @ApiProperty({ enum: ['ACTIVE', 'DISABLED'] }) status!: 'ACTIVE' | 'DISABLED';
}

export class RuntimeRecordActionsDto {
  @ApiProperty() canCreate!: boolean;
  @ApiProperty() canRead!: boolean;
  @ApiProperty() canUpdate!: boolean;
  @ApiProperty() canDelete!: boolean;
  @ApiProperty() canImport!: boolean;
  @ApiProperty() canExport!: boolean;
}

export class PublishedObjectSchemaResponseDto {
  @ApiPropertyOptional({
    type: 'object',
    additionalProperties: {
      type: 'string',
      enum: ['EDIT', 'CREATE_ONLY', 'READ_ONLY', 'HIDDEN'],
    },
  })
  groupFieldAccess?: Record<
    string,
    'EDIT' | 'CREATE_ONLY' | 'READ_ONLY' | 'HIDDEN'
  >;
  @ApiPropertyOptional({ type: String, isArray: true })
  queryFieldKeys?: string[];
  @ApiPropertyOptional({ type: Boolean }) workflowEnabled?: boolean;
  @ApiProperty({ type: 'object', additionalProperties: true })
  publication!: object;
  @ApiProperty({ type: 'object', additionalProperties: true }) object!: object;
  @ApiProperty({ type: PublishedFieldResponseDto, isArray: true })
  fields!: PublishedFieldResponseDto[];
  @ApiProperty({ type: 'object', additionalProperties: true })
  defaultView!: object;
  @ApiProperty({ type: RuntimeRecordActionsDto })
  actions!: RuntimeRecordActionsDto;
  @ApiProperty({ type: 'object', additionalProperties: true }) scopes!: object;
  @ApiPropertyOptional({ type: RecordOwnerMemberResponseDto, isArray: true })
  ownerMembers?: RecordOwnerMemberResponseDto[];
}

export class ObjectDraftObjectResponseDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() code!: string;
  @ApiProperty() name!: string;
  @ApiProperty({ type: String, nullable: true })
  description!: string | null;
  @ApiProperty() titleFieldKey!: string;
  @ApiProperty({ type: String, nullable: true }) icon!: string | null;
  @ApiProperty() sortOrder!: number;
  @ApiProperty() version!: number;
  @ApiProperty({ enum: ['DRAFT', 'ACTIVE', 'ARCHIVED'] })
  status!: 'DRAFT' | 'ACTIVE' | 'ARCHIVED';
  @ApiProperty({ type: Number, nullable: true })
  publicationNumber!: number | null;
  @ApiProperty({ type: String, format: 'date-time', nullable: true })
  publishedAt!: string | null;
  @ApiPropertyOptional({ type: String, nullable: true, format: 'date-time' })
  archivedAt?: string | null;
  @ApiProperty() hasUnpublishedChanges!: boolean;
  @ApiProperty({ type: String, format: 'date-time', nullable: true })
  updatedAt!: string | null;
}

export class ObjectDraftFieldResponseDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() fieldKey!: string;
  @ApiProperty() label!: string;
  @ApiProperty({ enum: PUBLISHED_FIELD_TYPES }) type!: string;
  @ApiProperty() required!: boolean;
  @ApiProperty(JSON_VALUE_SCHEMA) defaultValue!: unknown;
  @ApiProperty({ type: 'object', additionalProperties: true })
  validation!: object;
  @ApiProperty({ type: 'object', additionalProperties: true }) config!: object;
  @ApiProperty() sortOrder!: number;
  @ApiProperty() isSystem!: boolean;
  @ApiProperty({ enum: ['ACTIVE', 'INACTIVE'] })
  status!: 'ACTIVE' | 'INACTIVE';
  @ApiProperty({ type: String, enum: PUBLISHED_FIELD_TYPES, nullable: true })
  publishedType!: string | null;
  @ApiProperty({ enum: ['EDIT', 'CREATE_ONLY', 'READ_ONLY', 'HIDDEN'] })
  employeeAccess!: 'EDIT' | 'CREATE_ONLY' | 'READ_ONLY' | 'HIDDEN';
}

export class ObjectDraftDefaultViewResponseDto {
  @ApiProperty() name!: string;
  @ApiProperty({ type: String, isArray: true }) columnFieldKeys!: string[];
  @ApiPropertyOptional({ type: String, isArray: true })
  searchFieldKeys?: string[];
  @ApiProperty({ type: DefaultViewSortDto }) sort!: DefaultViewSortDto;
}

export class ObjectDraftEmployeeAccessResponseDto {
  @ApiPropertyOptional({ type: Boolean }) canImport?: boolean;
  @ApiPropertyOptional({ type: Boolean }) canExport?: boolean;
  @ApiProperty() canCreate!: boolean;
  @ApiProperty() canRead!: boolean;
  @ApiProperty() canUpdate!: boolean;
  @ApiProperty({ enum: [false] }) canDelete!: false;
  @ApiProperty({ enum: ['ALL', 'OWN', 'NONE'] })
  readScope!: 'ALL' | 'OWN' | 'NONE';
  @ApiProperty({ enum: ['ALL', 'OWN', 'NONE'] })
  updateScope!: 'ALL' | 'OWN' | 'NONE';
}

export class PublishedEmployeeFieldAccessResponseDto {
  @ApiProperty() fieldKey!: string;
  @ApiProperty() label!: string;
  @ApiProperty({ enum: ['EDIT', 'CREATE_ONLY', 'READ_ONLY', 'HIDDEN'] })
  access!: 'EDIT' | 'CREATE_ONLY' | 'READ_ONLY' | 'HIDDEN';
}

export class PublishedEmployeeAccessResponseDto extends ObjectDraftEmployeeAccessResponseDto {
  @ApiProperty({ type: PublishedEmployeeFieldAccessResponseDto, isArray: true })
  fields!: PublishedEmployeeFieldAccessResponseDto[];
}

export class ObjectDraftResponseDto {
  @ApiProperty({ type: ObjectDraftObjectResponseDto })
  object!: ObjectDraftObjectResponseDto;
  @ApiProperty({ type: ObjectDraftFieldResponseDto, isArray: true })
  fields!: ObjectDraftFieldResponseDto[];
  @ApiProperty({
    type: ObjectDraftDefaultViewResponseDto,
    nullable: true,
  })
  defaultView!: ObjectDraftDefaultViewResponseDto | null;
  @ApiProperty({
    type: ObjectDraftEmployeeAccessResponseDto,
    nullable: true,
  })
  employeeAccess!: ObjectDraftEmployeeAccessResponseDto | null;
  @ApiProperty({ type: PublishedEmployeeAccessResponseDto, nullable: true })
  publishedEmployeeAccess!: PublishedEmployeeAccessResponseDto | null;
  @ApiProperty() activeRecordCount!: number;
}

export class PublicationIssueResponseDto {
  @ApiProperty() code!: string;
  @ApiProperty() message!: string;
  @ApiPropertyOptional({ type: String }) fieldKey?: string;
  /**
   * §34: present on Action-originated issues so the designer can locate the
   * offending Transition / Action. Absent on object- and workflow-level issues.
   */
  @ApiPropertyOptional({ type: String }) transitionKey?: string;
  @ApiPropertyOptional({ type: String }) actionKey?: string;
}

export class PublicationChangeResponseDto {
  @ApiProperty({ enum: ['ADDED', 'UPDATED', 'INACTIVATED'] })
  kind!: 'ADDED' | 'UPDATED' | 'INACTIVATED';
  @ApiProperty() fieldKey!: string;
}

export class PublicationAnalysisResponseDto {
  @ApiProperty({ type: PublicationIssueResponseDto, isArray: true })
  blocking!: PublicationIssueResponseDto[];
  @ApiProperty({ type: PublicationIssueResponseDto, isArray: true })
  warnings!: PublicationIssueResponseDto[];
  @ApiProperty({ type: PublicationChangeResponseDto, isArray: true })
  changes!: PublicationChangeResponseDto[];
}

export class ObjectPublicationResponseDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() number!: number;
  @ApiProperty() sourceDraftVersion!: number;
  @ApiProperty({ format: 'date-time' }) publishedAt!: string;
  @ApiProperty({ type: PublicationChangeResponseDto, isArray: true })
  changes!: PublicationChangeResponseDto[];
}
