import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayUnique,
  IsArray,
  IsBoolean,
  IsInt,
  IsObject,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateIf,
  ValidateNested,
} from 'class-validator';

export class ReportingLineDto {
  @ApiProperty({ format: 'uuid' }) @IsUUID() memberId!: string;
  @ApiProperty({ format: 'uuid' }) @IsUUID() supervisorMemberId!: string;
}

export class TelephonyManagerDto {
  @ApiProperty({ format: 'uuid' }) @IsUUID() memberId!: string;
  @ApiPropertyOptional({ default: false })
  @ValidateIf((_, v: unknown) => v !== undefined)
  @IsBoolean()
  canViewRecordings?: boolean;
}

export class CreateMemberGroupDto {
  @ApiPropertyOptional({ type: String, format: 'uuid', nullable: true })
  @ValidateIf((_, v: unknown) => v != null)
  @IsUUID()
  parentId?: string | null;

  @ApiPropertyOptional({ type: [TelephonyManagerDto], maxItems: 1000 })
  @ValidateIf((_, v: unknown) => v !== undefined)
  @IsArray()
  @ArrayMaxSize(1000)
  @IsObject({ each: true })
  @ValidateNested({ each: true })
  @Type(() => TelephonyManagerDto)
  telephonyManagers?: TelephonyManagerDto[];

  @ApiProperty({ maxLength: 100 })
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsString()
  @MinLength(1)
  @MaxLength(100)
  name!: string;

  @ApiProperty({ type: String, format: 'uuid', nullable: true })
  @ValidateIf((_object, value: unknown) => value !== null)
  @IsUUID()
  leaderMemberId!: string | null;

  @ApiProperty({ type: String, isArray: true, format: 'uuid', maxItems: 1000 })
  @IsArray()
  @ArrayMaxSize(1000)
  @ArrayUnique()
  @IsUUID(undefined, { each: true })
  memberIds!: string[];

  @ApiPropertyOptional({
    type: ReportingLineDto,
    isArray: true,
    maxItems: 1000,
  })
  @ValidateIf((_object, value: unknown) => value !== undefined)
  @IsArray()
  @ArrayMaxSize(1000)
  @ValidateNested({ each: true })
  @Type(() => ReportingLineDto)
  reportingLines?: ReportingLineDto[];
}

export class UpdateMemberGroupDto extends CreateMemberGroupDto {
  @ApiProperty({ minimum: 1 })
  @IsInt()
  @Min(1)
  @Max(2147483646)
  expectedVersion!: number;
}

export class DeleteMemberGroupDto {
  @ApiProperty({ minimum: 1 })
  @IsInt()
  @Min(1)
  @Max(2147483646)
  expectedVersion!: number;
}

export class MemberGroupDto {
  @ApiProperty({ type: String, format: 'uuid', nullable: true }) parentId!:
    string | null;
  @ApiProperty({ type: [TelephonyManagerDto] })
  telephonyManagers!: TelephonyManagerDto[];
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() name!: string;
  @ApiProperty() version!: number;
  @ApiProperty({ type: String, nullable: true, format: 'uuid' })
  leaderMemberId!: string | null;
  @ApiProperty({ type: String, isArray: true, format: 'uuid' })
  memberIds!: string[];
  @ApiProperty({ type: ReportingLineDto, isArray: true })
  reportingLines!: ReportingLineDto[];
}

export class GroupMemberOptionDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() displayName!: string;
  @ApiProperty({ enum: ['ACTIVE', 'DISABLED'] })
  status!: 'ACTIVE' | 'DISABLED';
  @ApiProperty({ enum: ['TENANT_ADMIN', 'EMPLOYEE'] })
  role!: 'TENANT_ADMIN' | 'EMPLOYEE';
  @ApiProperty({ type: String, nullable: true, format: 'uuid' })
  groupId!: string | null;
}

export class MemberGroupListDto {
  @ApiProperty({ type: MemberGroupDto, isArray: true })
  items!: MemberGroupDto[];
  @ApiProperty({ type: GroupMemberOptionDto, isArray: true })
  members!: GroupMemberOptionDto[];
}

export class DeleteMemberGroupResponseDto {
  @ApiProperty() ok!: boolean;
}
