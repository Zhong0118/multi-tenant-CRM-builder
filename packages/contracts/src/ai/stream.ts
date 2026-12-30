import type { components } from "../generated/openapi.js";
import type {
  AssistantQuestion,
  AssistantAction,
  AssistantBatch,
} from "./assistant.js";

export interface AiProposalView {
  proposalId: string;
  operation: "UPDATE_RECORD" | "CREATE_FOLLOW_UP" | "ADD_ACTIVITY_NOTE";
  title: string;
  targetSummary: string;
  changes: Array<{ label: string; before?: string; after?: string }>;
  validationWarnings: string[];
  fieldErrors?: Record<string, string[]>;
  expiresAt: string;
  status:
    "PROPOSED" | "REJECTED" | "EXPIRED" | "CONFLICTED" | "FAILED" | "EXECUTED";
  failureCode?: string | null;
  auditId?: string | null;
  result?: unknown;
}

export type AiToolStatus = "RUNNING" | "COMPLETED" | "FAILED";

export interface AiToolSummary {
  callId: string;
  toolName: string;
  displayName: string;
  status: AiToolStatus;
  detail?: string;
  startedAt?: string;
  durationMs?: number;
  errorCode?: string;
}

export type AiSourceSummary =
  | components["schemas"]["AssistantKnowledgeSourceDto"]
  | {
      kind: "RECORDS";
      briefKey?: "record";
      recordId?: string;
      objectCode: string;
      objectName: string;
      count: number;
    }
  | {
      kind: "AGGREGATE";
      objectCode: string;
      objectName: string;
      label: string;
      value: string;
    }
  | {
      kind: "TIMELINE";
      briefKey?: "activities" | "followups";
      objectCode: string;
      objectName: string;
      recordId?: string;
      recordTitle?: string;
      count: number;
    };

export type AiPublicStreamEvent =
  | {
      event: "conversation.ready";
      data: { conversationId: string; title: string; turnId: string };
    }
  | {
      event: "question.ready";
      data: { turnId: string; question: AssistantQuestion };
    }
  | { event: "action.ready"; data: { turnId: string; action: AssistantAction } }
  | { event: "turn.started"; data: { turnId: string } }
  | { event: "tool.started"; data: AiToolSummary }
  | { event: "tool.completed"; data: AiToolSummary }
  | { event: "tool.failed"; data: AiToolSummary }
  | { event: "assistant.reset"; data: Record<string, never> }
  | { event: "assistant.delta"; data: { text: string } }
  | { event: "sources.updated"; data: { sources: AiSourceSummary[] } }
  | {
      event: "proposal.ready";
      data: { turnId: string; batch: AssistantBatch };
    }
  | {
      event:
        | "proposal.rejected"
        | "proposal.expired"
        | "proposal.conflicted"
        | "proposal.executed"
        | "proposal.failed";
      data: { proposal: AiProposalView };
    }
  | {
      event: "turn.completed";
      data: { turnId: string; messageId: string; durationMs?: number };
    }
  | {
      event: "turn.failed";
      data: {
        turnId: string;
        code: string;
        message?: string;
        messageId: string;
        durationMs?: number;
      };
    }
  | {
      event: "turn.cancelled";
      data: { turnId: string; messageId: string; durationMs?: number };
    };
