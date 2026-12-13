import { ReadableStream } from 'node:stream/web';
import type { AiLedgerService } from './governance/ai-ledger.service';
import { ApiException } from '../../common/errors/api.exception';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';

import {
  AiOrchestrator,
  AI_SYSTEM_PROMPT,
  mergeProviderAndPublicEvents,
} from './ai-orchestrator';
import { AiPublicEventQueue } from './ai-public-event-queue';
import type {
  AiProvider,
  AiProviderEvent,
  AiProviderTool,
} from './ai-provider';
import { ConversationService } from './conversation.service';
import { ConversationRepository } from './conversation.repository';
import type { DatabaseContextRunner } from '../../infrastructure/database/context-runner';
import type { TenantContext } from '../../common/tenancy/tenant-context';
import type { AiPublicStreamEvent } from '@crm/contracts';
import type { BeginTurnResult } from './ai.types';
import { AiToolRegistry } from './tool-registry';
import { wrapAiReadTool, type AiToolCallbacks } from './ai-tool-wrapper';
import type { AiProposalService } from './ai-proposal.service';
import type { AiProposalView } from './ai-operation.types';
import type { AssistantQuestionsService } from './assistant-questions.service';

const ledger = {
  assertFeature: jest.fn().mockResolvedValue(undefined),
  features: jest
    .fn()
    .mockResolvedValue([
      'assistant',
      'write_proposal',
      'communication',
      'filter',
      'table_builder',
    ]),
} as unknown as jest.Mocked<AiLedgerService>;

const context: TenantContext = {
  tenantId: '0198ad18-a74d-7b69-b81a-49a74f9a3e0d',
  tenantCode: 'demo',
  userId: '0198ad18-a74d-7b69-b81a-49a74f9a3e0c',
  memberId: '0198ad18-a74d-7b69-b81a-49a74f9a3e0e',
  role: 'EMPLOYEE',
};

const begun: BeginTurnResult = {
  conversationId: 'conv-1',
  title: '帮我看看',
  turnId: 'turn-1',
  user: {
    id: 'user-msg',
    status: 'COMPLETED',
    content: '帮我看看本月商机',
    turnId: 'turn-1',
    completedAt: new Date('2026-09-18T10:00:00.000Z'),
  },
  assistant: {
    id: 'asst-msg',
    status: 'GENERATING',
    content: '',
    turnId: 'turn-1',
    toolSummary: [],
    sourceSummary: [],
    providerUsage: { secret: 'must-not-leak' },
    errorCode: null,
    completedAt: null,
  },
};

async function collect(
  stream: AsyncIterable<AiPublicStreamEvent>,
): Promise<AiPublicStreamEvent[]> {
  const events: AiPublicStreamEvent[] = [];
  for await (const event of stream) events.push(event);
  return events;
}

function providerWith(
  events:
    | AiProviderEvent[]
    | ((
        signal: AbortSignal,
        tools: AiProviderTool[],
      ) =>
        | Iterable<AiProviderEvent>
        | AsyncIterable<AiProviderEvent>
        | Promise<void>),
): AiProvider {
  return {
    providerKey: 'fake',
    modelKey: 'fake-model',
    async *streamTurn(input) {
      const source =
        typeof events === 'function'
          ? events(input.abortSignal, input.tools)
          : events;
      if (source instanceof Promise) {
        await source;
        return;
      }
      yield* source;
    },
  };
}

function conversationMock() {
  return {
    timeContext: jest.fn().mockResolvedValue({
      timezone: 'Asia/Shanghai',
      currentDate: '2026-09-18',
      currentDateTime: '2026-09-18T18:00:00.000+08:00',
      currentInstant: '2026-09-18T10:00:00.000Z',
    }),
    beginTurn: jest.fn().mockResolvedValue(begun),
    retryTurn: jest.fn().mockResolvedValue(begun),
    finalizeAssistant: jest.fn().mockResolvedValue(undefined),
    contextMessages: jest.fn().mockResolvedValue([
      {
        id: 'user-msg',
        conversationId: 'conv-1',
        turnId: 'turn-1',
        role: 'USER',
        status: 'COMPLETED',
        content: '帮我看看本月商机',
        toolSummary: [],
        sourceSummary: [],
        errorCode: null,
        createdAt: '2026-09-18T10:00:00.000Z',
        completedAt: '2026-09-18T10:00:00.000Z',
      },
    ]),
    messages: jest.fn(),
    list: jest.fn(),
    rename: jest.fn(),
    remove: jest.fn(),
  } as unknown as jest.Mocked<ConversationService>;
}

function registryWith(tools: AiProviderTool[]): AiToolRegistry {
  return {
    forActor(_context: TenantContext, callbacks: AiToolCallbacks) {
      return tools.map((tool) => wrapAiReadTool(tool, callbacks));
    },
    names: () => tools.map((tool) => tool.name),
  } as unknown as AiToolRegistry;
}

function searchTool(
  execute: AiProviderTool['execute'],
  name = 'search_records',
): AiProviderTool {
  return {
    name,
    description: name,
    inputSchema: z
      .object({
        objectCode: z.string().optional(),
        limit: z.number().optional(),
      })
      .passthrough(),
    execute,
  };
}

