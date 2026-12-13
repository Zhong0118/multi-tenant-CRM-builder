import { z } from 'zod';
import { parseFilterRule, type FilterRule } from '@crm/contracts';
import { POOL_STAGES } from '../../records/record-ownership';
import { ApiException } from '../../../common/errors/api.exception';

import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  MinLength,
} from 'class-validator';

export class StartAiTurnDto {
  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  conversationId?: string;

  @ApiProperty({ minLength: 1 })
  @IsString()
  @MinLength(1)
  @Matches(/\S/)
  content!: string;
}

const text = z.string().regex(/\S/);
const optionId = text.max(80);
export const answerSchema = z.union([
  z.strictObject({ kind: z.literal('choose_record'), optionId }),
  z.strictObject({ kind: z.literal('choose_option'), optionId }),
  z.strictObject({
    kind: z.literal('choose_option'),
    otherText: text.max(4000),
  }),
  z.strictObject({
    kind: z.literal('fill_fields'),
    values: z.record(z.string(), z.unknown()),
  }),
]);
const appliedList = z.strictObject({
  search: z.string().max(300).optional(),
  scope: z.enum(['mine', 'pool', 'group', 'all']).optional(),
  poolStage: z.enum([...POOL_STAGES, 'LEGACY']).optional(),
  poolQuality: z.enum(['INVALID', 'DUPLICATE', 'LOST']).optional(),
  ownerMemberId: z.union([z.uuid(), z.literal('unassigned')]).optional(),
  filterRule: z.record(z.string(), z.unknown()).transform((rule, ctx) => {
    try {
      return parseFilterRule(rule);
    } catch {
      ctx.addIssue({ code: 'custom', message: 'Invalid applied list filter' });
      return z.NEVER;
    }
  }),
});
const hint = z
  .strictObject({
    objectCode: text.max(64),
    recordId: z.uuid().optional(),
    viewId: z.uuid().optional(),
    appliedList: appliedList.optional(),
  })
  .refine((page) => !page.recordId || !page.appliedList);
const retry = z.strictObject({
  context: hint.optional(),
  filterDraft: z.unknown().optional(),
});
const assistantTurn = z.union([
  z.strictObject({
    ...retry.shape,
    conversationId: z.uuid().optional(),
    content: text,
  }),
  z.strictObject({ conversationId: z.uuid(), regenerateProposalId: z.uuid() }),
  z.strictObject({
    conversationId: z.uuid(),
    answer: z.strictObject({ questionId: z.uuid(), value: answerSchema }),
    context: hint.optional(),
  }),
]);
export const assistantTurnOpenApi = z.toJSONSchema(assistantTurn, {
  target: 'openapi-3.0',
  io: 'input',
});
export const retryOpenApi = z.toJSONSchema(retry, {
  target: 'openapi-3.0',
  io: 'input',
});

export function parseAssistantRetry(value: unknown) {
  const result = retry.optional().safeParse(value);
  if (!result.success) throw new ApiException('VALIDATION_FAILED', 400);
  return withFilterDraft(result.data ?? {});
}

export function parseAssistantTurn(value: unknown) {
  const result = assistantTurn.safeParse(value);
  if (!result.success) throw new ApiException('VALIDATION_FAILED', 400);
  if ('answer' in result.data || 'regenerateProposalId' in result.data)
    return result.data;
  return withFilterDraft(result.data);
}

function withFilterDraft<T extends z.infer<typeof retry>>(
  data: T,
): Omit<T, 'filterDraft'> & { filterDraft?: FilterRule } {
  const { filterDraft, ...start } = data;
  if (filterDraft === undefined) return start;
  try {
    return { ...start, filterDraft: parseFilterRule(filterDraft) };
  } catch {
    throw new ApiException('RECORD_FILTER_INVALID', 400);
  }
}
