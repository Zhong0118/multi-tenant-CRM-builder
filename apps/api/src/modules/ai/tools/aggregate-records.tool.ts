import { z } from 'zod';
import type { AssistantPageHint } from '@crm/contracts';
import { listScope } from './list-scope';
import { FILTER_FORMAT } from './search-records.tool';

import type { TenantContext } from '../../../common/tenancy/tenant-context';
import type { RecordsService } from '../../records/records.service';
import type { AiProviderTool } from '../ai-provider';

export const aggregateRecordsInput = z
  .object({
    objectCode: z.string().min(1).max(64),
    viewId: z.uuid().optional(),
    filters: z
      .record(z.string().max(64), z.unknown())
      .describe(FILTER_FORMAT)
      .optional(),
    aggregation: z.enum(['COUNT', 'SUM', 'AVG']),
    valueFieldKey: z.string().min(1).max(64).optional(),
    groupByFieldKey: z.string().min(1).max(64).optional(),
    limit: z.number().int().min(1).max(20).default(20),
  })
  .strict();

export function createAggregateRecordsTool(
  records: RecordsService,
  context: TenantContext,
  page?: AssistantPageHint,
): AiProviderTool {
  return {
    name: 'aggregate_records',
    description:
      'Aggregate records the current actor can read. COUNT/SUM/AVG only; group limit is 1-20. Use ungrouped SUM/COUNT for complete totals. ' +
      FILTER_FORMAT,
    inputSchema: aggregateRecordsInput,
    async execute(input) {
      const parsed = aggregateRecordsInput.parse(input);
      const within = listScope(page, parsed);
      return records.aggregate(context, parsed.objectCode, {
        ...(within && { within }),
        filters: parsed.filters,
        aggregation: parsed.aggregation,
        valueFieldKey: parsed.valueFieldKey,
        groupByFieldKey: parsed.groupByFieldKey,
        limit: parsed.limit,
      });
    },
  };
}
