import type {
  AiMessage,
  AiProposalView,
  AiPublicStreamEvent,
  AiSourceSummary,
  AiToolSummary,
  AiTurnPhase,
} from "./ai-types";

export interface AiTurnState {
  phase: AiTurnPhase;
  conversationId?: string;
  turnId?: string;
  title?: string;
  draft: string;
  streamingText: string;
  tools: AiToolSummary[];
  sources: AiSourceSummary[];
  proposal?: AiProposalView | null;
  questions?: AiMessage["questions"];
  batch?: AiMessage["batch"];
  action?: AiMessage["action"];
  errorCode?: string | null;
  errorMessage?: string;
  partial: boolean;
  pendingUserContent?: string;
  startedAt?: number;
  durationMs?: number;
}

export const initialAiTurnState: AiTurnState = {
  phase: "IDLE",
  draft: "",
  streamingText: "",
  tools: [],
  sources: [],
  proposal: null,
  partial: false,
};

export type AiTurnAction =
  | { type: "draft"; value: string }
  | { type: "beginNewTurn"; content: string }
  | { type: "beginRetryTurn"; turnId: string }
  | { type: "event"; event: AiPublicStreamEvent }
  | { type: "cancel" }
  | { type: "network" }
  | { type: "transportFailure"; code: string; message?: string }
  | { type: "reset" }
  | { type: "hydrate"; conversationId: string };

export function aiTurnReducer(
  state: AiTurnState,
  action: AiTurnAction,
): AiTurnState {
  switch (action.type) {
    case "draft":
      return { ...state, draft: action.value };
    case "hydrate":
      if (state.conversationId === action.conversationId) return state;
      return {
        ...initialAiTurnState,
        conversationId: action.conversationId,
      };
    case "reset":
      return { ...initialAiTurnState, conversationId: undefined };
    case "beginNewTurn":
      return {
        ...state,
        phase: "SENDING",
        startedAt: Date.now(),
        durationMs: undefined,
        turnId: undefined,
        streamingText: "",
        tools: [],
        sources: [],
        errorCode: null,
        errorMessage: undefined,
        partial: false,
        draft: "",
        proposal: null,
        questions: [],
        batch: null,
        action: null,
        pendingUserContent: action.content,
      };
    case "beginRetryTurn":
      return {
        ...state,
        phase: "SENDING",
        startedAt: Date.now(),
        durationMs: undefined,
        turnId: action.turnId,
        streamingText: "",
        tools: [],
        sources: [],
        errorCode: null,
        errorMessage: undefined,
        partial: false,
        proposal: null,
        questions: [],
        batch: null,
        action: null,
        pendingUserContent: undefined,
      };
    case "cancel":
      if (state.phase !== "SENDING" && state.phase !== "STREAMING") {
        return state;
      }
      return {
        ...state,
        phase: "CANCELLED",
        durationMs: elapsed(state),
        tools: freezeRunningTools(state.tools),
        errorMessage: "回答已停止",
      };
    case "network":
      return aiTurnReducer(state, {
        type: "transportFailure",
        code: "NETWORK",
      });
    case "transportFailure":
      if (state.phase !== "SENDING" && state.phase !== "STREAMING") {
        return state;
      }
      return {
        ...state,
        phase: "FAILED",
        durationMs: elapsed(state),
        tools: freezeRunningTools(state.tools),
        errorCode: action.code,
        errorMessage: userErrorMessage(action.code, action.message),
        draft: state.draft || state.pendingUserContent || "",
      };
    case "event":
      return applyEvent(state, action.event);
    default:
      return state;
  }
}

