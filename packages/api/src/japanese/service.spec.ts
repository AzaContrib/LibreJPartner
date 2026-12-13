import type { Agent } from 'librechat-data-provider';
import type { EndpointDbMethods, ServerRequest } from '~/types';
import { buildAdvisorHistory, runJapaneseAdvisor, type MessageForHistory } from './service';

const mockInvoke = jest.fn();
const mockInitializeModel = jest.fn(() => ({
  withConfig: jest.fn(() => ({ invoke: mockInvoke })),
}));

/** Simulates a provider option transform: echoes `model_parameters` into
 *  `llmConfig`, except reasoning models (here `gpt-5`), which strip
 *  `temperature` because upstream only accepts the default value of 1. */
const mockGetOptions = jest.fn(
  async (params: { model_parameters?: { model?: string; temperature?: number } }) => {
    const { model, temperature } = params.model_parameters ?? {};
    return {
      provider: 'openAI',
      llmConfig: { model, ...(model === 'gpt-5' ? {} : { temperature }) },
    };
  },
);

jest.mock('@librechat/agents', () => ({
  ...jest.requireActual('@librechat/agents'),
  initializeModel: (...args: unknown[]) => mockInitializeModel(...(args as [])),
}));
jest.mock('~/endpoints/config/providers', () => ({
  getProviderConfig: jest.fn(() => ({
    getOptions: (params: unknown) =>
      mockGetOptions(params as { model_parameters?: { model?: string; temperature?: number } }),
  })),
}));

describe('buildAdvisorHistory', () => {
  it('returns empty array when messages or parentMessageId is missing', () => {
    expect(buildAdvisorHistory({})).toEqual([]);
    expect(buildAdvisorHistory({ messages: [], parentMessageId: 'msg-1' })).toEqual([]);
    expect(
      buildAdvisorHistory({
        messages: [{ messageId: 'msg-1', text: 'hi' }],
        parentMessageId: null,
      }),
    ).toEqual([]);
    expect(
      buildAdvisorHistory({
        messages: [{ messageId: 'msg-1', text: 'hi' }],
        parentMessageId: '00000000-0000-0000-0000-000000000000',
      }),
    ).toEqual([]);
  });

  it('walks parentMessageId ancestry in chronological order', () => {
    const messages: MessageForHistory[] = [
      {
        messageId: 'msg-1',
        parentMessageId: '00000000-0000-0000-0000-000000000000',
        text: 'Konnichiwa',
        isCreatedByUser: true,
      },
      {
        messageId: 'msg-2',
        parentMessageId: 'msg-1',
        text: 'Konnichiwa! Genki desu ka?',
        isCreatedByUser: false,
      },
      { messageId: 'msg-3', parentMessageId: 'msg-2', text: 'Genki desu.', isCreatedByUser: true },
    ];

    const result = buildAdvisorHistory({
      messages,
      parentMessageId: 'msg-2',
      limit: 8,
    });

    expect(result).toEqual([
      { role: 'user', text: 'Konnichiwa' },
      { role: 'assistant', text: 'Konnichiwa! Genki desu ka?' },
    ]);
  });

  it('excludes discarded edit branches and siblings', () => {
    const messages: MessageForHistory[] = [
      {
        messageId: 'msg-1',
        parentMessageId: '00000000-0000-0000-0000-000000000000',
        text: 'Turn 1 user',
        isCreatedByUser: true,
      },
      {
        messageId: 'msg-2',
        parentMessageId: 'msg-1',
        text: 'Turn 1 assistant',
        isCreatedByUser: false,
      },
      // Abandoned branch from first edit
      {
        messageId: 'msg-3-v1',
        parentMessageId: 'msg-2',
        text: 'Old edit draft',
        isCreatedByUser: true,
      },
      {
        messageId: 'msg-4-v1',
        parentMessageId: 'msg-3-v1',
        text: 'Reply to old draft',
        isCreatedByUser: false,
      },
      // Active branch
      {
        messageId: 'msg-3-v2',
        parentMessageId: 'msg-2',
        text: 'Active edited turn',
        isCreatedByUser: true,
      },
      {
        messageId: 'msg-4-v2',
        parentMessageId: 'msg-3-v2',
        text: 'Reply to active edit',
        isCreatedByUser: false,
      },
    ];

    // Current message is new user message whose parent is msg-4-v2
    const result = buildAdvisorHistory({
      messages,
      parentMessageId: 'msg-4-v2',
      limit: 8,
    });

    expect(result).toEqual([
      { role: 'user', text: 'Turn 1 user' },
      { role: 'assistant', text: 'Turn 1 assistant' },
      { role: 'user', text: 'Active edited turn' },
      { role: 'assistant', text: 'Reply to active edit' },
    ]);
  });

  it('respects the history limit and keeps the most recent turns', () => {
    const messages: MessageForHistory[] = [
      { messageId: 'msg-1', parentMessageId: null, text: 'Turn 1', isCreatedByUser: true },
      { messageId: 'msg-2', parentMessageId: 'msg-1', text: 'Turn 2', isCreatedByUser: false },
      { messageId: 'msg-3', parentMessageId: 'msg-2', text: 'Turn 3', isCreatedByUser: true },
      { messageId: 'msg-4', parentMessageId: 'msg-3', text: 'Turn 4', isCreatedByUser: false },
    ];

    const result = buildAdvisorHistory({
      messages,
      parentMessageId: 'msg-4',
      limit: 2,
    });

    expect(result).toEqual([
      { role: 'user', text: 'Turn 3' },
      { role: 'assistant', text: 'Turn 4' },
    ]);
  });

  it('extracts text from content array if text property is empty', () => {
    const messages: MessageForHistory[] = [
      {
        messageId: 'msg-1',
        parentMessageId: null,
        text: '',
        content: [
          { type: 'text', text: 'Content part 1 ' },
          { type: 'text', text: 'Content part 2' },
        ],
        isCreatedByUser: true,
      },
    ];

    const result = buildAdvisorHistory({
      messages,
      parentMessageId: 'msg-1',
      limit: 8,
    });

    expect(result).toEqual([{ role: 'user', text: 'Content part 1 Content part 2' }]);
  });

  it('handles cyclic parent references without infinite looping', () => {
    const messages: MessageForHistory[] = [
      { messageId: 'msg-1', parentMessageId: 'msg-2', text: 'Loop 1', isCreatedByUser: true },
      { messageId: 'msg-2', parentMessageId: 'msg-1', text: 'Loop 2', isCreatedByUser: false },
    ];

    const result = buildAdvisorHistory({
      messages,
      parentMessageId: 'msg-2',
      limit: 8,
    });

    expect(result.length).toBe(2);
  });
});

