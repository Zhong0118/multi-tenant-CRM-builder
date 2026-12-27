import { ApiProperty } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayUnique,
  IsArray,
  IsInt,
  IsObject,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import { BatchUpdateRecordItemDto } from './record.dto';

export class DuplicateScanDto {
  @ApiProperty() @IsString() @MaxLength(80) fieldKey!: string;
  @ApiProperty() @IsInt() @Min(1) publicationNumber!: number;
  @ApiProperty() @IsInt() @Min(1) @Max(1000000) page!: number;
}

export class DuplicateSummaryDto {
  @ApiProperty() recordId!: string;
  @ApiProperty() recordNo!: string;
  @ApiProperty() title!: string;
  @ApiProperty({ type: String, format: 'uuid', nullable: true })
  ownerMemberId!: string | null;
  @ApiProperty() inPublicPool!: boolean;
  @ApiProperty() version!: number;
  @ApiProperty({ type: [String] }) blockers!: string[];
}

export class DuplicatePairDto {
  @ApiProperty() match!: string;
  @ApiProperty({ minimum: 0 }) differenceCount!: number;
  @ApiProperty({ type: DuplicateSummaryDto }) first!: DuplicateSummaryDto;
  @ApiProperty({ type: DuplicateSummaryDto }) other!: DuplicateSummaryDto;
}

export class DuplicatePageDto {
  @ApiProperty() publicationId!: string;
  @ApiProperty() hasMore!: boolean;
  @ApiProperty({ type: [DuplicatePairDto] }) items!: DuplicatePairDto[];
}

export class MergeRecordsDto {
  @ApiProperty({ format: 'uuid' }) @IsUUID() publicationId!: string;
  @ApiProperty() @IsString() @MaxLength(80) fieldKey!: string;
  @ApiProperty({ type: BatchUpdateRecordItemDto })
  @IsObject()
  @ValidateNested()
  @Type(() => BatchUpdateRecordItemDto)
  keep!: BatchUpdateRecordItemDto;
  @ApiProperty({ type: BatchUpdateRecordItemDto })
  @IsObject()
  @ValidateNested()
  @Type(() => BatchUpdateRecordItemDto)
  duplicate!: BatchUpdateRecordItemDto;
  @ApiProperty({ type: [String] })
  @IsArray()
  @ArrayUnique()
  @ArrayMaxSize(500)
  @IsString({ each: true })
  @MaxLength(80, { each: true })
  takeFields!: string[];
  @ApiProperty() @IsString() @Matches(/\S/) @MaxLength(200) reason!: string;
}
