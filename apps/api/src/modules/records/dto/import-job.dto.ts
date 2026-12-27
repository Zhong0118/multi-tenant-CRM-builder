import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  ArrayUnique,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
  ValidateIf,
  ValidateNested,
} from 'class-validator';
import { ImportRecordRowDto } from './record.dto';

const statuses = [
  'STAGING',
  'QUEUED',
  'RUNNING',
  'PAUSED',
  'COMPLETED',
  'FAILED',
  'CANCELLED',
] as const;
const actions = ['submit', 'pause', 'resume', 'cancel'] as const;
const results = ['CREATED', 'SKIPPED', 'FAILED', 'PENDING'] as const;

export class ImportJobDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ enum: statuses }) status!: (typeof statuses)[number];
  @ApiProperty() total!: number;
  @ApiProperty() staged!: number;
  @ApiProperty() created!: number;
  @ApiProperty() skipped!: number;
  @ApiProperty() failed!: number;
  @ApiProperty({ format: 'date-time' }) createdAt!: string;
  @ApiProperty({ format: 'date-time' }) updatedAt!: string;
  @ApiPropertyOptional() message?: string;
  @ApiProperty() retryable!: boolean;
}

export class ImportJobResultDto {
  @ApiProperty() rowNumber!: number;
  @ApiProperty({ enum: results }) status!: (typeof results)[number];
  @ApiPropertyOptional() message?: string;
}

export class CreateImportJobDto {
  @ApiProperty({ format: 'uuid' }) @IsUUID() jobId!: string;
  @ApiProperty({ format: 'uuid' }) @IsUUID() batchId!: string;
  @ApiProperty() @IsInt() @Min(1) @Max(2147483647) publicationNumber!: number;
  @ApiProperty({ maximum: 10000 }) @IsInt() @Min(1) @Max(10000) total!: number;
  @ApiProperty({ type: [String] })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(40)
  @IsString({ each: true })
  @MaxLength(256, { each: true })
  mapping!: string[];
  @ApiProperty({ type: [String] })
  @IsArray()
  @ArrayMaxSize(3)
  @ArrayUnique()
  @IsString({ each: true })
  @MaxLength(128, { each: true })
  matchFields!: string[];
}

export class ImportJobRowDto extends ImportRecordRowDto {
  @ApiPropertyOptional({ enum: ['SKIPPED', 'FAILED'] })
  @ValidateIf((_, v) => v !== undefined)
  @IsIn(['SKIPPED', 'FAILED'])
  excluded?: 'SKIPPED' | 'FAILED';
}

export class ImportJobPartDto {
  @ApiProperty() @IsInt() @Min(0) @Max(9999) part!: number;
  @ApiPropertyOptional({ type: String, format: 'uuid', nullable: true })
  @IsOptional()
  @IsUUID()
  ownerMemberId?: string | null;
  @ApiPropertyOptional()
  @ValidateIf((_, v) => v !== undefined)
  @IsBoolean()
  importToPool?: boolean;
  @ApiProperty({ type: [ImportJobRowDto], maxItems: 100 })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(100)
  @ValidateNested({ each: true })
  @Type(() => ImportJobRowDto)
  rows!: ImportJobRowDto[];
}

export class ImportJobControlDto {
  @ApiProperty({ enum: actions })
  @IsIn(actions)
  action!: (typeof actions)[number];
}
