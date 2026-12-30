import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  Equals,
  IsBoolean,
  IsIn,
  IsInt,
  IsISO8601,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Matches,
  Min,
  MinLength,
} from 'class-validator';

export const scopes = ['COMPANY', 'OBJECT', 'PERSONAL', 'RECORD'] as const;
export type Scope = (typeof scopes)[number];
const libraries = ['COMPANY', 'PERSONAL'] as const;
export type Library = (typeof libraries)[number];
const statuses = ['DRAFT', 'PUBLISHED', 'WITHDRAWN'] as const;
const parseStatuses = [
  'PENDING',
  'UNSUPPORTED',
  'PROCESSING',
  'READY',
  'FAILED',
] as const;
export class FileTextQueryDto {
  @ApiPropertyOptional({ enum: libraries })
  @IsOptional()
  @IsIn(libraries)
  library?: Library;
}
export class FileQueryDto extends FileTextQueryDto {
  @ApiPropertyOptional({
    enum: ['true'],
    description: '只返回可复制到记录的当前资料版本',
  })
  @IsOptional()
  @Equals('true')
  copyToRecord?: 'true';
  @ApiPropertyOptional({
    enum: ['true'],
    description: '仅列出 JPEG、PNG、WebP 图片文件',
  })
  @IsOptional()
  @Equals('true')
  imagesOnly?: 'true';
  @ApiPropertyOptional({ maxLength: 40 })
  @IsOptional()
  @IsString()
  @MaxLength(40)
  category?: string;
  @ApiPropertyOptional({ enum: ['ALL', ...scopes], default: 'ALL' })
  @IsOptional()
  @IsIn(['ALL', ...scopes])
  scope: Scope | 'ALL' = 'ALL';
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(100)
  objectCode?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(180) q?: string;
  @ApiPropertyOptional({
    type: Number,
    default: 1,
    minimum: 1,
    maximum: 2147483647,
  })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(2147483647)
  page = 1;
  @ApiPropertyOptional({ type: Number, default: 20, minimum: 1, maximum: 100 })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit = 20;
}
export class DownloadQueryDto extends FileTextQueryDto {
  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  versionId?: string;
}
export class UploadFileDto {
  @ApiProperty({ enum: ['COMPANY', 'OBJECT', 'PERSONAL'] })
  @IsIn(['COMPANY', 'OBJECT', 'PERSONAL'])
  scope!: Exclude<Scope, 'RECORD'>;
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(180)
  title?: string;
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(100)
  objectCode?: string;
  @ApiPropertyOptional({ enum: ['DRAFT', 'PUBLISHED'] })
  @IsOptional()
  @IsIn(['DRAFT', 'PUBLISHED'])
  status?: 'DRAFT' | 'PUBLISHED';
}
export class CopyToRecordDto {
  @ApiProperty()
  @IsString()
  @Matches(/\S/u)
  @MaxLength(100)
  objectCode!: string;
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  recordId!: string;
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  fieldId!: string;
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  versionId!: string;
  @ApiProperty({
    type: Boolean,
    description: '须确认生成按目标字段权限共享的独立副本',
  })
  @Equals(true)
  confirmShare!: boolean;
}
export class PublishDto {
  @ApiPropertyOptional({ type: String, format: 'date-time' })
  @IsOptional()
  @IsISO8601({ strict: true })
  effectiveFrom?: string;
  @ApiPropertyOptional({ type: String, format: 'date-time' })
  @IsOptional()
  @IsISO8601({ strict: true })
  effectiveUntil?: string;
}
export class SetKnowledgeDto {
  @ApiProperty({ maxLength: 40 })
  @IsString()
  @MaxLength(40)
  @Matches(/^[^\p{Cc}]*$/u)
  category!: string;
}
export class FileKnowledgeDto {
  @ApiProperty({ enum: libraries }) library!: Library;
  @ApiProperty({ type: String, nullable: true }) category!: string | null;
  @ApiPropertyOptional({ description: '已收录版本是否支持分词检索和原文定位' })
  indexed?: boolean;
  @ApiProperty() canManage!: boolean;
}
export class FileVersionDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() filename!: string;
  @ApiProperty() byteSize!: number;
  @ApiProperty() versionNumber!: number;
  @ApiProperty({ enum: statuses }) status!: (typeof statuses)[number];
  @ApiProperty({ enum: parseStatuses })
  parseStatus!: (typeof parseStatuses)[number];
  @ApiPropertyOptional({
    description: '当前用户是否已提交待处理或运行中的解析任务',
  })
  parseQueued?: boolean;
  @ApiPropertyOptional({ type: String, nullable: true }) parserRevision?:
    string | null;
  @ApiProperty({ type: String, nullable: true }) parseError!: string | null;
  @ApiPropertyOptional({ type: FileKnowledgeDto, nullable: true })
  knowledge?: FileKnowledgeDto | null;
  @ApiProperty({ type: String, format: 'date-time', nullable: true })
  effectiveFrom!: string | null;
  @ApiProperty({ type: String, format: 'date-time', nullable: true })
  effectiveUntil!: string | null;
}
export class FileLocationDto {
  @ApiPropertyOptional() sheet?: string;
  @ApiPropertyOptional({ minimum: 1 }) row?: number;
  @ApiPropertyOptional({ minimum: 1 }) headerRow?: number;
  @ApiPropertyOptional({ minimum: 1 }) slide?: number;
  @ApiPropertyOptional({ minimum: 1 }) table?: number;
}
export class FileSearchHitDto {
  @ApiPropertyOptional({ type: FileLocationDto, nullable: true })
  location?: FileLocationDto | null;
  @ApiProperty({ description: '原文起始位置，按 Unicode 码点从 0 计数' })
  start!: number;
  @ApiProperty({ description: '原文结束位置，不含该码点' }) end!: number;
  @ApiProperty({ minimum: 1 }) page!: number;
  @ApiProperty({ minimum: 1 }) paragraph!: number;
  @ApiProperty({ type: String, nullable: true }) heading!: string | null;
  @ApiProperty({ type: [String] }) terms!: string[];
}
export class FileItemDto extends FileVersionDto {
  @ApiPropertyOptional({ enum: ['keyword', 'semantic', 'both'] })
  matchSource?: 'keyword' | 'semantic' | 'both';
  @ApiPropertyOptional({ type: FileSearchHitDto, nullable: true })
  searchHit?: FileSearchHitDto | null;
  @ApiProperty({ format: 'uuid' }) versionId!: string;
  @ApiProperty({ type: String, nullable: true }) excerpt!: string | null;
  @ApiProperty({ enum: scopes }) scope!: Scope;
  @ApiProperty() title!: string;
  @ApiProperty({ type: String, nullable: true }) objectCode!: string | null;
  @ApiProperty({ type: String, nullable: true }) objectName!: string | null;
  @ApiProperty({ type: String, format: 'uuid', nullable: true }) recordId!:
    string | null;
  @ApiProperty({ type: String, nullable: true }) recordTitle!: string | null;
  @ApiProperty() canManage!: boolean;
  @ApiProperty({ format: 'date-time' }) updatedAt!: string;
}
export class FileTextDto {
  @ApiProperty({ description: '纯文本，PDF 页间以换页符分隔' })
  text!: string;
}
export class FileDetailDto extends FileItemDto {
  @ApiProperty({ type: [FileVersionDto] }) versions!: FileVersionDto[];
}
export class FileSemanticModelDto {
  @ApiProperty()
  @IsString()
  @Matches(/^[a-f0-9]{64}$/)
  modelKey!: string;
}
export class FileSemanticAccessDto extends FileSemanticModelDto {
  @ApiProperty() @IsBoolean() enabled!: boolean;
}
export class FileAutomationDto extends FileSemanticAccessDto {
  @ApiProperty({ enum: libraries }) @IsIn(libraries) library!: Library;
}
export class FileIndexControlDto {
  @ApiProperty({ format: 'uuid' }) @IsUUID() jobId!: string;
  @ApiProperty({ enum: ['pause', 'resume', 'cancel'] })
  @IsIn(['pause', 'resume', 'cancel'])
  action!: 'pause' | 'resume' | 'cancel';
}
export class FileSemanticConfigDto extends FileSemanticAccessDto {
  @ApiPropertyOptional() automatic?: boolean;
  @ApiProperty() model!: string;
  @ApiProperty() provider!: string;
  @ApiProperty() canIndex!: boolean;
}
export class FileSemanticStatusDto {
  @ApiPropertyOptional() jobId?: string;
  @ApiPropertyOptional() jobStatus?: string;
  @ApiPropertyOptional() errorCode?: string;
  @ApiPropertyOptional({ type: FileSemanticConfigDto })
  config?: FileSemanticConfigDto;
  @ApiProperty() total!: number;
  @ApiProperty() completed!: number;
  @ApiProperty() hasVectors!: boolean;
  @ApiProperty() busy!: boolean;
}
export class FileSemanticQueryDto extends FileSemanticModelDto {
  @ApiPropertyOptional({ enum: ['semantic', 'hybrid'] })
  @IsOptional()
  @IsIn(['semantic', 'hybrid'])
  mode?: 'semantic' | 'hybrid';
  @ApiProperty({ enum: libraries }) @IsIn(libraries) library!: Library;
  @ApiPropertyOptional({ maxLength: 40 })
  @IsOptional()
  @IsString()
  @MaxLength(40)
  category?: string;
  @ApiProperty({ maxLength: 180 })
  @IsString()
  @MaxLength(180)
  @Matches(/\S/u)
  q!: string;
}
export class FilesPageDto {
  @ApiPropertyOptional({ type: FileSemanticConfigDto })
  semantic?: FileSemanticConfigDto;
  @ApiPropertyOptional({ enum: ['semantic', 'hybrid', 'keyword'] })
  semanticMode?: 'semantic' | 'hybrid' | 'keyword';
  @ApiPropertyOptional() semanticReason?: string;
  @ApiProperty() textEnabled!: boolean;
  @ApiPropertyOptional({ type: [String] }) categories?: string[];
  @ApiProperty({ type: [FileItemDto] }) items!: FileItemDto[];
  @ApiProperty() total!: number;
  @ApiProperty() page!: number;
  @ApiProperty() limit!: number;
}

export class FileOcrConfigDto extends FileSemanticModelDto {
  @ApiProperty() model!: string;
  @ApiProperty() provider!: string;
}
export class FileOcrStatusDto {
  @ApiPropertyOptional() jobId?: string;
  @ApiPropertyOptional() jobStatus?: string;
  @ApiPropertyOptional() errorCode?: string;
  @ApiPropertyOptional({ type: FileOcrConfigDto }) config?: FileOcrConfigDto;
  @ApiProperty() total!: number;
  @ApiProperty() completed!: number;
}
