export type WritingOptions = {
  kind: "message" | "email" | "call" | "visit";
  purpose: "followup" | "invite" | "quote" | "payment" | "thanks" | "other";
  tone: "formal" | "friendly";
  length: "short" | "medium";
  supplement?: string;
  knowledgeLibrary?: "COMPANY" | "PERSONAL";
};
export interface WritingDraft {
  kind: WritingOptions["kind"];
  subject?: string;
  sources?: import("../generated/openapi.js").components["schemas"]["AssistantKnowledgeSourceDto"][];
  missingTopics?: string[];
  blocks: { text: string; factRefs: string[] }[];
}
export type DailyReportSections = Record<"plans" | "completed" | "problems" | "nextSteps", string>;
