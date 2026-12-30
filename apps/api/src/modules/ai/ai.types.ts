import type {
  AssistantAction,
  AssistantQuestion,
  AssistantBatch,
} from '@crm/contracts';
import type { TenantContext } from '../../common/tenancy/tenant-context';
import type { AiProposalView } from './ai-operation.types';

export type { TenantContext };

export type AiMessageRole = 'USER' | 'ASSISTANT';
export type AiMessageStatus =
  'GENERATING' | 'COMPLETED' | 'FAILED' | 'CANCELLED';

export interface ConversationListQuery {
  cursor?: string;
  limit?: number;
}

export interface ConversationMessageQuery {
  before?: string;
  limit?: number;
}

export interface BeginTurnInput {
  knowledgeTurn?: boolean;
  protectedHistory?: boolean;
  conversationId?: string;
  content: string;
}

export interface AssistantFinalizeOutcome {
  knowledgeAccess?: { grantId: string; digests: string[] };
  /** Server-issued attempt; omitted legacy callers can finalize attempt one only. */
  providerAttempt?: number;
  status: 'COMPLETED' | 'FAILED' | 'CANCELLED';
  content: string;
  usage?: Record<string, unknown>;
  toolSummary?: unknown;
  sourceSummary?: unknown;
  providerKey?: string | null;
  modelKey?: string | null;
  errorCode?: string | null;
}

export interface ConversationListItem {
  id: string;
  title: string;
  lastMessageAt: string;
  latestUserPreview: string | null;
}

export interface ConversationListPage {
  items: ConversationListItem[];
  nextCursor?: string;
}

export interface PublicAiMessage {
  knowledge?: import('./dto/knowledge.dto').KnowledgeResultDto;
  id: string;
  conversationId: string;
  turnId: string;
  role: AiMessageRole;
  status: AiMessageStatus;
  content: string;
  toolSummary: unknown;
  sourceSummary: unknown;
  errorCode: string | null;
  durationMs?: number;
  createdAt: string;
  completedAt: string | null;
  proposal?: AiProposalView | null;
  batch?: AssistantBatch;
  action?: AssistantAction;
  questions?: AssistantQuestion[];
}

export interface ConversationMessagePage {
  items: PublicAiMessage[];
  nextBefore?: string;
}

export interface BeginTurnResult {
  conversationId: string;
  title: string;
  turnId: string;
  user: {
    id: string;
    status: AiMessageStatus;
    content: string;
    turnId: string;
    completedAt: Date | null;
  };
  assistant: {
    id: string;
    status: AiMessageStatus;
    content: string;
    turnId: string;
    toolSummary: unknown;
    sourceSummary: unknown;
    providerUsage: unknown;
    errorCode: string | null;
    completedAt: Date | null;
  };
}