function applyEvent(
  state: AiTurnState,
  event: AiPublicStreamEvent,
): AiTurnState {
  switch (event.event) {
    case "conversation.ready":
      return {
        ...state,
        phase: "STREAMING",
        conversationId: event.data.conversationId,
        turnId: event.data.turnId,
        title: event.data.title,
      };
    case "turn.started":
      return { ...state, phase: "STREAMING", turnId: event.data.turnId };
    case "assistant.reset":
      return { ...state, streamingText: "" };
    case "assistant.delta":
      return {
        ...state,
        phase: "STREAMING",
        streamingText: state.streamingText + event.data.text,
      };
    case "tool.started":
    case "tool.completed":
    case "tool.failed":
      return {
        ...state,
        tools: upsertTool(state.tools, event.data),
        partial: event.event === "tool.failed" ? true : state.partial,
      };
    case "sources.updated":
      return { ...state, sources: event.data.sources };
    case "question.ready":
      return {
        ...state,
        phase: "WAITING",
        questions: [event.data.question],
        durationMs: elapsed(state),
      };
    case "action.ready":
      return { ...state, action: event.data.action };
    case "proposal.ready":
      return { ...state, batch: event.data.batch };
    case "proposal.rejected":
    case "proposal.expired":
    case "proposal.conflicted":
    case "proposal.executed":
    case "proposal.failed":
      return { ...state, proposal: event.data.proposal };
    case "turn.completed":
      return {
        ...state,
        phase: state.partial ? "PARTIAL_COMPLETED" : "COMPLETED",
        durationMs: event.data.durationMs ?? elapsed(state),
        tools: freezeRunningTools(state.tools),
        pendingUserContent: undefined,
        errorMessage: state.partial ? "部分查询未成功，可展开查看" : undefined,
      };
    case "turn.failed":
      return {
        ...state,
        phase: "FAILED",
        turnId: event.data.turnId,
        durationMs: event.data.durationMs ?? elapsed(state),
        tools: freezeRunningTools(state.tools),
        draft: state.draft || state.pendingUserContent || "",
        errorCode: event.data.code,
        errorMessage: userErrorMessage(event.data.code, event.data.message),
      };
    case "turn.cancelled":
      return {
        ...state,
        phase: "CANCELLED",
        durationMs: event.data.durationMs ?? elapsed(state),
        tools: freezeRunningTools(state.tools),
        errorMessage: "回答已停止",
      };
    default:
      return state;
  }
}

function upsertTool(
  tools: AiToolSummary[],
  summary: AiToolSummary,
): AiToolSummary[] {
  const index = tools.findIndex((item) => item.callId === summary.callId);
  if (index < 0) return [...tools, summary];
  const next = [...tools];
  next[index] = summary;
  return next;
}

export function userErrorMessage(code?: string | null, detail?: string): string {
  switch (code) {
    case "AI_PLATFORM_DISABLED": return detail || "AI 功能暂不可用";
    case "AI_FEATURE_NOT_INCLUDED": return detail || "当前套餐不包含此功能";
    case "AI_TENANT_QUOTA_EXHAUSTED": return detail || "公司本月 AI 额度已用完";
    case "AI_MEMBER_QUOTA_EXHAUSTED": return detail || "你本月的 AI 份额已用完";
    case "AI_REQUEST_BUDGET_INSUFFICIENT": return detail || "剩余额度不足以完成这次请求";
    case "AI_BUDGET_RESERVED": return detail || "当前请求正在占用额度，请稍后再试";
    case "RATE_LIMITED": return detail || "请求太频繁，请稍后再试";
    case "AI_PROVIDER_TIMEOUT":
      return "AI 暂时没有响应，请重试";
    case "AI_PROVIDER_UNAVAILABLE":
      return "AI 服务暂时不可用，请稍后重试";
    case "RECORD_FILTER_INVALID":
      return "列表条件不可用，请刷新列表或移除页面关联后再提问";
    case "AI_TURN_NOT_RETRYABLE":
      return "这条消息已无法重试，请核对当前页面后重新提问";
    case "WORKSPACE_FORBIDDEN":
    case "AI_CONVERSATION_NOT_FOUND":
      return "你的访问权限发生变化，请重新提问";
    case "NETWORK":
      return "连接已中断";
    case "AI_STREAM_INVALID":
      return "连接已中断";
    default:
      return "AI 服务暂时不可用，请稍后重试";
  }
}

export function toAssistantMessage(state: AiTurnState): AiMessage | null {
  if (!state.conversationId || !state.turnId) return null;
  if (
    state.phase !== "WAITING" &&
    state.phase !== "COMPLETED" &&
    state.phase !== "PARTIAL_COMPLETED" &&
    state.phase !== "FAILED" &&
    state.phase !== "CANCELLED" &&
    state.phase !== "STREAMING"
  ) {
    return null;
  }
  return {
    id: `stream-${state.turnId}`,
    conversationId: state.conversationId,
    turnId: state.turnId,
    role: "ASSISTANT",
    status: state.phase,
    content: state.streamingText,
    toolSummary: state.tools,
    sourceSummary: state.sources,
    proposal: state.proposal,
    questions: state.questions,
    batch: state.batch,
    action: state.action,
    errorCode: state.errorCode,
    createdAt: new Date(state.startedAt ?? Date.now()).toISOString(),
    durationMs: state.durationMs,
  };
}

function elapsed(state: AiTurnState): number | undefined {
  return state.startedAt === undefined
    ? undefined
    : Math.max(0, Date.now() - state.startedAt);
}

function freezeRunningTools(tools: AiToolSummary[]): AiToolSummary[] {
  const now = Date.now();
  return tools.map((tool) => {
    const start = tool.startedAt ? Date.parse(tool.startedAt) : NaN;
    if (
      tool.status !== "RUNNING" ||
      tool.durationMs !== undefined ||
      !Number.isFinite(start)
    )
      return tool;
    return { ...tool, durationMs: Math.max(0, now - start) };
  });
}
