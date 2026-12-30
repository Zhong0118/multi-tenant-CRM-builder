import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  ArrayUnique,
  IsArray,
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
  ValidateNested,
} from 'class-validator';
import {
  FileSearchHitDto,
  FileSemanticAccessDto,
  FileSemanticModelDto,
  type Library,
} from '../../files/files.dto';

const libraries = ['COMPANY', 'PERSONAL'] as const;
export class AssistantKnowledgeAccessDto extends FileSemanticAccessDto {
  @ApiPropertyOptional()
  @IsOptional()
  @Matches(/^[a-f0-9]{64}$/)
  rerankKey?: string;
  @ApiProperty({ enum: libraries }) @IsIn(libraries) library!: Library;
}

export class KnowledgeConfigDto {
  @ApiPropertyOptional() rerankKey?: string;
  @ApiPropertyOptional() rerankProvider?: string;
  @ApiPropertyOptional() rerankModel?: string;
  @ApiProperty() assistantEnabled!: boolean;
  @ApiProperty() personalEnabled!: boolean;
  @ApiProperty() enabled!: boolean;
  @ApiProperty() canManage!: boolean;
  @ApiPropertyOptional() modelKey?: string;
  @ApiPropertyOptional() provider?: string;
  @ApiPropertyOptional() model?: string;
}

class KnowledgeQueryDto extends FileSemanticModelDto {
  @ApiProperty({ enum: libraries }) @IsIn(libraries) library!: Library;
  @ApiProperty({ maxLength: 180 })
  @IsString()
  @MaxLength(180)
  @Matches(/\S/u)
  q!: string;
}

export class KnowledgePreviewQueryDto extends KnowledgeQueryDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @Matches(/^[a-f0-9]{64}$/)
  embeddingKey?: string;
}

export class KnowledgeSelectionDto {
  @ApiProperty({ format: 'uuid' }) @IsUUID() fileId!: string;
  @ApiProperty({ format: 'uuid' }) @IsUUID() versionId!: string;
  @ApiProperty({ minimum: 0 }) @IsInt() @Min(0) @Max(2147483647) start!: number;
  @ApiProperty()
  @IsString()
  @Matches(/^\d{13}\.[a-f0-9]{64}$/)
  token!: string;
}

export class KnowledgeAnswerDto extends KnowledgeQueryDto {
  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  conversationId?: string;
  @ApiProperty({ type: [KnowledgeSelectionDto], minItems: 1, maxItems: 3 })
  @IsArray()
  @IsObject({ each: true })
  @ArrayMinSize(1)
  @ArrayMaxSize(3)
  @ArrayUnique((item: KnowledgeSelectionDto) => item?.token)
  @ValidateNested({ each: true })
  @Type(() => KnowledgeSelectionDto)
  passages!: KnowledgeSelectionDto[];
}

export class KnowledgeCitationDto {
  @ApiProperty({ format: 'uuid' }) fileId!: string;
  @ApiProperty({ format: 'uuid' }) versionId!: string;
  @ApiProperty() versionNumber!: number;
  @ApiProperty() title!: string;
  @ApiProperty() filename!: string;
  @ApiProperty({ enum: libraries }) library!: Library;
  @ApiProperty({ type: FileSearchHitDto }) hit!: FileSearchHitDto;
  @ApiProperty() text!: string;
}
export class KnowledgePassageDto extends KnowledgeCitationDto {
  @ApiProperty() token!: string;
}

export class KnowledgePreviewDto {
  @ApiProperty({ type: [KnowledgePassageDto] }) items!: KnowledgePassageDto[];
  @ApiPropertyOptional() reason?: string;
}

export class KnowledgeResultDto {
  @ApiProperty({
    enum: ['supported', 'conflict', 'insufficient', 'unavailable'],
  })
  status!: 'supported' | 'conflict' | 'insufficient' | 'unavailable';
  @ApiProperty({ type: [KnowledgeCitationDto] })
  citations!: KnowledgeCitationDto[];
}

export class KnowledgeTurnDto {
  @ApiProperty({ format: 'uuid' }) conversationId!: string;
  @ApiProperty({ format: 'uuid' }) turnId!: string;
}
