import { KnowledgeRetrievalService } from '../files/knowledge-retrieval.service';
import { KnowledgeAccessService } from './knowledge-access';
import { knowledgeForTurn } from './tools/search-knowledge.tool';
import { Injectable } from '@nestjs/common';

import type { TenantContext } from '../../common/tenancy/tenant-context';
import { FollowUpsService } from '../follow-ups/follow-ups.service';
import { PublishedObjectService } from '../objects/published-object.service';
import { RecordsService } from '../records/records.service';
import type { AiProviderTool } from './ai-provider';
import type { ResolvedAssistantPage } from './assistant-question-data';
import {
  defaultAiToolCallbacks,
  wrapAiReadTool,
  type AiToolCallbacks,
} from './ai-tool-wrapper';
import { createAggregateRecordsTool } from './tools/aggregate-records.tool';
import { createDescribeObjectTool } from './tools/describe-object.tool';
import { createGetRecordTool } from './tools/get-record.tool';
import { createListActivitiesTool } from './tools/list-activities.tool';
import { createListFollowupsTool } from './tools/list-followups.tool';
import { createListObjectsTool } from './tools/list-objects.tool';
import { createSearchRecordsTool } from './tools/search-records.tool';

export type { AiToolCallbacks };

export const AI_READ_TOOL_NAMES = [
  'list_objects',
  'describe_object',
  'search_records',
  'get_record',
  'aggregate_records',
  'list_activities',
  'list_followups',
] as const;

export type AiReadToolName = (typeof AI_READ_TOOL_NAMES)[number];

@Injectable()
export class AiToolRegistry {
  constructor(
    private readonly publishedObjects: PublishedObjectService,
    private readonly records: RecordsService,
    private readonly followUps: FollowUpsService,
    private readonly access?: KnowledgeAccessService,
    private readonly retrieval?: KnowledgeRetrievalService,
  ) {}

  async knowledge(
    context: TenantContext,
    modelKey: string,
    callbacks: AiToolCallbacks,
  ) {
    if (this.access && this.retrieval)
      return knowledgeForTurn(
        context,
        modelKey,
        this.access,
        this.retrieval,
        callbacks,
      );
  }

  names(): AiReadToolName[] {
    return [...AI_READ_TOOL_NAMES];
  }

  forActor(
    context: TenantContext,
    callbacks: Partial<AiToolCallbacks> = {},
    page?: ResolvedAssistantPage,
  ): AiProviderTool[] {
    const resolved: AiToolCallbacks = {
      ...defaultAiToolCallbacks(),
      ...callbacks,
    };
    return [
      createListObjectsTool(this.publishedObjects, context),
      createDescribeObjectTool(this.publishedObjects, context),
      createSearchRecordsTool(this.records, context, page),
      createGetRecordTool(this.records, context),
      createAggregateRecordsTool(this.records, context, page),
      createListActivitiesTool(this.records, context),
      createListFollowupsTool(this.followUps, context),
    ].map((tool) => wrapAiReadTool(tool, resolved));
  }
}