describe('AiOrchestrator proposal candidate lifecycle', () => {
  const candidate = {
    operationType: 'ADD_ACTIVITY_NOTE',
    objectCode: 'leads',
    recordId: context.tenantId,
    content: 'safe note',
  };
  const proposal: AiProposalView = {
    proposalId: 'proposal-1',
    operation: 'ADD_ACTIVITY_NOTE',
    title: '添加备注',
    targetSummary: 'Lead',
    changes: [{ label: 'NOTE', after: 'safe note' }],
    validationWarnings: [],
    status: 'PROPOSED',
    expiresAt: '2026-09-24T12:15:00.000Z',
    failureCode: null,
    fieldErrors: {},
    result: null,
    auditId: null,
  };
  const knownTarget = {
    seen: jest.fn().mockResolvedValue([candidate]),
    resolvePage: jest.fn(),
  } as unknown as AssistantQuestionsService;
  function proposalMock() {
    return {
      completeWithBatch: jest.fn().mockResolvedValue({ items: [proposal] }),
    } as unknown as jest.Mocked<AiProposalService>;
  }
  it('does not persist a proposal when client aborts after provider completion', async () => {
    const conversations = conversationMock();
    const proposals = proposalMock();
    const abort = new AbortController();
    const provider = providerWith(async function* (_signal, tools) {
      await tools
        .find((tool) => tool.name === 'propose_change')!
        .execute(candidate, 'first');
      yield { type: 'COMPLETED' };
      abort.abort();
      await new Promise((resolve) => setImmediate(resolve));
    });
    const events = await collect(
      await new AiOrchestrator(
        ledger,
        conversations,
        provider,
        registryWith([]),
        proposals,
        knownTarget,
      ).streamTurn(context, { content: 'note' }, abort.signal),
    );
    expect(proposals.completeWithBatch.mock.calls).toHaveLength(0);
    expect(events.map((event) => event.event)).not.toContain('proposal.ready');
  });

  it('keeps a committed proposal completed when abort arrives before persistence resolves', async () => {
    const conversations = conversationMock();
    const proposals = proposalMock();
    const abort = new AbortController();
    let assistantStatus = 'GENERATING';
    let operationStatus = 'PROPOSED';
    conversations.finalizeAssistant.mockImplementation(
      (_context, _turnId, outcome) => {
        assistantStatus = outcome.status;
        return Promise.resolve();
      },
    );
    proposals.completeWithBatch.mockImplementation(() => {
      assistantStatus = 'COMPLETED';
      operationStatus = 'PROPOSED';
      const committed = Promise.resolve({ items: [proposal] });
      void committed.then(() => abort.abort());
      return committed;
    });
    const provider = providerWith(async function* (_signal, tools) {
      await tools
        .find((tool) => tool.name === 'propose_change')!
        .execute(candidate, 'first');
      yield { type: 'COMPLETED' };
    });
    const events = await collect(
      await new AiOrchestrator(
        ledger,
        conversations,
        provider,
        registryWith([]),
        proposals,
        knownTarget,
      ).streamTurn(context, { content: 'note' }, abort.signal),
    );
    expect(events.map((event) => event.event)).not.toContain('proposal.ready');
    expect(events.map((event) => event.event)).toContain('turn.completed');
    expect(events.map((event) => event.event)).not.toContain('turn.cancelled');
    expect(conversations.finalizeAssistant.mock.calls).toHaveLength(0);
    expect(proposals.completeWithBatch.mock.calls).toHaveLength(1);
    expect(assistantStatus).toBe('COMPLETED');
    expect(operationStatus).toBe('PROPOSED');
  });

  it('fails cleanly when persistence outlives the provider timeout', async () => {
    const previous = process.env.AI_TIMEOUT_MS;
    process.env.AI_TIMEOUT_MS = '10';
    const conversations = conversationMock();
    const proposals = proposalMock();
    proposals.completeWithBatch.mockImplementation(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
      throw new Error('persistence timeout');
    });
    const provider = providerWith(async function* (_signal, tools) {
      await tools
        .find((tool) => tool.name === 'propose_change')!
        .execute(candidate, 'first');
      yield { type: 'COMPLETED' };
    });
    try {
      const events = await collect(
        await new AiOrchestrator(
          ledger,
          conversations,
          provider,
          registryWith([]),
          proposals,
          knownTarget,
        ).streamTurn(
          context,
          { content: 'note' },
          new AbortController().signal,
        ),
      );
      expect(events.map((event) => event.event)).not.toContain(
        'proposal.ready',
      );
      expect(conversations.finalizeAssistant.mock.calls).toContainEqual([
        context,
        begun.turnId,
        expect.objectContaining({ status: 'FAILED' }),
      ]);
    } finally {
      if (previous === undefined) delete process.env.AI_TIMEOUT_MS;
      else process.env.AI_TIMEOUT_MS = previous;
    }
  });

  it('publishes a safe ready card only after atomic completion and never calls business commands', async () => {
    const conversations = conversationMock();
    const proposals = proposalMock();
    const provider = providerWith(async function* (_signal, tools) {
      const write = tools.find((tool) => tool.name === 'propose_change');
      expect(write).toBeDefined();
      const ack = await write!.execute(candidate, 'proposal-call');
      expect(JSON.stringify(ack)).not.toContain('safe note');
      expect(JSON.stringify(ack)).not.toContain('Lead');
      yield { type: 'COMPLETED' };
    });
    const events = await collect(
      await new AiOrchestrator(
        ledger,
        conversations,
        provider,
        registryWith([]),
        proposals,
        knownTarget,
      ).streamTurn(context, { content: 'note' }, new AbortController().signal),
    );
    expect(proposals.completeWithBatch.mock.calls).toContainEqual([
      context,
      begun.turnId,
      [candidate],
      begun.user.content,
      expect.objectContaining({ status: 'COMPLETED' }),
      expect.any(Function),
      undefined,
    ]);
    expect(conversations.finalizeAssistant.mock.calls).toHaveLength(0);
    expect(events.filter((event) => event.event === 'proposal.ready')).toEqual([
      {
        event: 'proposal.ready',
        data: { turnId: begun.turnId, batch: { items: [proposal] } },
      },
    ]);
    expect(events.at(-1)?.event).toBe('turn.completed');
  });
  it('publishes both distinct proposals together', async () => {
    const conversations = conversationMock();
    const proposals = proposalMock();
    const provider = providerWith(async function* (_signal, tools) {
      const write = tools.find((tool) => tool.name === 'propose_change')!;
      await write.execute(candidate, 'first');
      const rejected = await write.execute(
        { ...candidate, content: 'second note' },
        'second',
      );
      expect(JSON.stringify(rejected)).not.toContain('second note');
      yield { type: 'COMPLETED' };
    });
    const events = await collect(
      await new AiOrchestrator(
        ledger,
        conversations,
        provider,
        registryWith([]),
        proposals,
        knownTarget,
      ).streamTurn(context, { content: 'note' }, new AbortController().signal),
    );
    expect(proposals.completeWithBatch.mock.calls[0][2]).toHaveLength(2);
    expect(events.map((event) => event.event)).toContain('proposal.ready');
  });
  it.each([
    { total: 21, targets: 20, publish: false },
    { total: 37, targets: 20, publish: false },
    { total: 20, targets: 20, publish: true },
    { total: 21, targets: 19, publish: true },
  ])(
    'handles 20 requests for $targets distinct targets out of $total matches',
    async ({ total, targets, publish }) => {
      const conversations = conversationMock();
      const proposals = proposalMock();
      const items = Array.from({ length: 20 }, () => ({ id: randomUUID() }));
      const query = searchTool(() => Promise.resolve({ items, total }));
      const claim = '已生成 20 项提议';
      const provider = providerWith(async function* (_signal, tools) {
        await tools
          .find((tool) => tool.name === 'search_records')!
          .execute({ objectCode: 'leads', limit: 20 }, 'lookup');
        const write = tools.find((tool) => tool.name === 'propose_change')!;
        for (let i = 0; i < 20; i++)
          await write.execute(
            { ...candidate, recordId: items[i % targets].id },
            'note-' + i,
          );
        yield { type: 'TEXT_DELTA', text: claim };
        yield { type: 'COMPLETED' };
      });
      const events = await collect(
        await new AiOrchestrator(
          ledger,
          conversations,
          provider,
          registryWith([query]),
          proposals,
        ).streamTurn(
          context,
          { content: '记录备注' },
          new AbortController().signal,
        ),
      );
      expect(events.at(-1)?.event).toBe('turn.completed');
      expect(events.some((e) => e.event === 'proposal.ready')).toBe(publish);
      if (publish) {
        expect(proposals.completeWithBatch.mock.calls[0][6]).toEqual({
          targets,
          total,
        });
        expect(events).toContainEqual({
          event: 'assistant.delta',
          data: { text: claim },
        });
      } else {
        const content = `共找到 ${total} 条，单次最多处理 20 条，请缩小范围后再试。`;
        expect(proposals.completeWithBatch.mock.calls).toHaveLength(0);
        expect(JSON.stringify(events)).not.toContain(claim);
        expect(events).toContainEqual({
          event: 'assistant.delta',
          data: { text: content },
        });
        expect(conversations.finalizeAssistant.mock.calls).toContainEqual([
          context,
          begun.turnId,
          expect.objectContaining({
            status: 'COMPLETED',
            content,
          }),
        ]);
      }
    },
  );
  it.each([
    {
      total: 37,
      covered: true,
      content: '共找到 37 条，单次最多处理 20 条，请缩小范围后再试。',
    },
    {
      total: 20,
      covered: true,
      content: '共找到 20 条，一批最多可提议 20 项，请缩小范围后再试。',
    },
    {
      total: 37,
      covered: false,
      content: '一批最多可提议 20 项，请缩小范围后再试。',
    },
  ])(
    'reports the search total for 21 proposal calls only when every target is covered (total=$total, covered=$covered)',
    async ({ total, covered, content }) => {
      const conversations = conversationMock();
      const proposals = proposalMock();
      const items = Array.from({ length: 20 }, () => ({ id: randomUUID() }));
      const query = searchTool(() => Promise.resolve({ items, total }));
      const provider = providerWith(async function* (_signal, tools) {
        await tools
          .find((tool) => tool.name === 'search_records')!
          .execute({ objectCode: 'leads', limit: 20 }, 'search');
        const write = tools.find((tool) => tool.name === 'propose_change')!;
        for (const row of items)
          await write.execute({ ...candidate, recordId: row.id }, row.id);
        await write.execute(
          {
            ...candidate,
            recordId: covered ? items[0].id : candidate.recordId,
          },
          'extra',
        );
        yield { type: 'TEXT_DELTA', text: '已生成提议' };
        yield { type: 'COMPLETED' };
      });
      const events = await collect(
        await new AiOrchestrator(
          ledger,
          conversations,
          provider,
          registryWith([query]),
          proposals,
        ).streamTurn(
          context,
          { content: '备注' },
          new AbortController().signal,
        ),
      );
      expect(JSON.stringify(events)).not.toContain('已生成提议');
      expect(events.at(-1)?.event).toBe('turn.completed');
      expect(events).toContainEqual({
        event: 'assistant.delta',
        data: { text: content },
      });
      expect(conversations.finalizeAssistant.mock.calls).toContainEqual([
        context,
        begun.turnId,
        expect.objectContaining({ content, status: 'COMPLETED' }),
      ]);
      expect(events.map((e) => e.event)).not.toContain('proposal.ready');
      expect(proposals.completeWithBatch.mock.calls).toHaveLength(0);
    },
  );
  it('rejects a proposal about a visible but unseen target', async () => {
    const proposals = proposalMock();
    const provider = providerWith(async function* (_signal, tools) {
      await tools
        .find((t) => t.name === 'propose_change')!
        .execute(candidate, 'unseen');
      yield { type: 'COMPLETED' };
    });
    const stream = await new AiOrchestrator(
      ledger,
      conversationMock(),
      provider,
      registryWith([]),
      proposals,
    ).streamTurn(context, { content: 'update' }, new AbortController().signal);
    expect((await collect(stream)).map((e) => e.event)).not.toContain(
      'proposal.ready',
    );
    expect(proposals.completeWithBatch.mock.calls).toHaveLength(0);
  });
  it('rejects a target proposed before the matching read, even if read later in the turn', async () => {
    const proposals = proposalMock();
    const provider = providerWith(async function* (_signal, tools) {
      await tools
        .find((t) => t.name === 'propose_change')!
        .execute(candidate, 'first');
      await tools
        .find((t) => t.name === 'search_records')!
        .execute({ objectCode: candidate.objectCode }, 'lookup');
      yield { type: 'COMPLETED' };
    });
    const query = searchTool(() =>
      Promise.resolve({
        items: [{ id: candidate.recordId }],
        total: 1,
      }),
    );
    const stream = await new AiOrchestrator(
      ledger,
      conversationMock(),
      provider,
      registryWith([query]),
      proposals,
    ).streamTurn(context, { content: 'update' }, new AbortController().signal);
    expect((await collect(stream)).map((e) => e.event)).not.toContain(
      'proposal.ready',
    );
    expect(proposals.completeWithBatch.mock.calls).toHaveLength(0);
  });
  it('invalidates the first candidate when a second provider call has invalid override arguments', async () => {
    const conversations = conversationMock();
    const proposals = proposalMock();
    const provider = providerWith(async function* (_signal, tools) {
      const write = tools.find((tool) => tool.name === 'propose_change')!;
      yield {
        type: 'TOOL_CALL_REQUESTED',
        callId: 'first',
        toolName: 'propose_change',
      };
      await write.execute(candidate, 'first');
      yield {
        type: 'TOOL_CALL_REQUESTED',
        callId: 'second',
        toolName: 'propose_change',
      };
      expect(
        write.inputSchema.safeParse({ ...candidate, tenantId: 'attacker' })
          .success,
      ).toBe(false);
      yield { type: 'COMPLETED' };
    });
    const events = await collect(
      await new AiOrchestrator(
        ledger,
        conversations,
        provider,
        registryWith([]),
        proposals,
        knownTarget,
      ).streamTurn(context, { content: 'note' }, new AbortController().signal),
    );
    expect(proposals.completeWithBatch.mock.calls).toHaveLength(0);
    expect(events.map((event) => event.event)).not.toContain('proposal.ready');
  });
  it('rejects actor overrides at the provider schema without persisting a proposal', async () => {
    const conversations = conversationMock();
    const proposals = proposalMock();
    const provider = providerWith(function* (_signal, tools) {
      const write = tools.find((tool) => tool.name === 'propose_change')!;
      expect(
        write.inputSchema.safeParse({ ...candidate, tenantId: 'attacker' })
          .success,
      ).toBe(false);
      yield { type: 'COMPLETED' };
    });
    const events = await collect(
      await new AiOrchestrator(
        ledger,
        conversations,
        provider,
        registryWith([]),
        proposals,
        knownTarget,
      ).streamTurn(context, { content: 'note' }, new AbortController().signal),
    );
    expect(proposals.completeWithBatch.mock.calls).toHaveLength(0);
    expect(events.map((event) => event.event)).not.toContain('proposal.ready');
  });
  it('discards a candidate if the provider fails after calling the tool', async () => {
    const conversations = conversationMock();
    const proposals = proposalMock();
    const provider = providerWith(async function* (_signal, tools) {
      await tools
        .find((tool) => tool.name === 'propose_change')!
        .execute(candidate, 'first');
      yield { type: 'FAILED', code: 'AI_PROVIDER_UNAVAILABLE' };
    });
    const events = await collect(
      await new AiOrchestrator(
        ledger,
        conversations,
        provider,
        registryWith([]),
        proposals,
        knownTarget,
      ).streamTurn(context, { content: 'note' }, new AbortController().signal),
    );
    expect(proposals.completeWithBatch.mock.calls).toHaveLength(0);
    expect(events.map((event) => event.event)).not.toContain('proposal.ready');
  });
  it('fails separately when proposal persistence rejects without emitting ready or completing the turn', async () => {
    const conversations = conversationMock();
    const proposals = proposalMock();
    proposals.completeWithBatch.mockRejectedValue(
      new Error('raw database details'),
    );
    const provider = providerWith(async function* (_signal, tools) {
      await tools
        .find((tool) => tool.name === 'propose_change')!
        .execute(candidate, 'first');
      yield { type: 'COMPLETED' };
    });
    const events = await collect(
      await new AiOrchestrator(
        ledger,
        conversations,
        provider,
        registryWith([]),
        proposals,
        knownTarget,
      ).streamTurn(context, { content: 'note' }, new AbortController().signal),
    );
    expect(conversations.finalizeAssistant.mock.calls).toContainEqual([
      context,
      begun.turnId,
      expect.objectContaining({ status: 'FAILED' }),
    ]);
    expect(events.map((event) => event.event)).not.toContain('proposal.ready');
    expect(events.map((event) => event.event)).not.toContain('turn.completed');
    expect(JSON.stringify(events)).not.toContain('raw database details');
  });
});