describe('runJapaneseAdvisor temperature', () => {
  const okResponse = { content: '{"status":"ok","summaryEnglish":"Natural."}' };

  function runFor(model: string) {
    return runJapaneseAdvisor({
      text: 'こんにちは、今日は元気ですか。',
      profile: { enabled: true },
      req: { config: {} } as unknown as ServerRequest,
      agent: { provider: 'openAI', endpoint: 'openAI', model } as unknown as Agent,
      db: {} as unknown as EndpointDbMethods,
    });
  }

  function lastClientOptions() {
    const calls = mockInitializeModel.mock.calls as unknown as Array<
      [{ clientOptions: Record<string, unknown> }]
    >;
    return calls[calls.length - 1][0].clientOptions;
  }

  beforeEach(() => {
    jest.clearAllMocks();
    mockInvoke.mockResolvedValue(okResponse);
  });

  it('passes temperature through getOptions so models that accept it keep it', async () => {
    const advice = await runFor('gpt-4o');

    expect(advice.status).toBe('ok');
    expect(mockGetOptions).toHaveBeenCalledWith(
      expect.objectContaining({ model_parameters: { model: 'gpt-4o', temperature: 0.1 } }),
    );
    expect(lastClientOptions()).toMatchObject({
      model: 'gpt-4o',
      temperature: 0.1,
      streaming: false,
    });
  });

  it('does not re-add temperature a provider transform stripped for a reasoning model', async () => {
    const advice = await runFor('gpt-5');

    expect(advice.status).toBe('ok');
    expect(lastClientOptions()).not.toHaveProperty('temperature');
    expect(mockInitializeModel).toHaveBeenCalledTimes(1);
  });

  it('retries once without temperature when the provider rejects it', async () => {
    mockInvoke
      .mockRejectedValueOnce(new Error("400 Unsupported value: 'temperature' must be 1."))
      .mockResolvedValue(okResponse);

    const advice = await runFor('some-custom-reasoning-model');

    expect(advice.status).toBe('ok');
    expect(mockInitializeModel).toHaveBeenCalledTimes(2);
    expect(lastClientOptions()).not.toHaveProperty('temperature');
  });

  it('does not retry non-temperature errors', async () => {
    mockInvoke.mockRejectedValue(new Error('upstream unavailable'));

    const advice = await runFor('gpt-4o');

    expect(advice.status).toBe('error');
    expect(mockInitializeModel).toHaveBeenCalledTimes(1);
  });

  it('does not retry a temperature error when no temperature was sent', async () => {
    mockInvoke.mockRejectedValue(new Error("400 Unsupported value: 'temperature' must be 1."));

    const advice = await runFor('gpt-5');

    expect(advice.status).toBe('error');
    expect(mockInitializeModel).toHaveBeenCalledTimes(1);
  });
});
