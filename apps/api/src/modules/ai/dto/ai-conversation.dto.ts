import {
  ApiExtraModels,
  ApiProperty,
  ApiPropertyOptional,
  getSchemaPath,
  OmitType,
} from '@nestjs/swagger';
import { AiProposalResponseDto } from './ai-proposal.dto';
import { KnowledgeCitationDto, KnowledgeResultDto } from './knowledge.dto';
import { Type } from 'class-transformer';
import {
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';

export class RenameAiConversationDto {
  @ApiProperty({ minLength: 1, maxLength: 120 })
  @IsString()
  @MinLength(1)
  @MaxLength(120)
  @Matches(/\S/)
  title!: string;
}

export class AiConversationListQueryDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  cursor?: string;

  @ApiPropertyOptional({ default: 30, maximum: 50 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(50)
  limit?: number;
}

export class AiConversationMessageQueryDto {
  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  before?: string;

  @ApiPropertyOptional({ default: 30, maximum: 50 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(50)
  limit?: number;
}

export class AiConversationResponseDto {
  @ApiProperty() id!: string;
  @ApiProperty() title!: string;
  @ApiProperty() lastMessageAt!: string;
  @ApiPropertyOptional({ nullable: true, type: String })
  latestUserPreview!: string | null;
}

export class AssistantKnowledgeSourceDto extends OmitType(
  KnowledgeCitationDto,
  ['text'] as const,
) {
  @ApiPropertyOptional({ minimum: 1 }) latestVersionNumber?: number;
  @ApiProperty({ enum: ['KNOWLEDGE'] }) kind!: 'KNOWLEDGE';
  @ApiProperty({ format: 'uuid' }) entryId!: string;
}

@ApiExtraModels(AssistantKnowledgeSourceDto)
export class AiMessageResponseDto {
  @ApiPropertyOptional({ type: KnowledgeResultDto })
  knowledge?: KnowledgeResultDto;
  @ApiProperty() id!: string;
  @ApiProperty() conversationId!: string;
  @ApiProperty() turnId!: string;
  @ApiProperty() role!: 'USER' | 'ASSISTANT';
  @ApiProperty() status!: 'GENERATING' | 'COMPLETED' | 'FAILED' | 'CANCELLED';
  @ApiProperty() content!: string;
  @ApiProperty({
    type: 'array',
    items: { type: 'object', additionalProperties: true },
  })
  toolSummary!: unknown[];
  @ApiProperty({
    type: 'array',
    items: {
      oneOf: [
        {
          type: 'object',
          properties: {
            kind: {
              type: 'string',
              enum: ['RECORDS', 'AGGREGATE', 'TIMELINE'],
            },
          },
          required: ['kind'],
          additionalProperties: true,
        },
        { $ref: getSchemaPath(AssistantKnowledgeSourceDto) },
      ],
    },
  })
  sourceSummary!: unknown[];
  @ApiPropertyOptional({ nullable: true, type: String }) errorCode!:
    string | null;
  @ApiPropertyOptional({ nullable: true, type: AiProposalResponseDto })
  proposal?: AiProposalResponseDto | null;
  @ApiPropertyOptional({
    type: 'array',
    items: {
      type: 'object',
      required: ['questionId', 'turnId', 'kind', 'state', 'prompt'],
      properties: {
        questionId: { type: 'string', format: 'uuid' },
        turnId: { type: 'string', format: 'uuid' },
        kind: {
          type: 'string',
          enum: ['choose_record', 'choose_option', 'fill_fields'],
        },
        state: {
          type: 'string',
          enum: ['OPEN', 'ANSWERED', 'CANCELLED', 'SUPERSEDED', 'EXPIRED'],
        },
        prompt: { type: 'string' },
        options: {
          type: 'array',
          items: { type: 'object', additionalProperties: true },
        },
        fields: {
          type: 'array',
          items: { type: 'object', additionalProperties: true },
        },
        answer: { type: 'object', additionalProperties: true },
      },
    },
  })
  questions?: unknown[];
  @ApiPropertyOptional({
    type: 'object',
    required: ['items'],
    properties: {
      items: {
        type: 'array',
        items: { $ref: '#/components/schemas/AiProposalResponseDto' },
      },
      coverage: {
        type: 'object',
        properties: {
          total: { type: 'integer' },
          targets: { type: 'integer' },
        },
      },
    },
  })
  batch?: object;
  @ApiPropertyOptional({
    type: 'object',
    required: ['kind', 'objectCode'],
    properties: {
      kind: { type: 'string', enum: ['communication', 'filter'] },
      objectCode: { type: 'string' },
      recordId: { type: 'string', format: 'uuid' },
      draftId: { type: 'string', format: 'uuid' },
      baseViewId: { type: 'string', format: 'uuid' },
      currentRule: { type: 'object', additionalProperties: true },
      preview: { type: 'object', additionalProperties: true },
    },
  })
  action?: object;
  @ApiPropertyOptional({ minimum: 0 }) durationMs?: number;
  @ApiProperty() createdAt!: string;
  @ApiPropertyOptional({ nullable: true, type: String }) completedAt!:
    string | null;
}

export class AiConversationPageDto {
  @ApiProperty({ type: AiConversationResponseDto, isArray: true })
  items!: AiConversationResponseDto[];
  @ApiPropertyOptional() nextCursor?: string;
}

export class AiMessagePageDto {
  @ApiProperty({ type: AiMessageResponseDto, isArray: true })
  items!: AiMessageResponseDto[];
  @ApiPropertyOptional() nextBefore?: string;
}