describe('AiOrchestrator.streamTurn', () => {
  it('streams a text reset and saves only the final answer while keeping prior tool summaries', async () => {
    const conversations = conversationMock();
    const provider = providerWith([
      { type: 'TEXT_DELTA', text: 'Checking records' },
      {
        type: 'TOOL_CALL_FAILED',
        callId: 'earlier-tool',
        toolName: 'search_records',
        code: 'INVALID_TOOL_ARGUMENT',
        startedAt: '2026-10-15T00:00:00.000Z',
        durationMs: 1,
      },
      { type: 'TEXT_RESET' },
      { type: 'TEXT_DELTA', text: '合计 ' },
      { type: 'TEXT_DELTA', text: '255000 元' },
      { type: 'COMPLETED' },
    ]);
    const events = await collect(
      await new AiOrchestrator(
        ledger,
        conversations,
        provider,
        registryWith([]),
      ).streamTurn(
        context,
        { content: begun.user.content },
        new AbortController().signal,
      ),
    );
    expect(events).toContainEqual({ event: 'assistant.reset', data: {} });
    expect(
      events
        .filter((event) => event.event === 'assistant.delta')
        .map((event) => event.data),
    ).toEqual([
      { text: 'Checking records' },
      { text: '合计 ' },
      { text: '255000 元' },
    ]);
    expect(conversations.finalizeAssistant.mock.calls).toContainEqual([
      context,
      begun.turnId,
      expect.objectContaining({
        content: '合计 255000 元',
        toolSummary: [
          expect.objectContaining({ callId: 'earlier-tool', status: 'FAILED' }),
        ],
      }),
    ]);
  });

  it('emits and persists an SDK input failure even when the domain wrapper never ran', async () => {
    const conversations = conversationMock();
    const provider = providerWith([
      {
        type: 'TOOL_CALL_FAILED',
        callId: 'invalid-sdk',
        toolName: 'search_records',
        code: 'INVALID_TOOL_ARGUMENT',
        startedAt: '2026-10-15T00:00:00.000Z',
        durationMs: 4,
      },
      { type: 'TEXT_DELTA', text: '查询条件无效，请重试' },
      { type: 'COMPLETED' },
    ]);
    const events = await collect(
      await new AiOrchestrator(
        ledger,
        conversations,
        provider,
        registryWith([]),
      ).streamTurn(
        context,
        { content: begun.user.content },
        new AbortController().signal,
      ),
    );
    expect(events).toContainEqual({
      event: 'tool.failed',
      data: expect.objectContaining({
        callId: 'invalid-sdk',
        status: 'FAILED',
        errorCode: 'INVALID_TOOL_ARGUMENT',
        durationMs: 4,
      }) as jest.AsymmetricMatcher,
    });
    expect(conversations.finalizeAssistant.mock.calls).toContainEqual([
      context,
      begun.turnId,
      expect.objectContaining({
        status: 'COMPLETED',
        toolSummary: [expect.objectContaining({ status: 'FAILED' })],
      }),
    ]);
  });

  it('calls beginTurn first, then streams public events, then finalizes in a separate call', async () => {
    const conversations = conversationMock();
    const order: string[] = [];
    conversations.beginTurn.mockImplementation(() => {
      order.push('beginTurn');
      return Promise.resolve(begun);
    });
    conversations.finalizeAssistant.mockImplementation(() => {
      order.push('finalizeAssistant');
      return Promise.resolve();
    });
    const provider = providerWith(function* () {
      order.push('provider');
      expect(conversations.finalizeAssistant.mock.calls).toHaveLength(0);
      yield { type: 'TEXT_DELTA', text: '测试回答' };
      yield { type: 'USAGE', inputTokens: 3, outputTokens: 2 };
      yield { type: 'COMPLETED' };
    });
    const orchestrator = new AiOrchestrator(
      ledger,
      conversations,
      provider,
      registryWith([]),
    );
    const events = await collect(
      await orchestrator.streamTurn(
        context,
        { content: '帮我看看本月商机' },
        new AbortController().signal,
      ),
    );
    expect(conversations.beginTurn.mock.calls).toHaveLength(1);
    expect(conversations.beginTurn.mock.invocationCallOrder[0]).toBeLessThan(
      conversations.finalizeAssistant.mock.invocationCallOrder[0],
    );
    expect(order).toEqual(['beginTurn', 'provider', 'finalizeAssistant']);
    expect(events.map((event) => event.event)).toEqual([
      'conversation.ready',
      'turn.started',
      'assistant.delta',
      'turn.completed',
    ]);
    expect(events[0]).toEqual({
      event: 'conversation.ready',
      data: { conversationId: 'conv-1', title: '帮我看看', turnId: 'turn-1' },
    });
    expect(events.at(-1)).toEqual({
      event: 'turn.completed',
      data: {
        turnId: 'turn-1',
        messageId: 'asst-msg',
        durationMs: expect.any(Number) as jest.AsymmetricMatcher,
      },
    });
    expect(JSON.stringify(events)).not.toContain('must-not-leak');
    expect(conversations.finalizeAssistant.mock.calls).toContainEqual([
      context,
      'turn-1',
      expect.objectContaining({
        status: 'COMPLETED',
        content: '测试回答',
        usage: expect.objectContaining({
          inputTokens: 3,
          outputTokens: 2,
          toolCalls: 0,
          latencyMs: expect.any(Number) as jest.AsymmetricMatcher,
        }) as jest.AsymmetricMatcher,
        toolSummary: [],
        sourceSummary: [],
        providerKey: 'fake',
        modelKey: 'fake-model',
      }),
    ]);
    expect(conversations.contextMessages.mock.calls).toContainEqual([
      context,
      'conv-1',
    ]);
    expect(AI_SYSTEM_PROMPT).toMatch(/untrusted business content/i);
    expect(AI_SYSTEM_PROMPT).toMatch(/provided read tools/);
    expect(AI_SYSTEM_PROMPT).toMatch(/may be incomplete/);
    expect(AI_SYSTEM_PROMPT).toMatch(/hidden or unavailable/);
    expect(AI_SYSTEM_PROMPT).toMatch(
      /Assigning or transferring a follow-up.*unsupported/i,
    );
    expect(AI_SYSTEM_PROMPT).toMatch(/不能默认为当前执行人/);
    expect(AI_SYSTEM_PROMPT).toMatch(/Do not restate those fields or values/);
    expect(AI_SYSTEM_PROMPT).toMatch(/user's language/);
  });

  it('persists official openai providerKey when the adapter has no compatible baseURL', async () => {
    const conversations = conversationMock();
    const provider: AiProvider = {
      ...providerWith([
        { type: 'TEXT_DELTA', text: '官方路径' },
        { type: 'COMPLETED' },
      ]),
      providerKey: 'openai',
      modelKey: 'gpt-4.1-mini',
    };
    const orchestrator = new AiOrchestrator(
      ledger,
      conversations,
      provider,
      registryWith([]),
    );
    const events = await collect(
      await orchestrator.streamTurn(
        context,
        { content: '帮我看看本月商机' },
        new AbortController().signal,
      ),
    );
    expect(conversations.finalizeAssistant.mock.calls).toContainEqual([
      context,
      'turn-1',
      expect.objectContaining({
        providerKey: 'openai',
        modelKey: 'gpt-4.1-mini',
      }),
    ]);
    expect(JSON.stringify(events)).not.toContain('providerKey');
    expect(JSON.stringify(events)).not.toContain('gpt-4.1-mini');
  });

  it('persists openai-compatible providerKey for a compatible endpoint without leaking the URL', async () => {
    const conversations = conversationMock();
    const provider: AiProvider = {
      ...providerWith([
        { type: 'TEXT_DELTA', text: '兼容路径' },
        { type: 'COMPLETED' },
      ]),
      providerKey: 'openai-compatible',
      modelKey: 'deepseek-flash',
    };
    const orchestrator = new AiOrchestrator(
      ledger,
      conversations,
      provider,
      registryWith([]),
    );
    const events = await collect(
      await orchestrator.streamTurn(
        context,
        { content: '帮我看看本月商机' },
        new AbortController().signal,
      ),
    );
    expect(conversations.finalizeAssistant.mock.calls).toContainEqual([
      context,
      'turn-1',
      expect.objectContaining({
        providerKey: 'openai-compatible',
        modelKey: 'deepseek-flash',
      }),
    ]);
    const serialized = JSON.stringify(events);
    expect(serialized).not.toContain('openai-compatible');
    expect(serialized).not.toContain('deepseek-flash');
    expect(serialized).not.toContain('baseURL');
    expect(serialized).not.toContain('micuapi');
  });

  it('persists CANCELLED with partial text on abort', async () => {
    const conversations = conversationMock();
    const abort = new AbortController();
    const provider = providerWith(function* (signal) {
      yield { type: 'TEXT_DELTA', text: '半' };
      abort.abort();
      if (signal.aborted) return;
      yield { type: 'COMPLETED' };
    });
    const orchestrator = new AiOrchestrator(
      ledger,
      conversations,
      provider,
      registryWith([]),
    );
    const events = await collect(
      await orchestrator.streamTurn(context, { content: '停' }, abort.signal),
    );
    expect(conversations.finalizeAssistant.mock.calls).toContainEqual([
      context,
      'turn-1',
      expect.objectContaining({ status: 'CANCELLED', content: '半' }),
    ]);
    expect(events.map((event) => event.event)).toContain('turn.cancelled');
    expect(events.find((event) => event.event === 'turn.cancelled')).toEqual({
      event: 'turn.cancelled',
      data: {
        turnId: 'turn-1',
        messageId: 'asst-msg',
        durationMs: expect.any(Number) as jest.AsymmetricMatcher,
      },
    });
  });

  it('persists FAILED with a public code, never a raw provider error string', async () => {
    const conversations = conversationMock();
    const provider = providerWith([
      { type: 'FAILED', code: 'AI_PROVIDER_TIMEOUT' },
    ]);
    const orchestrator = new AiOrchestrator(
      ledger,
      conversations,
      provider,
      registryWith([]),
    );
    const events = await collect(
      await orchestrator.streamTurn(
        context,
        { content: '问' },
        new AbortController().signal,
      ),
    );
    expect(conversations.finalizeAssistant.mock.calls).toContainEqual([
      context,
      'turn-1',
      expect.objectContaining({
        status: 'FAILED',
        errorCode: 'AI_PROVIDER_TIMEOUT',
      }),
    ]);
    expect(events.find((event) => event.event === 'turn.failed')).toEqual({
      event: 'turn.failed',
      data: {
        turnId: 'turn-1',
        code: 'AI_PROVIDER_TIMEOUT',
        messageId: 'asst-msg',
        durationMs: expect.any(Number) as jest.AsymmetricMatcher,
      },
    });
    expect(JSON.stringify(events)).not.toMatch(/ECONNRESET|sk-|stack/i);
  });

  it('times out a hung provider as FAILED AI_PROVIDER_TIMEOUT, not CANCELLED', async () => {
    const previous = process.env.AI_TIMEOUT_MS;
    process.env.AI_TIMEOUT_MS = '20';
    const conversations = conversationMock();
    const provider = providerWith(
      (signal) =>
        new Promise<void>((resolve) => {
          if (signal.aborted) resolve();
          else
            signal.addEventListener('abort', () => resolve(), { once: true });
        }),
    );
    const orchestrator = new AiOrchestrator(
      ledger,
      conversations,
      provider,
      registryWith([]),
    );
    try {
      const events = await collect(
        await orchestrator.streamTurn(
          context,
          { content: '挂起' },
          new AbortController().signal,
        ),
      );
      expect(conversations.finalizeAssistant.mock.calls).toContainEqual([
        context,
        'turn-1',
        expect.objectContaining({
          status: 'FAILED',
          errorCode: 'AI_PROVIDER_TIMEOUT',
        }),
      ]);
      expect(events.find((event) => event.event === 'turn.failed')).toEqual({
        event: 'turn.failed',
        data: {
          turnId: 'turn-1',
          code: 'AI_PROVIDER_TIMEOUT',
          messageId: 'asst-msg',
          durationMs: expect.any(Number) as jest.AsymmetricMatcher,
        },
      });
      expect(events.map((event) => event.event)).not.toContain(
        'turn.cancelled',
      );
    } finally {
      if (previous === undefined) delete process.env.AI_TIMEOUT_MS;
      else process.env.AI_TIMEOUT_MS = previous;
    }
  });

  it('finalizes FAILED AI_TURN_FAILED when contextMessages() throws after beginTurn', async () => {
    const conversations = conversationMock();
    conversations.contextMessages.mockRejectedValue(
      new Error('db unavailable'),
    );
    const provider = providerWith([{ type: 'COMPLETED' }]);
    const orchestrator = new AiOrchestrator(
      ledger,
      conversations,
      provider,
      registryWith([]),
    );
    const events = await collect(
      await orchestrator.streamTurn(
        context,
        { content: '问' },
        new AbortController().signal,
      ),
    );
    expect(conversations.finalizeAssistant.mock.calls).toContainEqual([
      context,
      'turn-1',
      expect.objectContaining({
        status: 'FAILED',
        errorCode: 'AI_TURN_FAILED',
      }),
    ]);
    expect(events.find((event) => event.event === 'turn.failed')).toEqual({
      event: 'turn.failed',
      data: {
        turnId: 'turn-1',
        code: 'AI_TURN_FAILED',
        messageId: 'asst-msg',
        durationMs: expect.any(Number) as jest.AsymmetricMatcher,
      },
    });
    expect(JSON.stringify(events)).not.toMatch(/db unavailable|stack/i);
  });

  it('emits safe tool activity and sources, then persists summaries without raw values', async () => {
    const conversations = conversationMock();
    const provider = providerWith(async function* (_signal, tools) {
      yield {
        type: 'TOOL_CALL_REQUESTED',
        callId: 'call-1',
        toolName: 'search_records',
      };
      await tools[0].execute({ objectCode: 'leads', limit: 20 }, 'call-1');
      yield { type: 'TEXT_DELTA', text: '有 1 条线索' };
      yield { type: 'USAGE', inputTokens: 4, outputTokens: 6 };
      yield { type: 'COMPLETED' };
    });
    const orchestrator = new AiOrchestrator(
      ledger,
      conversations,
      provider,
      registryWith([
        searchTool(() =>
          Promise.resolve({
            items: [
              {
                id: 'rec-1',
                title: '自己的线索',
                values: { name: '自己的线索', secret: '内部备注' },
              },
            ],
            total: 1,
          }),
        ),
      ]),
    );
    const events = await collect(
      await orchestrator.streamTurn(
        context,
        { content: 'critical:search-own-leads' },
        new AbortController().signal,
      ),
    );
    // Provider deltas and the public tool queue race; preserve ordering within each channel.
    expect(
      events
        .filter((event) => event.event !== 'assistant.delta')
        .map((event) => event.event),
    ).toEqual([
      'conversation.ready',
      'turn.started',
      'tool.started',
      'sources.updated',
      'tool.completed',
      'turn.completed',
    ]);
    expect(events).toContainEqual({
      event: 'assistant.delta',
      data: { text: '有 1 条线索' },
    });
    expect(
      events.find((event) => event.event === 'tool.started')?.data,
    ).toEqual({
      callId: 'call-1',
      toolName: 'search_records',
      displayName: '查询leads记录',
      status: 'RUNNING',
      startedAt: expect.any(String) as jest.AsymmetricMatcher,
    });
    expect(JSON.stringify(events)).not.toContain('内部备注');
    expect(JSON.stringify(events)).not.toContain('"values"');
    expect(conversations.finalizeAssistant.mock.calls).toContainEqual([
      context,
      'turn-1',
      expect.objectContaining({
        status: 'COMPLETED',
        content: '有 1 条线索',
        usage: expect.objectContaining({
          toolCalls: 1,
        }) as jest.AsymmetricMatcher,
        toolSummary: [
          expect.objectContaining({
            callId: 'call-1',
            toolName: 'search_records',
            status: 'COMPLETED',
          }),
        ],
        sourceSummary: [
          expect.objectContaining({
            kind: 'RECORDS',
            objectCode: 'leads',
            count: 1,
          }),
        ],
      }),
    ]);
  });

  it('still answers after a partial tool failure and records the failed summary', async () => {
    const conversations = conversationMock();
    const provider = providerWith(async function* (_signal, tools) {
      const result = await tools[0].execute(
        { objectCode: 'leads' },
        'call-fail',
      );
      expect(result).toEqual({ unavailable: true, code: 'DATA_UNAVAILABLE' });
      yield { type: 'TEXT_DELTA', text: '部分数据暂不可用。' };
      yield { type: 'COMPLETED' };
    });
    const orchestrator = new AiOrchestrator(
      ledger,
      conversations,
      provider,
      registryWith([searchTool(() => Promise.reject(new Error('db down')))]),
    );
    const events = await collect(
      await orchestrator.streamTurn(
        context,
        { content: '问' },
        new AbortController().signal,
      ),
    );
    expect(events.map((event) => event.event)).toContain('tool.failed');
    expect(events.map((event) => event.event)).toContain('turn.completed');
    expect(JSON.stringify(events)).not.toContain('db down');
    expect(conversations.finalizeAssistant.mock.calls).toContainEqual([
      context,
      'turn-1',
      expect.objectContaining({
        status: 'COMPLETED',
        toolSummary: [
          expect.objectContaining({ status: 'FAILED', callId: 'call-fail' }),
        ],
      }),
    ]);
  });

  it('permits a seventh sequential tool without sending raw results', async () => {
    const conversations = conversationMock();
    const results: unknown[] = [];
    const provider = providerWith(async function* (_signal, tools) {
      for (let index = 0; index < 7; index += 1) {
        results.push(
          await tools[0].execute({ objectCode: 'leads' }, `seq-${index}`),
        );
      }
      yield { type: 'TEXT_DELTA', text: '已完成查询。' };
      yield { type: 'COMPLETED' };
    });
    const orchestrator = new AiOrchestrator(
      ledger,
      conversations,
      provider,
      registryWith([
        searchTool(() =>
          Promise.resolve({
            items: [{ id: '1', values: { secret: 'x' } }],
          }),
        ),
      ]),
    );
    const events = await collect(
      await orchestrator.streamTurn(
        context,
        { content: '继续查询' },
        new AbortController().signal,
      ),
    );
    expect(results[5]).toEqual({
      items: [{ id: '1', values: { secret: 'x' } }],
    });
    expect(results[6]).toEqual(results[5]);
    expect(
      events.filter((event) => event.event === 'tool.completed'),
    ).toHaveLength(7);
    expect(JSON.stringify(events)).not.toContain('secret');
    expect(events.map((event) => event.event)).toContain('turn.completed');
  });

  it('permits a fourth concurrent tool without sending raw results', async () => {
    const conversations = conversationMock();
    const provider = providerWith(async function* (_signal, tools) {
      const settled = await Promise.all([
        tools[0].execute({ objectCode: 'leads' }, 'p1'),
        tools[0].execute({ objectCode: 'leads' }, 'p2'),
        tools[0].execute({ objectCode: 'leads' }, 'p3'),
        tools[0].execute({ objectCode: 'leads' }, 'p4'),
      ]);
      expect(
        settled.filter(
          (item) => item && typeof item === 'object' && 'unavailable' in item,
        ),
      ).toHaveLength(0);
      yield { type: 'TEXT_DELTA', text: '四个查询均已完成。' };
      yield { type: 'COMPLETED' };
    });
    const orchestrator = new AiOrchestrator(
      ledger,
      conversations,
      provider,
      registryWith([
        searchTool(
          () =>
            new Promise((resolve) => {
              setTimeout(
                () =>
                  resolve({ items: [{ id: '1', values: { secret: 'x' } }] }),
                20,
              );
            }),
        ),
      ]),
    );
    const events = await collect(
      await orchestrator.streamTurn(
        context,
        { content: '并行' },
        new AbortController().signal,
      ),
    );
    expect(
      events.filter((event) => event.event === 'tool.started'),
    ).toHaveLength(4);
    expect(JSON.stringify(events)).not.toContain('secret');
  });

  it('yields tool.started before a deferred domain tool resolves', async () => {
    const conversations = conversationMock();
    let resolveDomain!: (value: unknown) => void;
    const domain = new Promise((resolve) => {
      resolveDomain = resolve;
    });
    const seen: string[] = [];
    const provider = providerWith(async function* (_signal, tools) {
      const pending = tools[0].execute({ objectCode: 'leads' }, 'live-1');
      await new Promise((resolve) => setImmediate(resolve));
      resolveDomain({ items: [{ id: '1', title: '自己的线索' }], total: 1 });
      await pending;
      yield { type: 'TEXT_DELTA', text: '查完了。' };
      yield { type: 'COMPLETED' };
    });
    const orchestrator = new AiOrchestrator(
      ledger,
      conversations,
      provider,
      registryWith([searchTool(() => domain)]),
    );
    const stream = await orchestrator.streamTurn(
      context,
      { content: '实时' },
      new AbortController().signal,
    );
    for await (const event of stream) {
      seen.push(event.event);
      if (event.event === 'tool.started') {
        expect(seen).not.toContain('tool.completed');
        expect(seen).not.toContain('sources.updated');
      }
    }
    const startedAt = seen.indexOf('tool.started');
    const completedAt = seen.indexOf('tool.completed');
    expect(startedAt).toBeGreaterThanOrEqual(0);
    expect(completedAt).toBeGreaterThan(startedAt);
    expect(seen.indexOf('sources.updated')).toBeGreaterThan(startedAt);
  });

  it('finalizes AI_PROVIDER_TIMEOUT while an in-flight tool is still pending', async () => {
    const previous = process.env.AI_TIMEOUT_MS;
    process.env.AI_TIMEOUT_MS = '20';
    const conversations = conversationMock();
    let resolveDomain!: (value: unknown) => void;
    const domain = new Promise((resolve) => {
      resolveDomain = resolve;
    });
    const execute = jest.fn(() => domain);
    const provider = providerWith(async (signal, tools) => {
      const hanging = tools[0].execute({ objectCode: 'leads' }, 'hang-1');
      await new Promise<void>((resolve) => {
        if (signal.aborted) {
          resolve();
          return;
        }
        signal.addEventListener('abort', () => resolve(), { once: true });
      });
      void hanging;
    });
    const orchestrator = new AiOrchestrator(
      ledger,
      conversations,
      provider,
      registryWith([searchTool(execute)]),
    );
    try {
      const events = await collect(
        await orchestrator.streamTurn(
          context,
          { content: '卡住' },
          new AbortController().signal,
        ),
      );
      expect(conversations.finalizeAssistant.mock.calls).toContainEqual([
        context,
        'turn-1',
        expect.objectContaining({
          status: 'FAILED',
          errorCode: 'AI_PROVIDER_TIMEOUT',
        }),
      ]);
      expect(events.find((event) => event.event === 'turn.failed')).toEqual({
        event: 'turn.failed',
        data: {
          turnId: 'turn-1',
          code: 'AI_PROVIDER_TIMEOUT',
          messageId: 'asst-msg',
          durationMs: expect.any(Number) as jest.AsymmetricMatcher,
        },
      });
      expect(events.map((event) => event.event)).toContain('tool.started');
      expect(events.map((event) => event.event)).toContain('tool.failed');
      expect(events.map((event) => event.event)).not.toContain(
        'tool.completed',
      );
      const after = events.length;
      resolveDomain({ items: [{ id: 'late' }], total: 1 });
      await Promise.resolve();
      expect(events).toHaveLength(after);
    } finally {
      if (previous === undefined) delete process.env.AI_TIMEOUT_MS;
      else process.env.AI_TIMEOUT_MS = previous;
    }
  });

  it('does not start new tools after abort', async () => {
    const conversations = conversationMock();
    const abort = new AbortController();
    const execute = jest.fn(() => Promise.resolve({ items: [] }));
    const provider = providerWith(async function* (signal, tools) {
      yield { type: 'TEXT_DELTA', text: '半' };
      abort.abort();
      await tools[0].execute({ objectCode: 'leads' }, 'after-abort');
      if (signal.aborted) return;
      yield { type: 'COMPLETED' };
    });
    const orchestrator = new AiOrchestrator(
      ledger,
      conversations,
      provider,
      registryWith([searchTool(execute)]),
    );
    const events = await collect(
      await orchestrator.streamTurn(context, { content: '停' }, abort.signal),
    );
    expect(execute).not.toHaveBeenCalled();
    expect(events.map((event) => event.event)).not.toContain('tool.started');
    expect(conversations.finalizeAssistant.mock.calls).toContainEqual([
      context,
      'turn-1',
      expect.objectContaining({ status: 'CANCELLED', content: '半' }),
    ]);
  });

  it('keeps a valid in-flight tool after an unmatched tool.failed from invalid args', async () => {
    const conversations = conversationMock();
    const abort = new AbortController();
    const hanging = new Promise(() => undefined);
    const provider = providerWith(async (signal, tools) => {
      await tools[0].execute(
        { objectCode: 'leads', tenantId: 'other-tenant' },
        'invalid-call',
      );
      const pending = tools[0].execute({ objectCode: 'leads' }, 'valid-call');
      await new Promise((resolve) => setImmediate(resolve));
      abort.abort();
      await new Promise<void>((resolve) => {
        if (signal.aborted) {
          resolve();
          return;
        }
        signal.addEventListener('abort', () => resolve(), { once: true });
      });
      void pending;
    });
    const orchestrator = new AiOrchestrator(ledger, conversations, provider, {
      forActor(_context: TenantContext, callbacks: AiToolCallbacks) {
        const delayed: AiToolCallbacks = {
          ...callbacks,
          emit(event) {
            if (
              event.event !== 'tool.failed' ||
              event.data.callId !== 'valid-call'
            ) {
              callbacks.emit(event);
              return;
            }
            void (async () => {
              for (let index = 0; index < 5; index += 1) {
                await Promise.resolve();
              }
              callbacks.emit(event);
            })();
          },
        };
        return [
          wrapAiReadTool(
            {
              name: 'search_records',
              description: 'search',
              inputSchema: z
                .object({
                  objectCode: z.string().min(1).max(64),
                  limit: z.number().int().min(1).max(20).default(10),
                })
                .strict(),
              execute: () => hanging,
            },
            delayed,
          ),
        ];
      },
      names: () => ['search_records'],
    } as unknown as AiToolRegistry);
    const events = await collect(
      await orchestrator.streamTurn(
        context,
        { content: 'unmatched failed' },
        abort.signal,
      ),
    );
    const toolEvents = events.filter(
      (
        event,
      ): event is Extract<
        AiPublicStreamEvent,
        { event: 'tool.started' | 'tool.failed' | 'tool.completed' }
      > =>
        event.event === 'tool.started' ||
        event.event === 'tool.failed' ||
        event.event === 'tool.completed',
    );
    expect(
      toolEvents.map((event) => `${event.event}:${event.data.callId}`),
    ).toEqual([
      'tool.failed:invalid-call',
      'tool.started:valid-call',
      'tool.failed:valid-call',
    ]);
    expect(events.map((event) => event.event)).not.toContain('tool.completed');
  });

  it('still yields a delayed tool.failed after abort without a two-microtask drain', async () => {
    const conversations = conversationMock();
    const abort = new AbortController();
    const hanging = new Promise(() => undefined);
    const provider = providerWith(async (signal, tools) => {
      const pending = tools[0].execute({ objectCode: 'leads' }, 'late-fail');
      await new Promise((resolve) => setImmediate(resolve));
      abort.abort();
      await new Promise<void>((resolve) => {
        if (signal.aborted) {
          resolve();
          return;
        }
        signal.addEventListener('abort', () => resolve(), { once: true });
      });
      void pending;
    });
    const orchestrator = new AiOrchestrator(ledger, conversations, provider, {
      forActor(_context: TenantContext, callbacks: AiToolCallbacks) {
        const delayed: AiToolCallbacks = {
          ...callbacks,
          emit(event) {
            if (event.event !== 'tool.failed') {
              callbacks.emit(event);
              return;
            }
            void (async () => {
              for (let index = 0; index < 5; index += 1) {
                await Promise.resolve();
              }
              callbacks.emit(event);
            })();
          },
        };
        return [
          wrapAiReadTool(
            searchTool(() => hanging),
            delayed,
          ),
        ];
      },
      names: () => ['search_records'],
    } as unknown as AiToolRegistry);
    const events = await collect(
      await orchestrator.streamTurn(
        context,
        { content: '延迟失败' },
        abort.signal,
      ),
    );
    expect(events.map((event) => event.event)).toContain('tool.started');
    expect(events.map((event) => event.event)).toContain('tool.failed');
    expect(
      events.filter((event) => event.event === 'tool.started'),
    ).toHaveLength(1);
    expect(
      events.filter((event) => event.event === 'tool.failed'),
    ).toHaveLength(1);
    expect(events.map((event) => event.event)).not.toContain('tool.completed');
  });

  it('fails every in-flight parallel tool after abort', async () => {
    const conversations = conversationMock();
    const abort = new AbortController();
    const hanging = new Promise(() => undefined);
    const provider = providerWith(async (signal, tools) => {
      const pending = Promise.all([
        tools[0].execute({ objectCode: 'leads' }, 'p1'),
        tools[0].execute({ objectCode: 'leads' }, 'p2'),
        tools[0].execute({ objectCode: 'leads' }, 'p3'),
      ]);
      await new Promise((resolve) => setImmediate(resolve));
      abort.abort();
      await new Promise<void>((resolve) => {
        if (signal.aborted) {
          resolve();
          return;
        }
        signal.addEventListener('abort', () => resolve(), { once: true });
      });
      void pending;
    });
    const orchestrator = new AiOrchestrator(
      ledger,
      conversations,
      provider,
      registryWith([searchTool(() => hanging)]),
    );
    const events = await collect(
      await orchestrator.streamTurn(context, { content: '三路' }, abort.signal),
    );
    expect(
      events.filter((event) => event.event === 'tool.started'),
    ).toHaveLength(3);
    expect(
      events.filter((event) => event.event === 'tool.failed'),
    ).toHaveLength(3);
    expect(events.map((event) => event.event)).not.toContain('tool.completed');
    expect(
      events
        .filter((event) => event.event === 'tool.failed')
        .map((event) => event.data.callId)
        .sort(),
    ).toEqual(['p1', 'p2', 'p3']);
  });

  it('registers one abort listener while merging many provider deltas', async () => {
    const queue = new AiPublicEventQueue();
    const abort = new AbortController();
    const addEventListener = jest.spyOn(abort.signal, 'addEventListener');
    function* source() {
      for (let index = 0; index < 100; index += 1) {
        yield { type: 'TEXT_DELTA' as const, text: 'x' };
      }
      yield { type: 'COMPLETED' as const };
    }
    const items: unknown[] = [];
    for await (const item of mergeProviderAndPublicEvents(
      ReadableStream.from(source()),
      queue,
      abort.signal,
    )) {
      items.push(item);
    }
    expect(
      addEventListener.mock.calls.filter((call) => call[0] === 'abort'),
    ).toHaveLength(1);
    expect(
      items.filter(
        (item) =>
          typeof item === 'object' &&
          item !== null &&
          'kind' in item &&
          item.kind === 'provider',
      ),
    ).toHaveLength(101);
  });
});

describe('AiOrchestrator company time context', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  function fixture(timezone: string | null) {
    const tenant = { findUnique: jest.fn().mockResolvedValue({ timezone }) };
    const withTenant = jest.fn(
      (
        _context: TenantContext,
        run: Parameters<DatabaseContextRunner['withTenant']>[1],
      ) => run({ tenant } as never),
    );
    const repository = new ConversationRepository({
      withTenant,
    } as unknown as DatabaseContextRunner);
    const conversations = new ConversationService(repository);
    jest.spyOn(conversations, 'beginTurn').mockResolvedValue(begun);
    jest.spyOn(conversations, 'retryTurn').mockResolvedValue(begun);
    jest.spyOn(conversations, 'contextMessages').mockResolvedValue([]);
    const finalize = jest
      .spyOn(conversations, 'finalizeAssistant')
      .mockResolvedValue(undefined);
    const inputs: Parameters<AiProvider['streamTurn']>[0][] = [];
    const provider: AiProvider = {
      providerKey: 'fake',
      modelKey: 'fake',
      streamTurn(input) {
        inputs.push(input);
        return providerWith([{ type: 'COMPLETED' }]).streamTurn(input);
      },
    };
    const orchestrator = new AiOrchestrator(
      ledger,
      conversations,
      provider,
      registryWith([]),
    );
    return { orchestrator, inputs, tenant, withTenant, finalize };
  }

  it.each([
    [
      'Asia/Shanghai',
      '2026-09-17T02:00:00.123Z',
      '2026-09-17T10:00:00.123+08:00',
    ],
    [
      'Asia/Shanghai',
      '2026-09-17T16:30:00.000Z',
      '2026-09-18T00:30:00.000+08:00',
    ],
    [
      'America/New_York',
      '2026-07-01T02:00:00.000Z',
      '2026-06-30T22:00:00.000-04:00',
    ],
    [
      'America/New_York',
      '2026-01-01T02:00:00.000Z',
      '2025-12-31T21:00:00.000-05:00',
    ],
    [
      'Asia/Kathmandu',
      '2026-01-01T00:00:00.000Z',
      '2026-01-01T05:45:00.000+05:45',
    ],
  ])(
    'sends trusted %s calendar time at %s to the provider',
    async (timezone, instant, localTime) => {
      jest.setSystemTime(new Date(instant));
      const { orchestrator, inputs, tenant, withTenant } = fixture(timezone);
      const events = await collect(
        await orchestrator.streamTurn(
          context,
          { content: '今天几点' },
          new AbortController().signal,
        ),
      );

      expect(events.map((event) => event.event)).toContain('turn.completed');
      expect(inputs).toHaveLength(1);
      expect(inputs[0].system).toContain(`"timezone":"${timezone}"`);
      expect(inputs[0].system).toContain(
        `"currentDate":"${localTime.slice(0, 10)}"`,
      );
      expect(inputs[0].system).toContain(`"currentDateTime":"${localTime}"`);
      expect(inputs[0].system).toContain(`"currentInstant":"${instant}"`);
      expect(withTenant).toHaveBeenCalledWith(context, expect.any(Function));
      expect(tenant.findUnique).toHaveBeenCalledWith({
        where: { id: context.tenantId },
        select: { timezone: true },
      });
      expect(
        inputs[0].messages.some((message) =>
          message.content.includes(localTime),
        ),
      ).toBe(false);
    },
  );

  it('refreshes company date and timezone for a later turn and retry', async () => {
    const { orchestrator, inputs, tenant } = fixture('Asia/Shanghai');
    jest.setSystemTime(new Date('2026-09-17T15:59:00.000Z'));
    await collect(
      await orchestrator.streamTurn(
        context,
        { content: '今天' },
        new AbortController().signal,
      ),
    );
    jest.setSystemTime(new Date('2026-09-17T16:01:00.000Z'));
    await collect(
      await orchestrator.streamTurn(
        context,
        { content: '现在' },
        new AbortController().signal,
      ),
    );
    tenant.findUnique.mockResolvedValue({ timezone: 'America/New_York' });
    await collect(
      await orchestrator.retryTurn(
        context,
        'turn-1',
        new AbortController().signal,
      ),
    );

    expect(inputs.map((input) => input.system)).toEqual([
      expect.stringContaining('2026-09-17T23:59:00.000+08:00'),
      expect.stringContaining('2026-09-18T00:01:00.000+08:00'),
      expect.stringContaining('2026-09-17T12:01:00.000-04:00'),
    ]);
  });

  it.each([null, '', 'Not/A_Timezone'])(
    'fails closed for unusable company timezone %s',
    async (timezone) => {
      const { orchestrator, inputs, finalize } = fixture(timezone);
      const events = await collect(
        await orchestrator.streamTurn(
          context,
          { content: '今天的跟进' },
          new AbortController().signal,
        ),
      );

      expect(inputs).toHaveLength(0);
      expect(events.map((event) => event.event)).toContain('turn.failed');
      expect(finalize).toHaveBeenCalledWith(
        context,
        'turn-1',
        expect.objectContaining({
          status: 'FAILED',
          errorCode: 'AI_TURN_FAILED',
        }),
      );
    },
  );
});

