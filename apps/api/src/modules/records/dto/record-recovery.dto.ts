import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayNotEmpty,
  ArrayUnique,
  IsArray,
  IsInt,
  IsOptional,
  IsObject,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';

export class DeletedRecordsQueryDto {
  @ApiPropertyOptional({ minimum: 1, default: 1 })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(1000000)
  page: number = 1;
  @ApiPropertyOptional({ minimum: 1, maximum: 100, default: 20 })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit: number = 20;
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(100)
  search?: string;
}

export class RestoreRecordRefDto {
  @ApiProperty({ format: 'uuid' }) @IsUUID() recordId!: string;
  @ApiProperty({ format: 'uuid' }) @IsUUID() deletionId!: string;
  @ApiProperty({ minimum: 1 })
  @IsInt()
  @Min(1)
  @Max(2147483647)
  version!: number;
}

export class RestoreRecordsDto {
  @ApiProperty({ format: 'uuid' }) @IsUUID() publicationId!: string;
  @ApiProperty({ maxLength: 200 })
  @IsString()
  @Matches(/\S/)
  @MaxLength(200)
  reason!: string;
  @ApiProperty({ type: [RestoreRecordRefDto], minItems: 1, maxItems: 100 })
  @IsArray()
  @ArrayNotEmpty()
  @IsObject({ each: true })
  @ArrayMaxSize(100)
  @ArrayUnique((ref: RestoreRecordRefDto) =>
    typeof ref?.recordId === 'string' ? ref.recordId.toLowerCase() : null,
  )
  @ValidateNested({ each: true })
  @Type(() => RestoreRecordRefDto)
  items!: RestoreRecordRefDto[];
}

export class DeletedRecordDto {
  @ApiProperty() recordId!: string;
  @ApiProperty({ type: String, nullable: true }) deletionId!: string | null;
  @ApiProperty() version!: number;
  @ApiProperty() recordNo!: string;
  @ApiProperty() title!: string;
  @ApiProperty() deletedAt!: string;
  @ApiProperty({ type: String, nullable: true }) deletedBy!: string | null;
  @ApiProperty({ type: String, nullable: true }) ownerName!: string | null;
  @ApiProperty() inPublicPool!: boolean;
  @ApiProperty() openFollowUps!: number;
  @ApiProperty() attachments!: number;
  @ApiProperty() relations!: number;
  @ApiProperty() hiddenRelations!: number;
  @ApiProperty({ type: String, nullable: true }) conflict!: string | null;
}

export class DeletedRecordsPageDto {
  @ApiProperty() publicationId!: string;
  @ApiProperty() total!: number;
  @ApiProperty({ type: [DeletedRecordDto] }) items!: DeletedRecordDto[];
}

export class RestoreResultItemDto {
  @ApiProperty() recordId!: string;
  @ApiProperty({ enum: ['RESTORED', 'SKIPPED', 'CONFLICT'] })
  status!: 'RESTORED' | 'SKIPPED' | 'CONFLICT';
  @ApiPropertyOptional() message?: string;
}

export class RestoreResultDto {
  @ApiProperty() restored!: number;
  @ApiProperty() skipped!: number;
  @ApiProperty() conflicts!: number;
  @ApiProperty({ type: [RestoreResultItemDto] }) items!: RestoreResultItemDto[];
}
