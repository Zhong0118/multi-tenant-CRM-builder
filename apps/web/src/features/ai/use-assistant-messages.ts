import { useInfiniteQuery } from "@tanstack/react-query";
import { useMemo } from "react";
import { aiApi, aiQueryKeys } from "./ai-api";
import type { AiMessage } from "./ai-types";

function hasKnowledge(item: AiMessage) {
  return (
    !!item.knowledge || item.sourceSummary.some((s) => s.kind === "KNOWLEDGE")
  );
}

export function useAssistantMessages(
  tenantCode: string,
  conversationId?: string,
) {
  const messages = useInfiniteQuery({
    queryKey: aiQueryKeys.messages(tenantCode, conversationId ?? ""),
    gcTime: 0,
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) =>
      aiApi.listMessages(tenantCode, conversationId!, pageParam),
    getNextPageParam: (last) => last.nextBefore,
    enabled: !!conversationId,
    refetchOnWindowFocus: (query) =>
      query.state.data?.pages.some((page) => page.items.some(hasKnowledge))
        ? "always"
        : false,
  });
  const fullHistory = useMemo(() => {
    const pages = messages.data?.pages ?? [];
    const rows = [...pages].reverse().flatMap((page) => page.items);
    // A failed refetch retains the last response in React Query. Hide old
    // passages until the current member's access has been verified again.
    return messages.isRefetching || messages.isError || messages.isPaused
      ? rows
          .map((item) =>
            hasKnowledge(item) && !item.knowledge
              ? { ...item, content: "", sourceSummary: [], toolSummary: [] }
              : item,
          )
          .filter((item) => !item.knowledge)
      : rows;
  }, [
    messages.data,
    messages.isRefetching,
    messages.isError,
    messages.isPaused,
  ]);
  return { messages, fullHistory };
}