describe('assistant package changes', () => {
  it('offers only entitled tools and returns an admitted step rejection in the SSE stream', async () => {
    const conversation = conversationMock();
    const seen: string[] = [];
    const provider = providerWith(function* (_signal, tools) {
      seen.push(...tools.map((tool) => tool.name));
      yield {
        type: 'FAILED',
        code: 'AI_REQUEST_BUDGET_INSUFFICIENT',
        message: '预计需要约 8000 token',
      };
    });
    const actions = {
      forPage: () => [searchTool(jest.fn(), 'preview_filter')],
    };
    ledger.features.mockResolvedValueOnce(['assistant']);
    const orchestrator = new AiOrchestrator(
      ledger,
      conversation,
      provider,
      registryWith([]),
      {} as AiProposalService,
      undefined,
      actions as never,
    );
    const events = await collect(
      await orchestrator.streamTurn(
        context,
        { content: '筛选' },
        new AbortController().signal,
      ),
    );
    expect(seen).not.toContain('propose_change');
    expect(seen).not.toContain('preview_filter');
    expect(events.at(-1)).toMatchObject({
      event: 'turn.failed',
      data: {
        code: 'AI_REQUEST_BUDGET_INSUFFICIENT',
        message: '预计需要约 8000 token',
      },
    });
  });

  it('stops on a nested governance denial even when the SDK swallows the tool exception', async () => {
    const generate = jest.fn().mockRejectedValue(
      new ApiException('AI_MEMBER_QUOTA_EXHAUSTED', 429, {
        message: '个人额度将在下月恢复',
      }),
    );
    const actions = {
      forPage: () => [
        { ...searchTool(generate, 'preview_filter'), execute: generate },
      ],
    };
    const provider = providerWith(async function* (_signal, tools) {
      await tools
        .find((tool) => tool.name === 'preview_filter')!
        .execute({}, 'nested')
        .catch(() => undefined);
      yield { type: 'COMPLETED' };
    });
    const conversation = conversationMock();
    const orchestrator = new AiOrchestrator(
      ledger,
      conversation,
      provider,
      registryWith([]),
      undefined,
      undefined,
      actions as never,
    );
    const events = await collect(
      await orchestrator.streamTurn(
        context,
        { content: '筛选' },
        new AbortController().signal,
      ),
    );
    expect(events.at(-1)).toMatchObject({
      event: 'turn.failed',
      data: {
        code: 'AI_MEMBER_QUOTA_EXHAUSTED',
        message: '个人额度将在下月恢复',
      },
    });
    expect(events).not.toContainEqual(
      expect.objectContaining({ event: 'action.ready' }),
    );
  });
});

it('keeps direct model prose off writing turns until the scoped writing card validates it', async () => {
  const conv = conversationMock();
  conv.beginTurn.mockResolvedValue({
    ...begun,
    user: { ...begun.user, content: '给这条记录写一条微信' },
  });
  const provider = providerWith([
    { type: 'TEXT_DELTA', text: 'UNVERIFIED_WRITING_BODY' },
    { type: 'COMPLETED' },
  ]);
  const events = await collect(
    await new AiOrchestrator(
      ledger,
      conv,
      provider,
      registryWith([]),
    ).streamTurn(
      context,
      { content: '给这条记录写一条微信' },
      new AbortController().signal,
    ),
  );
  expect(JSON.stringify(events)).not.toContain('UNVERIFIED_WRITING_BODY');
  expect(JSON.stringify(conv.finalizeAssistant.mock.calls)).not.toContain(
    'UNVERIFIED_WRITING_BODY',
  );
});
